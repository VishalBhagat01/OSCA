# Sentra AI Frontend

React 19 + Vite 8 + Tailwind CSS 4 web dashboard for submitting GitHub issues, watching real-time LangGraph execution traces over Socket.IO, inspecting diffs and test output, and performing Human-in-the-Loop (Approve / Retry / Reject) review.

## Local Development

```powershell
npm install
npm run dev
```

Vite proxies `/api` requests to `http://localhost:5000`. Set `VITE_API_KEY` in `frontend/.env` to match `API_KEY` in `backend/.env`.

## Checks & Production Build

```powershell
npm run lint
npm run build
```

In Docker deployments, `frontend/Dockerfile` builds the static bundle and serves it via `nginx:1.27-alpine` with `frontend/nginx.conf` dynamically proxying `/api/` and `/socket.io/` to `backend-api:5000`.
