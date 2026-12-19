"""Phase 5 capability reporting tests.

Verifies that the split capability fields are accurate in this environment
(tesseract/poppler binaries are absent) while the Phase 1-4 field types remain
unchanged.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api.config import ApiConfig
from api.main import create_app


@pytest.fixture()
def client(tmp_path) -> TestClient:
    config = ApiConfig(
        bind_host="127.0.0.1",
        database_path=str(tmp_path / "caps.db"),
        debug=True,
        auth_required=False,
        upload_temp_dir=str(tmp_path / "uploads"),
    )
    return TestClient(create_app(config))


def test_backward_compatible_field_types(client: TestClient) -> None:
    body = client.get("/api/capabilities").json()

    # Phase 1-4 fields keep their exact types.
    assert isinstance(body["contentExtraction"], bool)
    assert isinstance(body["ocr"], bool)
    assert isinstance(body["nearDuplicates"], bool)
    assert isinstance(body["fixedNearDuplicateThreshold"], int)
    assert set(body["uploadLimits"]) == {
        "maxFiles",
        "maxBytesPerFile",
        "maxTotalBytes",
    }

    # nearDuplicates stays a boolean; the profile is a separate object.
    assert body["nearDuplicates"] is True
    assert isinstance(body["nearDuplicateProfile"], dict)


def test_ocr_is_not_claimed_from_pytesseract_import(client: TestClient) -> None:
    body = client.get("/api/capabilities").json()

    # Both binaries are absent here, so OCR must be false even though
    # pytesseract is importable.
    assert body["pdfOcrFallback"] is False
    assert body["ocr"] is False


def test_text_extraction_reported_per_format(client: TestClient) -> None:
    body = client.get("/api/capabilities").json()

    assert body["textExtraction"] is True
    # contentExtraction is the deprecated alias of textExtraction.
    assert body["contentExtraction"] == body["textExtraction"]

    formats = body["textExtractionFormats"]
    assert formats["txt"] is True
    assert formats["csv"] is True
    assert formats["pdfSelectableText"] is True
    assert formats["docx"] is True
    assert formats["xlsx"] is True


def test_near_duplicate_profile_matches_desktop(client: TestClient) -> None:
    body = client.get("/api/capabilities").json()
    profile = body["nearDuplicateProfile"]

    assert profile == {
        "algorithm": "phash",
        "library": "imagehash",
        "version": "5.0.3",
        "bitLength": 64,
        "hashSize": 8,
        "hashFormat": "hex",
        "distanceMetric": "hamming",
        "threshold": 8,
    }


def test_mobile_capabilities_report_disabled_near_duplicates(client: TestClient) -> None:
    body = client.get("/api/capabilities").json()
    mobile = body["mobile"]

    assert mobile["metadataIngestion"] is True
    assert mobile["deviceSha256Reported"] is True
    assert mobile["serverSha256VerifiedOnUpload"] is True
    # Phase 5 never claims the device generates perceptual hashes.
    assert mobile["perceptualHashGeneration"] is False
    assert mobile["nearDuplicates"]["available"] is False
    assert mobile["contentUpload"] == "explicit_opt_in"
    assert mobile["contentRetentionDays"] == 30
