"""Application factory for the Digital Junk AI JSON API.

Run locally (loopback only, unauthenticated by default)::

    .venv/bin/uvicorn api.main:app --host 127.0.0.1 --port 8000

For LAN/testing access set ``DJ_API_TOKEN``; the app refuses to bind beyond
loopback without it. This module is separate from and never imports
``app.main`` (Streamlit).
"""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager, suppress
from collections.abc import AsyncIterator

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from api import API_VERSION
from api.auth import require_auth
from api.cleanup import install_filter
from api.config import ApiConfig, validate_bind_safety
from api.errors import register_error_handlers
from api.jobs.registry import JobRegistry
from api.repository import mobile_ingestion, scan_times
from api.routers import duplicates, meta, mobile, scans, scanning, storage
from api.uploads import UploadCoordinator

logger = logging.getLogger("digital_junk.api")


def create_app(config: ApiConfig | None = None) -> FastAPI:
    """Build the FastAPI application.

    ``validate_bind_safety`` runs first so that a misconfigured process fails
    before serving a single request, rather than exposing an unauthenticated
    API on the network.
    """

    config = config or ApiConfig.from_env()
    validate_bind_safety(config)
    install_filter()

    docs_enabled = config.debug

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        coordinator = getattr(app.state, "uploads", None)
        cleanup_task = None
        if coordinator is not None:
            # A fresh process has no live uploads, so every temp file is stale.
            coordinator.startup_cleanup()
            # Sweep once immediately so expired content does not linger until
            # the first interval elapses.
            try:
                await asyncio.to_thread(coordinator.sweep)
            except Exception:  # noqa: BLE001 - startup must not be blocked
                logger.exception("Mobile startup cleanup sweep failed")
            cleanup_task = asyncio.create_task(coordinator.run_cleanup_loop())
        try:
            yield
        finally:
            if cleanup_task is not None:
                cleanup_task.cancel()
                with suppress(asyncio.CancelledError):
                    await cleanup_task
            registry = getattr(app.state, "jobs", None)
            if registry is not None:
                registry.shutdown()

    app = FastAPI(
        title="Digital Junk AI API",
        version=API_VERSION,
        docs_url="/docs" if docs_enabled else None,
        redoc_url=None,
        openapi_url="/openapi.json" if docs_enabled else None,
        lifespan=lifespan,
    )

    app.state.config = config
    app.state.services = None  # resolved lazily from config unless set

    if database_path := getattr(config, "database_path", None):
        from api.deps import build_services

        app.state.services = build_services(database_path)
        # Create only the additive API-owned tables. Existing tables and
        # columns are untouched.
        scan_times.ensure_schema(app.state.services.database)
        mobile_ingestion.ensure_schema(app.state.services.database)
        app.state.uploads = UploadCoordinator(
            app.state.services.database, config
        )
    else:  # pragma: no cover - default config always sets a path
        app.state.uploads = None

    app.state.jobs = JobRegistry()

    register_error_handlers(app)

    if config.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(config.cors_origins),
            allow_credentials=False,
            allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
            allow_headers=["Authorization", "Content-Type", "Accept"],
        )

    # ``/health`` stays open so readiness checks work before pairing. Every
    # other route carries the auth dependency.
    app.include_router(meta.router, prefix="/api")
    app.include_router(storage.router, prefix="/api")
    app.include_router(scans.router, prefix="/api")
    # ``scanning`` owns ``/scans/desktop`` and ``/scans/{id}``. It is included
    # after the read-only ``scans`` router; FastAPI matches the static
    # ``/scans/desktop`` route before the ``/scans/{id}`` pattern regardless of
    # module order, so POST and GET do not collide.
    app.include_router(scanning.router, prefix="/api")
    app.include_router(duplicates.router, prefix="/api")
    app.include_router(mobile.router, prefix="/api")

    @app.get("/api/auth/check", dependencies=[Depends(require_auth)])
    def auth_check() -> dict[str, bool]:
        return {"ok": True}

    logger.info(
        "Digital Junk AI API starting (bindScope=%s, authRequired=%s)",
        config.bind_scope,
        config.auth_required,
    )

    return app


app = create_app()
