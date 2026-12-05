from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.config import DATA_DIR, FRONTEND_DIR
from backend.database import init_db
from backend.routes.admin_routes import router as admin_router
from backend.routes.auth_routes import router as auth_router
from backend.routes.project_routes import router as project_router
from backend.routes.task_routes import router as task_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="NASProject - 工序与项目管理平台",
    version="1.0.0",
    lifespan=lifespan,
)

app.include_router(auth_router)
app.include_router(project_router)
app.include_router(task_router)
app.include_router(admin_router)


@app.get("/api/health")
def health_check():
    return {"status": "ok", "data_dir": str(DATA_DIR)}


# Serve frontend assets locally (100% offline LAN compatible, zero external CDN dependency)
static_dir = FRONTEND_DIR / "static"
if static_dir.exists():
    app.mount("/static", StaticFiles(directory=str(static_dir)), name="static")


@app.get("/")
def serve_index():
    return FileResponse(str(FRONTEND_DIR / "index.html"))


@app.get("/{full_path:path}")
def spa_fallback(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found")
    frontend_root = FRONTEND_DIR.resolve()
    candidate = (FRONTEND_DIR / full_path).resolve()
    if frontend_root in candidate.parents and candidate.exists() and candidate.is_file():
        return FileResponse(str(candidate))
    return FileResponse(str(FRONTEND_DIR / "index.html"))
