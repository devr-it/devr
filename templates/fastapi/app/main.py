import logging
from contextlib import asynccontextmanager
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.auth import csrf_guard
from app.config import get_settings
from app.errors import install_error_handlers
from app.routers import auth, health, notes

# The whole HTTP API. Every route lives under /api and is described in the
# OpenAPI spec (/api/openapi.json); the public API reference is at /docs.
# Add a resource: create app/routers/<name>.py like notes.py and include it below.
# Sign-in lives in app/auth/ and app/routers/auth.py (/api/auth/signup, login, logout, me).

ROOT = Path(__file__).resolve().parent.parent
logging.basicConfig(level=logging.INFO)


def run_migrations() -> None:
    config = Config(str(ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(ROOT / "alembic"))
    command.upgrade(config, "head")


@asynccontextmanager
async def lifespan(_: FastAPI):
    # The schema is brought up to date before the first request.
    run_migrations()
    yield


app = FastAPI(
    title="App API",
    version="1.0.0",
    description="Every endpoint of this app.",
    docs_url="/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)
install_error_handlers(app)

# Requests that change something must come from this app's own pages (see app/auth/dependencies.py).
app.middleware("http")(csrf_guard)

origins = [origin.strip() for origin in get_settings().cors_origins.split(",") if origin.strip()]
if origins:
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["*"], allow_headers=["*"])

app.include_router(health.router, prefix="/api")
app.include_router(auth.router, prefix="/api")
app.include_router(notes.router, prefix="/api")

# Production: the built web app (npm run build -> dist/) is served by this same server.
DIST = ROOT / "dist"
if DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def web_app(path: str) -> FileResponse:
        if path == "api" or path.startswith("api/"):
            raise HTTPException(status_code=404, detail="No such endpoint")
        file = (DIST / path).resolve()
        if path and file.is_file() and DIST in file.parents:
            return FileResponse(file)
        # Client-side routes get the app shell.
        return FileResponse(DIST / "index.html")
