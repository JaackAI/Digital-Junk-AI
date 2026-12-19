"""Bearer-token authentication.

Loopback requests may run without a token during development. Anything that
can leave the machine requires a bearer token; the application refuses to
start otherwise (see ``api.config.validate_bind_safety``).

The active configuration is stored on ``app.state.config`` by the application
factory so that tests and deployments can supply it explicitly instead of
relying on the process environment.
"""

from __future__ import annotations

import hmac

from fastapi import Request

from api.config import ApiConfig
from api.errors import ApiError


def active_config(request: Request) -> ApiConfig:
    """Return the configuration bound to the running application."""

    config = getattr(request.app.state, "config", None)
    if config is None:  # pragma: no cover - defensive; always set by factory
        config = ApiConfig.from_env()
    return config


def _bearer_token(request: Request) -> str | None:
    header = request.headers.get("authorization")
    if not header:
        return None
    scheme, _, credentials = header.partition(" ")
    if scheme.lower() != "bearer":
        return None
    token = credentials.strip()
    return token or None


def authenticate(request: Request) -> None:
    """Raise ``ApiError`` unless the request is allowed to use the API."""

    config = active_config(request)

    if not config.auth_required:
        # Loopback-only development mode. No token is consulted.
        return

    if not config.api_token:
        # Fail closed: auth was requested but no token is configured.
        raise ApiError(
            503,
            "auth_not_configured",
            "Authentication is required but no API token is configured.",
        )

    provided = _bearer_token(request)
    if provided is None or not hmac.compare_digest(provided, config.api_token):
        raise ApiError(
            401,
            "unauthorized",
            "Missing or invalid bearer token.",
        )


async def require_auth(request: Request) -> None:
    """FastAPI dependency wrapper around :func:`authenticate`."""

    authenticate(request)
