# Copyright 2026 Imply Data, Inc.
# SPDX-License-Identifier: Apache-2.0
"""FastAPI application: REST API, background collection and the built frontend."""

from __future__ import annotations

import logging
import threading
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .api import clusters, departments, projects, reports
from .collector import collect_all
from .config import get_settings
from .db import init_db, new_session

log = logging.getLogger("getafix_chargeback")


def _scheduler(stop: threading.Event, minutes: int) -> None:
    while not stop.wait(minutes * 60):
        try:
            with new_session() as session:
                collect_all(session)
        except Exception:  # keep the loop alive whatever one run does
            log.exception("Scheduled collection failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    stop = threading.Event()
    minutes = get_settings().collect_interval_minutes
    if minutes > 0:
        threading.Thread(target=_scheduler, args=(stop, minutes), daemon=True, name="collector").start()
        log.info("Collecting usage every %d minutes", minutes)
    yield
    stop.set()


def _static_dir() -> Path | None:
    configured = get_settings().static_dir
    path = Path(configured) if configured else Path(__file__).resolve().parents[2] / "frontend" / "dist"
    return path if (path / "index.html").exists() else None


def create_app() -> FastAPI:
    app = FastAPI(title="Getafix Chargeback", version=__version__, lifespan=lifespan)
    app.include_router(clusters.router)
    app.include_router(departments.router)
    app.include_router(projects.router)
    app.include_router(reports.router)

    static = _static_dir()
    if static:
        app.mount("/assets", StaticFiles(directory=static / "assets"), name="assets")

        @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
        def spa(path: str):
            if path == "favicon.ico":  # browsers ask for this even with <link rel="icon">
                return RedirectResponse("/favicon.svg", status_code=301)
            candidate = (static / path).resolve()
            if path and candidate.is_file() and static.resolve() in candidate.parents:
                return FileResponse(candidate)
            return FileResponse(static / "index.html")

    return app


app = create_app()


def run() -> None:
    import argparse

    import uvicorn

    parser = argparse.ArgumentParser(description="Getafix Chargeback server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    uvicorn.run("getafix_chargeback.main:app", host=args.host, port=args.port)
