from __future__ import annotations

import os
from collections import deque
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.excel_store import ExcelStudentStore, normalize_cmp_id

EXCEL_PATH = os.getenv("EXCEL_PATH", "/app/data/student-data.xlsx")
WEBHOOK_SECRET = os.getenv("WEBHOOK_SECRET", "").strip()
SCAN_HISTORY_LIMIT = int(os.getenv("SCAN_HISTORY_LIMIT", "10"))

app = FastAPI(title="Student Barcode Backend", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

store = ExcelStudentStore(EXCEL_PATH)
scan_history: deque[dict[str, Any]] = deque(maxlen=SCAN_HISTORY_LIMIT)


class ScanPayload(BaseModel):
    cmp_id: str = Field(..., min_length=1, description="Student Cmp ID read from barcode")
    source: str = Field(default="web-scanner", description="Scanner client identifier")
    scanned_at: str | None = Field(default=None, description="Optional ISO timestamp from scanner")


class ConnectionManager:
    def __init__(self) -> None:
        self._connections: list[WebSocket] = []

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self._connections.append(websocket)

    def disconnect(self, websocket: WebSocket) -> None:
        if websocket in self._connections:
            self._connections.remove(websocket)

    async def broadcast(self, message: dict[str, Any]) -> None:
        stale: list[WebSocket] = []
        for ws in list(self._connections):
            try:
                await ws.send_json(message)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self.disconnect(ws)


ws_manager = ConnectionManager()


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "students_loaded": store.count(),
        "excel_path": str(store.excel_path),
    }


@app.post("/api/reload")
def reload_excel() -> dict[str, Any]:
    count = store.reload(force=True)
    return {"status": "reloaded", "students_loaded": count}


@app.get("/api/students")
def list_students(q: str | None = Query(default=None, description="Filter by Cmp ID, name, or grade/section")) -> dict[str, Any]:
    items = store.list_students(query=q)
    return {"count": len(items), "students": items}


@app.get("/api/students/{cmp_id}")
def get_student(cmp_id: str) -> dict[str, Any]:
    student = store.get_by_cmp_id(cmp_id)
    if student is None:
        raise HTTPException(status_code=404, detail=f"Student with Cmp ID '{cmp_id}' not found")
    return student


@app.put("/api/students/{cmp_id}")
async def update_student(cmp_id: str, updates: dict[str, Any]) -> dict[str, Any]:
    try:
        updated = store.update_student(cmp_id, updates)
    except PermissionError as exc:
        raise HTTPException(
            status_code=423,
            detail="Excel file is locked (close student-data.xlsx in Excel and try again).",
        ) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to save Excel file: {exc}") from exc

    if updated is None:
        raise HTTPException(status_code=404, detail=f"Student with Cmp ID '{cmp_id}' not found")

    event: dict[str, Any] = {
        "event": "scan",
        "cmp_id": updated["cmp_id"],
        "found": True,
        "student": updated,
        "source": "edited",
        "scanned_at": datetime.now(timezone.utc).isoformat(),
    }
    scan_history.appendleft(event)
    await ws_manager.broadcast(event)
    return updated


@app.get("/api/scans/latest")
def get_latest_scan() -> dict[str, Any] | None:
    return scan_history[0] if scan_history else None


@app.get("/api/scans/history")
def get_scan_history() -> dict[str, Any]:
    return {"scans": list(scan_history)}


@app.post("/api/webhook/scan")
async def webhook_scan(
    payload: ScanPayload,
    x_webhook_secret: str | None = Header(default=None),
) -> dict[str, Any]:
    if WEBHOOK_SECRET and x_webhook_secret != WEBHOOK_SECRET:
        raise HTTPException(status_code=401, detail="Invalid webhook secret")

    cmp_id = normalize_cmp_id(payload.cmp_id)
    if not cmp_id:
        raise HTTPException(status_code=400, detail="cmp_id cannot be empty")

    student = store.get_by_cmp_id(cmp_id)
    event: dict[str, Any] = {
        "event": "scan",
        "cmp_id": cmp_id,
        "found": student is not None,
        "student": student,
        "source": payload.source,
        "scanned_at": payload.scanned_at or datetime.now(timezone.utc).isoformat(),
    }

    scan_history.appendleft(event)
    await ws_manager.broadcast(event)
    return event


@app.websocket("/ws/scans")
async def websocket_scans(websocket: WebSocket) -> None:
    await ws_manager.connect(websocket)
    try:
        if scan_history:
            await websocket.send_json(scan_history[0])
        while True:
            # Keep connection open; ignore any client ping text
            await websocket.receive_text()
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
    except Exception:
        ws_manager.disconnect(websocket)
