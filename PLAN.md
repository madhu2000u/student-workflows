# Student Barcode Lookup MVP — Implementation Plan

## 1. Overview

A minimal, 100% Python, containerized MVP that lets a barcode scanner (temporary web-based camera scanner for now; mobile app later) scan a student ID card's **Cmp ID** barcode, send a webhook to the main backend, and push the student's details live to every connected viewer browser.

All three services run as **separate Docker containers** orchestrated by a single `docker-compose.yml`. The existing Excel workbook (`data/student-data.xlsx`) acts as the database for the MVP.

---

## 2. Architecture

```mermaid
flowchart LR
    subgraph Mobile["Phone / Browser (Scanner)"]
        CAM["Camera View (Barcode Scanner UI)"]
    end

    subgraph Viewer["Staff Browser(s) (Viewer)"]
        UI["Student Data Viewer UI"]
    end

    subgraph Compose["Docker Compose Network"]
        SCAN["scanner container (Python/FastAPI :8001)"]
        BACK["backend container (Python/FastAPI :8000)"]
        FRONT["frontend container (Python/FastAPI :8080)"]
        XLSX[("data/student-data.xlsx (read-only mount)")]
    end

    CAM -- "POST /scan {cmp_id}" --> SCAN
    SCAN -- "POST http://backend:8000/api/webhook/scan" --> BACK
    BACK -- "Reads / reloads on change" --> XLSX
    BACK -- "WebSocket /ws/scans (live push)" --> UI
    FRONT -- "Serves Viewer HTML/JS/CSS" --> UI
    UI -- "GET /api/scans/latest & /api/students/{cmp_id}" --> BACK
```

### Why this layout fits the MVP & future mobile app
- **Scanner is decoupled:** Today `scanner` forwards scanned barcodes to `backend` via HTTP webhook (`POST /api/webhook/scan`). When the real mobile app is ready, it calls that exact same webhook endpoint and the `scanner` container can be removed without changing `backend` or `frontend`.
- **Single-language stack:** All three containers use **Python 3.12 + FastAPI + Uvicorn** (no Node.js / npm build step required).
- **Single Compose command:** `docker compose up --build` starts everything together on a shared bridge network.

---

## 3. Containers & Responsibilities

### 3.1 `backend` — Main API & Excel "Database" (`:8000`)
- **Stack:** Python 3.12, FastAPI, Uvicorn, `openpyxl`
- **Volume:** `./data:/app/data:ro` (reads `student-data.xlsx` directly, read-only)
- **Data layer (`excel_store.py`):**
  - Reads `Sheet1` from `data/student-data.xlsx`.
  - Indexes students in memory by normalized **`Cmp ID`** (trimmed string, e.g., `"74832"`).
  - Checks the file's modification time (`mtime`) and reloads automatically if the Excel file is updated—no container restart required.
  - Handles blank cells gracefully (returns `null` instead of errors or `NaN`).
- **Endpoints:**
  | Method | Path | Purpose |
  | --- | --- | --- |
  | `GET` | `/health` | Healthcheck for Docker Compose |
  | `POST` | `/api/webhook/scan` | Accepts `{ "cmp_id": "74832", "source": "web-scanner" }`, looks up student, stores last scan, broadcasts to all WebSocket viewers |
  | `GET` | `/api/scans/latest` | Returns the most recent scan event (so newly opened viewer tabs show it immediately) |
  | `GET` | `/api/scans/history` | Returns recent scan events (e.g., last 10, in memory) |
  | `GET` | `/api/students/{cmp_id}` | Direct lookup of a student by `Cmp ID` |
  | `GET` | `/api/students` | Optional list/search endpoint (handy for testing) |
  | `POST` | `/api/reload` | Manually force a reload of `student-data.xlsx` |
  | `WS` | `/ws/scans` | Real-time push channel broadcasting every scan event to all connected viewer clients |
- **Optional webhook protection:** Supports an optional `WEBHOOK_SECRET` environment variable checked via the `X-Webhook-Secret` header (disabled if empty for easy local testing, easy to enable for the mobile app).

