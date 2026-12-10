"""FastAPI entrypoint: ``uv run uvicorn app.main:app --reload``."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import services
from .api import engine, explorer, repertoires, training
from .config import REPO_ROOT


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
    services.shutdown()


app = FastAPI(title="Opening Helper", lifespan=lifespan)
app.include_router(repertoires.router)
app.include_router(training.router)
app.include_router(explorer.router)
app.include_router(engine.router)


@app.get("/api/health")
def health() -> dict:
    return {"ok": True}


# Serve the built frontend (frontend/dist) when present, so one process runs everything.
DIST = REPO_ROOT / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> FileResponse:
        target = DIST / path
        if path and target.is_file() and DIST in target.resolve().parents:
            return FileResponse(target)
        # index.html must never be cached: it names the current (hashed) JS bundle,
        # and a stale copy keeps running an old version of the app after an update.
        return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})
