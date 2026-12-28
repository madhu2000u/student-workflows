# Student Barcode Lookup MVP

Two containerized Python (FastAPI) services orchestrated by a single `docker-compose.yml`:

| Service | Port | Purpose |
| --- | --- | --- |
| `backend` | `8000` | Reads `data/student-data.xlsx` directly, exposes lookup/webhook APIs, pushes live scans over WebSocket |
| `frontend` | `8080` | Student Data Viewer web app with an integrated **Scan ID** camera barcode scanner and same-origin API/WebSocket proxy to `backend` |

All servers bind to `0.0.0.0` so they are reachable on `localhost`, `127.0.0.1`, and your LAN IP.

## Quick Start

```powershell
docker compose up --build -d
```

Open:
- **Student Viewer & Scanner:** `http://localhost:8080`
- **Backend API docs:** `http://localhost:8000/docs`

## Cloudflare Quick Tunnel (HTTPS for Mobile Camera)

Because `frontend` proxies all `/api/*` and `/ws/scans` traffic to `backend`, **one tunnel** pointing at `http://frontend:8080` handles everything (including mobile camera scanning):

```powershell
docker run -d --rm --name student-frontend-tunnel --network student-workflow_default cloudflare/cloudflared:latest tunnel --no-autoupdate --url http://frontend:8080
docker logs student-frontend-tunnel
```

## Updating the Excel Data

`./data/student-data.xlsx` is mounted read-only into `backend`. The backend automatically detects file changes (`mtime`) and reloads on the next request—no restart needed.

## Webhook API (for future mobile app)

`POST http://<host>:8000/api/webhook/scan`

```json
{
  "cmp_id": "74832",
  "source": "mobile-app"
}
```

If `WEBHOOK_SECRET` is set in `.env`, send it in the `X-Webhook-Secret` header.
