from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Any

import httpx
import websockets
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

STATIC_DIR = Path(__file__).parent / "static"
BACKEND_INTERNAL_URL = os.getenv("BACKEND_INTERNAL_URL", "http://backend:8000").rstrip("/")
BACKEND_WS_URL = (
    BACKEND_INTERNAL_URL.replace("https://", "wss://").replace("http://", "ws://") + "/ws/scans"
)
WEBHOOK_SECRET = os.getenv("WEBHOOK_SECRET", "").strip()

app = FastAPI(title="Student Data Viewer & Scanner", version="0.2.0")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


def _backend_headers() -> dict[str, str]:
    if WEBHOOK_SECRET:
        return {"X-Webhook-Secret": WEBHOOK_SECRET}
    return {}


@app.get("/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "backend_url": BACKEND_INTERNAL_URL}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/students")
async def proxy_list_students(q: str | None = None) -> JSONResponse:
    params = {"q": q} if q is not None else None
    async with httpx.AsyncClient(timeout=5.0) as client:
        try:
            resp = await client.get(f"{BACKEND_INTERNAL_URL}/api/students", params=params)
        except httpx.RequestError as exc:
            raise HTTPException(status_code=502, detail=f"Backend unreachable: {exc}") from exc
    return JSONResponse(status_code=resp.status_code, content=resp.json())


@app.get("/api/students/{cmp_id}")
async def proxy_get_student(cmp_id: str) -> JSONResponse:
    async with httpx.AsyncClient(timeout=5.0) as client:
        try:
            resp = await client.get(f"{BACKEND_INTERNAL_URL}/api/students/{cmp_id}")
        except httpx.RequestError as exc:
            raise HTTPException(status_code=502, detail=f"Backend unreachable: {exc}") from exc
    return JSONResponse(status_code=resp.status_code, content=resp.json())


@app.put("/api/students/{cmp_id}")
async def proxy_update_student(cmp_id: str, request: Request) -> JSONResponse:
    body = await request.json()
    async with httpx.AsyncClient(timeout=10.0) as client:
        try:
            resp = await client.put(f"{BACKEND_INTERNAL_URL}/api/students/{cmp_id}", json=body)
        except httpx.RequestError as exc:
            raise HTTPException(status_code=502, detail=f"Backend unreachable: {exc}") from exc
    return JSONResponse(status_code=resp.status_code, content=resp.json())


@app.get("/api/scans/latest")
async def proxy_latest_scan() -> JSONResponse:
    async with httpx.AsyncClient(timeout=5.0) as client:
        try:
            resp = await client.get(f"{BACKEND_INTERNAL_URL}/api/scans/latest")
        except httpx.RequestError as exc:
            raise HTTPException(status_code=502, detail=f"Backend unreachable: {exc}") from exc
    return JSONResponse(status_code=resp.status_code, content=resp.json())


@app.get("/api/scans/history")
async def proxy_scan_history() -> JSONResponse:
    async with httpx.AsyncClient(timeout=5.0) as client:
        try:
            resp = await client.get(f"{BACKEND_INTERNAL_URL}/api/scans/history")
        except httpx.RequestError as exc:
            raise HTTPException(status_code=502, detail=f"Backend unreachable: {exc}") from exc
    return JSONResponse(status_code=resp.status_code, content=resp.json())


@app.post("/api/webhook/scan")
async def proxy_webhook_scan(request: Request) -> JSONResponse:
    body = await request.json()
    async with httpx.AsyncClient(timeout=5.0) as client:
        try:
            resp = await client.post(
                f"{BACKEND_INTERNAL_URL}/api/webhook/scan",
                json=body,
                headers=_backend_headers(),
            )
        except httpx.RequestError as exc:
            raise HTTPException(status_code=502, detail=f"Backend unreachable: {exc}") from exc
    return JSONResponse(status_code=resp.status_code, content=resp.json())


@app.websocket("/ws/scans")
async def proxy_ws_scans(client_ws: WebSocket) -> None:
    await client_ws.accept()
    try:
        async with websockets.connect(BACKEND_WS_URL) as backend_ws:
            async def backend_to_client() -> None:
                async for message in backend_ws:
                    await client_ws.send_text(message)

            async def client_to_backend() -> None:
                try:
                    while True:
                        text = await client_ws.receive_text()
                        await backend_ws.send(text)
                except WebSocketDisconnect:
                    pass

            done, pending = await asyncio.wait(
                [
                    asyncio.create_task(backend_to_client()),
                    asyncio.create_task(client_to_backend()),
                ],
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            for task in done:
                _ = task.exception()
    except Exception:
        try:
            await client_ws.close()
        except Exception:
            pass