### 3.2 `scanner` — Temporary Web Barcode Scanner (`:8001`)
- **Stack:** Python 3.12, FastAPI, Uvicorn, `httpx`
- **Purpose:** Serves a single mobile-friendly web page showing a live camera viewfinder to scan student ID barcodes.
- **Client-side barcode library:** `html5-qrcode` (lightweight JS loaded by the page) supporting both **1D barcodes** (Code 128, Code 39, EAN, etc. commonly on student ID cards) and **QR codes**.
- **UI features:**
  - Live camera preview (prefers rear camera via `facingMode: "environment"`).
  - Start/Stop camera toggle.
  - **Scan cooldown/debounce (e.g., 3 seconds)** per ID so holding a card in front of the camera doesn't flood the backend.
  - Clear feedback banner showing the last scanned `Cmp ID` and whether the student was found (name shown) or not found.
  - Manual `Cmp ID` input fallback for desktop testing without a camera or printed barcode.
- **Server-side relay (`POST /scan`):**
  - The browser posts `{ "cmp_id": "..." }` to `scanner` itself (`/scan`).
  - The `scanner` server forwards it inside the Docker network to `http://backend:8000/api/webhook/scan` (attaching `X-Webhook-Secret` if configured).
  - This avoids CORS issues and keeps any webhook secret out of browser JavaScript.

### 3.3 `frontend` — Student Data Viewer Web App (`:8080`)
- **Stack:** Python 3.12, FastAPI, Uvicorn (serving clean static HTML/CSS/JS)
- **Purpose:** Displays the scanned student's record live to anyone viewing the page.
- **Live updates:**
  - Connects to the backend WebSocket (`/ws/scans`) with automatic reconnect.
  - Shows a live connection status indicator (`Connected` / `Reconnecting`).
  - Fetches `/api/scans/latest` on page load so opening the page shows the last scanned student immediately.
- **UI layout:**
  - **Student card** grouped into:
    - **Identity:** Student Name, `Cmp ID`, `Gr/Sec`, `Stream`, `Role` (badge if present)
    - **Academics:** `Core`, `5th`, `I/L`, `STS`, `CBSE Pre-Reg`, `Gems Id`
    - **Contacts:** Student Email, Father Email, Mother Email, Father Mobile, Mother Mobile (with `mailto:` / `tel:` links)
    - **Alerts:** Highlights `Wrong Email Ids` if populated
  - Clear **"Student Not Found"** card if an unknown `Cmp ID` is scanned.
  - **Manual lookup bar** to look up a student by `Cmp ID` directly.
  - **Recent scans strip** (last 10 scans) so staff can click back to a previously scanned student.
- **Browser URL handling:** Uses a lightweight server-side config injection (or relative proxy) so the frontend container works seamlessly from `localhost:8080` or a LAN IP without hardcoding hostnames inside JavaScript.

---

## 4. Excel Schema Mapping (`data/student-data.xlsx` → `Sheet1`)

Inspected directly from the file in this workspace:

| Excel Header | JSON Field | Notes |
| --- | --- | --- |
| `S1 #` | `serial_no` | Row/serial number |
| `Stream` | `stream` | e.g., `Science` |
| `Gr/Sec` | `grade_section` | e.g., `11A` |
| `Cmp ID` | `cmp_id` | **Primary identifier** (note the space in the Excel header; normalized to trimmed string) |
| `Student Name` | `student_name` | Full name |
| `Core` | `core` | e.g., `PCM` |
| `5th` | `fifth_subject` | e.g., `CS` |
| `I/L` | `islamic_or_ls` | e.g., `LS` / `IS` |
| `STS` | `sts` | e.g., `29` or `OT` |
| `Role` | `role` | Optional (e.g., `Student Council`) |
| `CBSE Pre-Reg` | `cbse_pre_reg` | e.g., `Yes` |
| `Wrong Email Ids` | `wrong_email_ids` | Optional warning field |
| `Student Email` | `student_email` | Optional |
| `Father Email` | `father_email` | Optional |
| `Mother Email` | `mother_email` | Optional |
| `Father Mobile` | `father_mobile` | Stored as string (contains spaces) |
| `Mother Mobile` | `mother_mobile` | Optional, stored as string |
| `Email Combined` | `email_combined` | Semicolon-separated list |
| `Gems Id` | `gems_id` | e.g., `arjun.b3_oow` |

