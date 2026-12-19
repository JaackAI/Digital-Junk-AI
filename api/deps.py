"""Process state shared by all API routes.

A single ``Database`` and service set are created once at import time so the
existing migrations run a single time instead of once per request. Nothing
here imports ``app.main`` (the Streamlit UI).
"""

from __future__ import annotations

import shutil
from dataclasses import dataclass
from functools import lru_cache

from app.database.database import Database
from app.duplicates.duplicate_analytics_service import DuplicateAnalyticsService
from app.duplicates.near_duplicate_analytics_service import (
    NearDuplicateAnalyticsService,
)
from app.services.storage_analytics_service import StorageAnalyticsService

from api.config import ApiConfig

__all__ = [
    "Capabilities",
    "ServiceContainer",
    "build_services",
    "get_capabilities",
    "get_config",
    "get_services",
]


@dataclass(frozen=True)
class Capabilities:
    """What this process can actually do right now.

    Values are probed from the environment; they are never assumed. In
    particular OCR is reported unavailable when the tesseract/poppler binaries
    are missing.
    """

    content_extraction: bool
    ocr: bool
    near_duplicates: bool

    @classmethod
    def probe(cls) -> "Capabilities":
        content_extraction = _can_import_content_stack()
        ocr = bool(shutil.which("tesseract"))
        near_duplicates = _can_import_imagehash()
        return cls(
            content_extraction=content_extraction,
            ocr=ocr,
            near_duplicates=near_duplicates,
        )


def _can_import_content_stack() -> bool:
    try:
        import docx  # noqa: F401
        import openpyxl  # noqa: F401
        import pymupdf  # noqa: F401
        import pytesseract  # noqa: F401
    except Exception:
        return False
    return True


def _can_import_imagehash() -> bool:
    try:
        import imagehash  # noqa: F401
        import PIL  # noqa: F401
    except Exception:
        return False
    return True


@lru_cache(maxsize=1)
def get_config() -> ApiConfig:
    return ApiConfig.from_env()


@lru_cache(maxsize=1)
def get_capabilities() -> Capabilities:
    return Capabilities.probe()


@dataclass
class ServiceContainer:
    database: Database
    storage: StorageAnalyticsService
    duplicates: DuplicateAnalyticsService
    near_duplicates: NearDuplicateAnalyticsService


@lru_cache(maxsize=1)
def get_services() -> ServiceContainer:
    return build_services(get_config().database_path)


def build_services(database_path: str) -> ServiceContainer:
    """Construct the shared services for a database path.

    Cached so the existing idempotent migrations run once per path rather than
    on every request.
    """

    return _build_services_cached(database_path)


@lru_cache(maxsize=4)
def _build_services_cached(database_path: str) -> ServiceContainer:
    database = Database(database_path=database_path)

    # ``Database.initialize`` and the service constructors run the existing,
    # idempotent migrations. Building them once avoids repeating that work on
    # every request.
    database.initialize()

    return ServiceContainer(
        database=database,
        storage=StorageAnalyticsService(database=database),
        duplicates=DuplicateAnalyticsService(database=database),
        near_duplicates=NearDuplicateAnalyticsService(database=database),
    )


def services_for_request(request) -> ServiceContainer:
    """Return the service container bound to the running application.

    Falls back to the environment-configured singleton when the app did not
    set one explicitly (for example in tests that inject a temp database).
    """

    container = getattr(request.app.state, "services", None)
    if container is not None:
        return container
    return get_services()
