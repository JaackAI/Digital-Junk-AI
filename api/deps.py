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
    particular OCR is reported available only when both the ``tesseract`` and
    ``pdftoppm`` binaries exist; importing ``pytesseract`` is not sufficient.
    """

    text_extraction: bool
    text_extraction_formats: dict[str, bool]
    pdf_ocr_fallback: bool
    ocr: bool
    near_duplicates: bool

    @classmethod
    def probe(cls) -> "Capabilities":
        formats = _probe_text_extraction_formats()
        # Plain text/CSV use only the standard library, so they are always
        # available; the other formats depend on importable libraries.
        text_extraction = True
        ocr = _ocr_binaries_available()
        near_duplicates = _can_import_imagehash()
        return cls(
            text_extraction=text_extraction,
            text_extraction_formats=formats,
            pdf_ocr_fallback=ocr,
            ocr=ocr,
            near_duplicates=near_duplicates,
        )


def _probe_text_extraction_formats() -> dict[str, bool]:
    """Probe each supported format independently.

    TXT and CSV are standard-library only. PDF selectable text needs
    ``pymupdf``; DOCX needs ``python-docx``; XLSX needs ``openpyxl``.
    """

    return {
        "txt": True,
        "csv": True,
        "pdfSelectableText": _can_import("pymupdf"),
        "docx": _can_import("docx"),
        "xlsx": _can_import("openpyxl"),
    }


def _can_import(module: str) -> bool:
    try:
        __import__(module)
    except Exception:
        return False
    return True


def _ocr_binaries_available() -> bool:
    """OCR requires both the tesseract and pdftoppm executables.

    Importing ``pytesseract`` proves nothing: the binary may still be absent.
    PDF OCR also needs poppler's ``pdftoppm`` to rasterise pages.
    """

    return bool(shutil.which("tesseract")) and bool(shutil.which("pdftoppm"))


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
