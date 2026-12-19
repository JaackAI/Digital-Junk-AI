"""API foundation tests: configuration safety, health and auth.

Run with::

    .venv/bin/python -m pytest tests/test_api_foundation.py -q
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api.config import ApiConfig, validate_bind_safety
from api.main import create_app


def _loopback_config(**overrides) -> ApiConfig:
    base = dict(
        bind_host="127.0.0.1",
        api_token=None,
        auth_required=False,
        debug=True,
        database_path="data/test_api_foundation.db",
    )
    base.update(overrides)
    return ApiConfig(**base)


def test_loopback_without_token_is_allowed() -> None:
    validate_bind_safety(_loopback_config())


def test_lan_without_auth_is_refused() -> None:
    with pytest.raises(RuntimeError):
        validate_bind_safety(
            _loopback_config(bind_host="0.0.0.0", auth_required=False)
        )


def test_lan_with_auth_but_no_token_is_refused() -> None:
    with pytest.raises(RuntimeError):
        validate_bind_safety(
            _loopback_config(
                bind_host="0.0.0.0",
                auth_required=True,
                api_token=None,
            )
        )


def test_lan_with_token_is_allowed() -> None:
    validate_bind_safety(
        _loopback_config(
            bind_host="0.0.0.0",
            auth_required=True,
            api_token="secret",
        )
    )


def test_health_is_open_and_has_no_secrets() -> None:
    client = TestClient(create_app(_loopback_config()))
    response = client.get("/api/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["bindScope"] == "loopback"
    assert body["authRequired"] is False
    assert "databasePath" not in body
    assert "apiToken" not in body


def test_capabilities_does_not_claim_ocr_without_binaries() -> None:
    client = TestClient(create_app(_loopback_config()))
    response = client.get("/api/capabilities")

    assert response.status_code == 200
    body = response.json()
    # tesseract/poppler are absent in this environment, so OCR must be false
    # and never silently reported as available.
    assert body["ocr"] is False
    assert body["fixedNearDuplicateThreshold"] == 8


def test_auth_required_rejects_missing_and_accepts_valid_token() -> None:
    config = _loopback_config(
        bind_host="0.0.0.0",
        auth_required=True,
        api_token="top-secret",
    )
    client = TestClient(create_app(config))

    missing = client.get("/api/capabilities")
    assert missing.status_code == 401
    assert missing.headers.get("www-authenticate") == "Bearer"

    wrong = client.get(
        "/api/capabilities",
        headers={"Authorization": "Bearer nope"},
    )
    assert wrong.status_code == 401

    ok = client.get(
        "/api/capabilities",
        headers={"Authorization": "Bearer top-secret"},
    )
    assert ok.status_code == 200


def test_auth_check_endpoint_requires_valid_token() -> None:
    config = _loopback_config(
        bind_host="0.0.0.0",
        auth_required=True,
        api_token="token",
    )
    client = TestClient(create_app(config))
    assert client.get("/api/auth/check").status_code == 401
    assert (
        client.get(
            "/api/auth/check",
            headers={"Authorization": "Bearer token"},
        ).json()
        == {"ok": True}
    )