---

## 5. Proposed Directory Structure

```text
student-workflow/
├── data/
│   └── student-data.xlsx        # Existing file (mounted read-only into backend)
├── backend/
│   ├── Dockerfile
│   ├── requirements.txt
│   └── app/
│       ├── main.py              # FastAPI app, REST endpoints, webhook, WebSocket manager
│       └── excel_store.py       # Excel reader, normalization, mtime auto-reload
├── scanner/
│   ├── Dockerfile
│   ├── requirements.txt
│   └── app/
│       ├── main.py              # Serves scanner page + POST /scan webhook relay
│       └── static/
│           └── index.html       # Camera viewfinder + barcode scanning + manual fallback
├── frontend/
│   ├── Dockerfile
│   ├── requirements.txt
│   └── app/
│       ├── main.py              # Serves viewer UI + config/proxy endpoints
│       └── static/
│           ├── index.html       # Viewer UI
│           ├── styles.css
│           └── app.js           # WebSocket listener + rendering + manual search
├── docker-compose.yml           # Orchestrates backend, scanner, frontend
├── .env.example                 # Ports, BACKEND_INTERNAL_URL, optional WEBHOOK_SECRET
├── README.md                    # Setup, usage, mobile HTTPS notes
└── PLAN.md                      # This plan
```

---

## 6. Key Practical Considerations

1. **Phone camera requires HTTPS (important):**
   - Browsers allow camera access (`getUserMedia`) on `http://localhost`, but **block it** on plain `http://<LAN-IP>:8001` from a phone.
   - For MVP testing on a phone, options are:
     - **Quickest:** Open the scanner on a laptop via `http://localhost:8001`, or use the manual `Cmp ID` input.
     - **Phone on LAN:** Put a lightweight TLS proxy (like Caddy/mkcert) or a self-signed cert in front of `scanner`, or test via a dev tunnel (e.g., Cloudflare Tunnel / ngrok) that provides HTTPS.
   - We can document this clearly in `README.md` and keep `scanner` plain HTTP internally so it stays simple.

2. **CORS & networking:**
   - Server-to-server (`scanner` → `backend`) uses the Docker service name `http://backend:8000`.
   - Browser clients (`frontend` UI → `backend` API/WebSocket) connect via the browser-reachable URL (configured cleanly) with CORS enabled on `backend` for the MVP.

3. **Barcode format check:**
   - Physical school ID cards typically use **Code 128** or **Code 39** (1D barcodes). Configuring `html5-qrcode` to accept standard 1D formats + QR covers both cases.

4. **Future upgrades (out of scope for MVP):**
   - Replace `excel_store.py` with a proper database (SQLite/PostgreSQL) behind the same interface.
   - Replace `scanner` container with the native mobile app calling `POST /api/webhook/scan` with `X-Webhook-Secret`.
   - Add authentication/login to the viewer web app before exposing it beyond a trusted LAN.

---

## 7. Implementation & Verification Checklist

1. Build `backend` container (`excel_store.py` + REST + webhook + WebSocket + Dockerfile).
2. Build `scanner` container (FastAPI relay + mobile camera barcode page + Dockerfile).
3. Build `frontend` container (FastAPI static host + live viewer UI + Dockerfile).
4. Create `docker-compose.yml`, `.env.example`, and `README.md`.
5. Run `docker compose up --build` and verify:
   - All 3 containers start cleanly and pass health checks.
   - `GET /api/students/74832` returns Arjun Biju's record with clean JSON.
   - `POST /api/webhook/scan` with `{"cmp_id": "74832"}` immediately updates open `frontend` viewer tab(s).
   - Scanning / submitting an unknown `Cmp ID` shows a clear "Not Found" state on both `scanner` and `frontend`.
   - Multiple open `frontend` tabs all receive the same live scan event simultaneously.
