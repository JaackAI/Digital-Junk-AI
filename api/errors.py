"""Uniform JSON error handling for the API."""

from __future__ import annotations

import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

logger = logging.getLogger("digital_junk.api")


class ApiError(Exception):
    """An error with a stable machine-readable code and HTTP status."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: object | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details

    def payload(self) -> dict[str, object]:
        body: dict[str, object] = {
            "error": {
                "code": self.code,
                "message": self.message,
            }
        }
        if self.details is not None:
            body["error"]["details"] = self.details  # type: ignore[index]
        return body


def unauthorized(message: str = "Missing or invalid bearer token.") -> ApiError:
    return ApiError(401, "unauthorized", message)


def not_found(message: str = "Resource not found.") -> ApiError:
    return ApiError(404, "not_found", message)


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _handle_api_error(
        _request: Request,
        exc: ApiError,
    ) -> JSONResponse:
        headers = (
            {"WWW-Authenticate": "Bearer"}
            if exc.status_code == 401
            else None
        )
        return JSONResponse(
            status_code=exc.status_code,
            content=exc.payload(),
            headers=headers,
        )

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        _request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "validation_error",
                    "message": "Request validation failed.",
                    "details": exc.errors(),
                }
            },
        )

    @app.exception_handler(Exception)
    async def _handle_unexpected(
        _request: Request,
        exc: Exception,
    ) -> JSONResponse:
        # Never leak internals to the client; log server-side only.
        logger.exception("Unhandled API error: %s", type(exc).__name__)
        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "internal_error",
                    "message": "An unexpected error occurred.",
                }
            },
        )
