"""Phase 4 tests: desktop scanning (roots, background jobs, UTC timing, paths).

A temporary database is created with the existing ``Database.initialize`` and a
temporary directory acts as the allowlisted scan root. The unmodified
``ScanService`` is exercised end-to-end for the success path and replaced with a
failing double for the failure path. No production database or ``app/`` module
is modified.

Run with::

    .venv/bin/python -m pytest tests/test_api_scanning.py -q
"""

from __future__ import annotations

import sqlite3
import time
from collections.abc import Callable, Iterator

import pytest
from fastapi.testclient import TestClient

from api.config import ApiConfig
from api.deps import _build_services_cached
from api.main import create_app
from app.database.database import Database


# ---------------------------------------------------------------------------
# Helpers / fixtures
# ---------------------------------------------------------------------------


def _make_client(
    db_path: str,
    scan_roots: tuple[tuple[str, str], ...],
    *,
    auth: bool = False,
    token: str | None = None,
):
    config = ApiConfig(
        bind_host="0.0.0.0" if auth else "127.0.0.1",
        database_path=db_path,
        debug=True,
        auth_required=auth,
        api_token=token,
        scan_roots=scan_roots,
    )
    app = create_app(config)
    return app, TestClient(app)


def _wait_for(predicate: Callable[[], bool], timeout: float = 20.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return predicate()


@pytest.fixture()
def scan_root(tmp_path) -> Iterator[tuple[str, str]]:
    root = tmp_path / "scanroot"
    root.mkdir()
    (root / "note.txt").write_text("hello digital junk", encoding="utf-8")
    _build_services_cached.cache_clear()
    yield ("testroot", str(root))
    _build_services_cached.cache_clear()


@pytest.fixture()
def db_path(tmp_path) -> Iterator[str]:
    path = str(tmp_path / "scanning.db")
    Database(database_path=path).initialize()
    yield path


# ---------------------------------------------------------------------------
# Scan roots
# ---------------------------------------------------------------------------


def test_scan_roots_returns_id_and_label_without_abs_path(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    _, client = _make_client(db_path, (scan_root,))
    response = client.get("/api/scan-roots")
    assert response.status_code == 200

    body = response.json()
    assert len(body) == 1
    assert body[0]["id"] == "testroot"
    assert body[0]["label"]

    # The absolute filesystem path must never be exposed.
    assert scan_root[1] not in response.text
    assert "/" not in body[0]["label"]
    assert set(body[0]) == {"id", "label"}


def test_unknown_scan_root_is_rejected(db_path: str, scan_root: tuple[str, str]) -> None:
    _, client = _make_client(db_path, (scan_root,))
    response = client.post(
        "/api/scans/desktop", json={"source": "desktop", "rootId": "nope"}
    )
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "unknown_scan_root"
    assert scan_root[1] not in response.text


# ---------------------------------------------------------------------------
# Path validation
# ---------------------------------------------------------------------------


def test_absolute_relative_path_is_rejected(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    _, client = _make_client(db_path, (scan_root,))
    response = client.post(
        "/api/scans/desktop",
        json={
            "source": "desktop",
            "rootId": "testroot",
            "relativePath": "/etc",
        },
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_relative_path"


def test_traversal_is_rejected(db_path: str, scan_root: tuple[str, str]) -> None:
    _, client = _make_client(db_path, (scan_root,))
    response = client.post(
        "/api/scans/desktop",
        json={"source": "desktop", "rootId": "testroot", "relativePath": ".."},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "path_outside_root"


def test_symlink_escape_is_rejected(
    db_path: str, scan_root: tuple[str, str], tmp_path
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.txt").write_text("nope", encoding="utf-8")
    link = (tmp_path / "scanroot") / "escape"
    link.symlink_to(outside, target_is_directory=True)

    _, client = _make_client(db_path, (scan_root,))
    response = client.post(
        "/api/scans/desktop",
        json={"source": "desktop", "rootId": "testroot", "relativePath": "escape"},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "path_outside_root"
    assert str(outside) not in response.text


def test_missing_subdirectory_is_rejected(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    _, client = _make_client(db_path, (scan_root,))
    response = client.post(
        "/api/scans/desktop",
        json={"source": "desktop", "rootId": "testroot", "relativePath": "missing"},
    )
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "scan_path_not_found"


def test_mobile_source_is_rejected(db_path: str, scan_root: tuple[str, str]) -> None:
    _, client = _make_client(db_path, (scan_root,))
    response = client.post(
        "/api/scans/desktop", json={"source": "mobile", "rootId": "testroot"}
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_unsupported_options_are_ignored_not_accepted(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    """Disabling always-on scanner behaviour cannot be honoured."""

    _, client = _make_client(db_path, (scan_root,))
    response = client.post(
        "/api/scans/desktop",
        json={
            "source": "desktop",
            "rootId": "testroot",
            "options": {
                "detectExactDuplicates": False,
                "detectNearDuplicates": False,
                "extractContent": True,
            },
        },
    )
    assert response.status_code == 202
    accepted = response.json()

    assert accepted["acceptedOptions"] == {"extractContent": True}
    ignored = {item["option"]: item["reason"] for item in accepted["ignoredOptions"]}
    assert set(ignored) == {"detectExactDuplicates", "detectNearDuplicates"}
    assert all(reason for reason in ignored.values())
    assert accepted["fixed"] == {
        "nearDuplicateThreshold": 8,
        "exactDuplicateDetection": "always_enabled",
        "nearDuplicateDetection": "always_enabled",
        "contentExtraction": "always_when_supported",
    }

    # Let the background scan finish so teardown is clean.
    job_id = accepted["jobId"]
    assert _wait_for(
        lambda: client.get(f"/api/jobs/{job_id}").json().get("status")
        == "completed"
    )


# ---------------------------------------------------------------------------
# Authentication
# ---------------------------------------------------------------------------


def test_scanning_requires_auth_when_configured(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    _, client = _make_client(db_path, (scan_root,), auth=True, token="secret")

    roots = client.get("/api/scan-roots")
    assert roots.status_code == 401

    start = client.post(
        "/api/scans/desktop", json={"source": "desktop", "rootId": "testroot"}
    )
    assert start.status_code == 401

    authorized = client.get(
        "/api/scan-roots", headers={"Authorization": "Bearer secret"}
    )
    assert authorized.status_code == 200


# ---------------------------------------------------------------------------
# Successful background scan + UTC persistence
# ---------------------------------------------------------------------------


def test_desktop_scan_runs_in_background_and_records_utc(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    app, client = _make_client(db_path, (scan_root,))

    response = client.post(
        "/api/scans/desktop",
        json={"source": "desktop", "rootId": "testroot"},
    )
    assert response.status_code == 202
    accepted = response.json()
    assert accepted["source"] == "desktop"
    assert accepted["rootId"] == "testroot"
    assert accepted["jobId"].startswith("job-")
    assert accepted["fixed"]["nearDuplicateThreshold"] == 8
    assert accepted["fixed"]["contentExtraction"] == "always_when_supported"
    # ``extractContent`` defaults to false, which the unmodified scanner cannot
    # honour; it must be reported as ignored, never accepted.
    assert accepted["acceptedOptions"] == {
        "detectExactDuplicates": True,
        "detectNearDuplicates": True,
    }
    assert "extractContent" not in accepted["acceptedOptions"]
    ignored = {item["option"]: item["reason"] for item in accepted["ignoredOptions"]}
    assert set(ignored) == {"extractContent"}
    assert ignored["extractContent"]
    # The absolute root path must never be echoed back.
    assert scan_root[1] not in response.text

    scan_id = accepted["scanId"]
    assert scan_id is not None

    completed = _wait_for(
        lambda: client.get(f"/api/scans/{scan_id}/progress").json().get("status")
        == "completed"
    )
    assert completed

    progress = client.get(f"/api/scans/{scan_id}/progress").json()
    assert progress["status"] == "completed"
    assert progress["phase"] == "done"
    assert progress["jobId"] == accepted["jobId"]
    assert progress["total"] >= 1
    assert progress["startedAt"]["kind"] == "utc"
    assert progress["completedAt"]["kind"] == "utc"

    detail = client.get(f"/api/scans/{scan_id}").json()
    assert detail["status"] == "completed"
    assert detail["filesProcessed"] >= 1
    assert detail["startedAt"]["kind"] == "utc"
    assert detail["startedAt"]["epochMs"] is not None
    assert detail["completedAt"]["kind"] == "utc"
    # Historical legacy column stays explicitly timezone-unknown.
    assert detail["legacyStartedAt"]["kind"] == "naive_server_local"
    assert detail["legacyStartedAt"]["epochMs"] is None

    # The additive scan_times row holds offset-aware UTC; the legacy scans
    # columns are untouched and remain naive.
    with sqlite3.connect(db_path) as connection:
        started_utc, completed_utc = connection.execute(
            "SELECT started_at_utc, completed_at_utc FROM scan_times WHERE scan_id = ?",
            (scan_id,),
        ).fetchone()
        legacy_started = connection.execute(
            "SELECT started_at FROM scans WHERE id = ?", (scan_id,)
        ).fetchone()[0]

    assert started_utc.endswith("+00:00")
    assert completed_utc is not None and completed_utc.endswith("+00:00")
    assert "+" not in legacy_started

    # The job is registered against the produced scan id.
    assert app.state.jobs.get_by_scan(scan_id) is not None


# ---------------------------------------------------------------------------
# Job-id polling (distinct from scan-id polling)
# ---------------------------------------------------------------------------


def test_job_can_be_polled_by_job_id(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    _, client = _make_client(db_path, (scan_root,))
    accepted = client.post(
        "/api/scans/desktop", json={"source": "desktop", "rootId": "testroot"}
    ).json()
    job_id = accepted["jobId"]

    first = client.get(f"/api/jobs/{job_id}")
    assert first.status_code == 200
    assert first.json()["jobId"] == job_id
    assert first.json()["source"] == "desktop"
    assert first.json()["rootId"] == "testroot"

    assert _wait_for(
        lambda: client.get(f"/api/jobs/{job_id}").json().get("status")
        == "completed"
    )

    final = client.get(f"/api/jobs/{job_id}").json()
    assert final["status"] == "completed"
    assert final["phase"] == "done"
    assert final["error"] is None
    assert final["scanId"] is not None
    assert final["startedAt"]["kind"] == "utc"
    assert final["completedAt"]["kind"] == "utc"

    progress = client.get(f"/api/jobs/{job_id}/progress").json()
    assert progress["jobId"] == job_id
    assert progress["scanId"] == final["scanId"]
    assert progress["status"] == "completed"
    assert progress["phase"] == "done"

    # A job id is a different namespace and is never accepted as a scan id.
    assert job_id != str(final["scanId"])
    assert client.get(f"/api/scans/{job_id}").status_code == 422

    # A completed job stays observable (well within the retention window).
    assert client.get(f"/api/jobs/{job_id}").status_code == 200


def test_job_current_file_exposes_basename_only(
    db_path: str, tmp_path
) -> None:
    """``currentFile`` must never reveal directories or the server path."""

    root = tmp_path / "root"
    nested = root / "private" / "sub"
    nested.mkdir(parents=True)
    (nested / "photo.txt").write_text("secret contents", encoding="utf-8")

    _, client = _make_client(db_path, (("testroot", str(root)),))
    accepted = client.post(
        "/api/scans/desktop", json={"source": "desktop", "rootId": "testroot"}
    ).json()
    job_id = accepted["jobId"]

    observed: list[str | None] = []
    while True:
        progress = client.get(f"/api/jobs/{job_id}/progress").json()
        observed.append(progress["currentFile"])
        if progress["status"] in {"completed", "failed"}:
            break
        time.sleep(0.05)

    for current in observed:
        if current is None:
            continue
        assert current == "photo.txt", current
        assert "/" not in current
        assert "\\" not in current
        assert str(root) not in current
        assert "private" not in current

    assert observed[-1] == "photo.txt"

    for path in (f"/api/jobs/{job_id}", f"/api/jobs/{job_id}/progress"):
        response = client.get(path)
        assert response.status_code == 200, path
        body = response.json()
        assert body["currentFile"] == "photo.txt"
        # Neither the absolute path nor any parent directory leaks.
        assert str(root) not in response.text
        assert "private" not in response.text
        assert "sub/photo.txt" not in response.text


def test_unknown_job_id_is_404_for_both_endpoints(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    _, client = _make_client(db_path, (scan_root,))
    for path in ("/api/jobs/job-does-not-exist", "/api/jobs/job-does-not-exist/progress"):
        response = client.get(path)
        assert response.status_code == 404, path
        assert response.json()["error"]["code"] == "unknown_job", path


def test_post_survives_slow_scan_creation_and_job_polling_recovers(
    db_path: str,
    scan_root: tuple[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """If the row is not created within the POST wait, ``scanId`` is null.

    The job id remains the reliable handle, and the job endpoint later exposes
    the database scan id once the row exists.
    """

    import api.jobs.runner as runner_module

    class SlowScanService:
        def __init__(self, database=None, **_kwargs) -> None:
            self.database = database

        def scan(self, directory, progress_callback=None):  # noqa: ANN001
            # Simulate directory enumeration taking longer than the POST wait.
            time.sleep(1.6)
            scan_id = self.database.create_scan(directory)
            self.database.update_scan_statistics(
                scan_id=scan_id,
                files_found=0,
                files_processed=0,
                files_failed=0,
                total_size_bytes=0,
            )
            self.database.complete_scan(scan_id)
            return _ScanResult(scan_id=scan_id)

    monkeypatch.setattr(runner_module, "ScanService", SlowScanService)

    _, client = _make_client(db_path, (scan_root,))
    response = client.post(
        "/api/scans/desktop", json={"source": "desktop", "rootId": "testroot"}
    )
    assert response.status_code == 202
    accepted = response.json()
    job_id = accepted["jobId"]
    assert accepted["scanId"] is None

    # At this point the scan row genuinely does not exist yet.
    with sqlite3.connect(db_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM scans").fetchone()[0] == 0

    pending = client.get(f"/api/jobs/{job_id}").json()
    assert pending["scanId"] is None
    assert pending["status"] in {"queued", "running"}

    assert _wait_for(
        lambda: client.get(f"/api/jobs/{job_id}").json().get("status")
        == "completed",
        timeout=30.0,
    )

    final = client.get(f"/api/jobs/{job_id}").json()
    assert final["completedAt"] is not None
    scan_id = final["scanId"]
    assert scan_id is not None

    detail = client.get(f"/api/scans/{scan_id}").json()
    assert detail["status"] == "completed"
    assert detail["startedAt"]["kind"] == "utc"


class _ScanResult:
    """Minimal stand-in for ``ScanResult`` used by the slow-scan test."""

    def __init__(self, scan_id: int | None) -> None:
        self.scan_id = scan_id
        self.successful_count = 0
        self.failed_count = 0


def test_finished_jobs_pruned_only_after_retention(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from api.jobs import registry as registry_module

    monkeypatch.setattr(registry_module, "JOB_RETENTION_SECONDS", -1)

    registry = registry_module.JobRegistry()
    try:
        finished = registry.create("testroot", "/tmp/root")
        registry.bind_scan(finished, 123)
        finished.update(
            status="completed", completed_at_utc=registry_module.utc_now()
        )
        running = registry.create("testroot", "/tmp/root")
        running.update(status="running", started_at_utc=registry_module.utc_now())

        # Finished and expired jobs are gone; running jobs are never pruned.
        assert registry.get(finished.job_id) is None
        assert registry.get_by_scan(123) is None
        assert registry.get(running.job_id) is not None
    finally:
        registry.shutdown()


def test_scan_detail_missing_id_is_404(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    _, client = _make_client(db_path, (scan_root,))
    assert client.get("/api/scans/999999").status_code == 404
    assert client.get("/api/scans/999999/progress").status_code == 404


# ---------------------------------------------------------------------------
# Failure handling
# ---------------------------------------------------------------------------


def test_failed_scan_is_reported_without_leaking_paths(
    db_path: str,
    scan_root: tuple[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import api.jobs.runner as runner_module

    class FailingScanService:
        def __init__(self, **_kwargs) -> None:
            pass

        def scan(self, directory, progress_callback=None):  # noqa: ANN001
            raise RuntimeError(f"boom: {directory} is unreadable")

    monkeypatch.setattr(runner_module, "ScanService", FailingScanService)

    _, client = _make_client(db_path, (scan_root,))
    response = client.post(
        "/api/scans/desktop", json={"source": "desktop", "rootId": "testroot"}
    )
    assert response.status_code == 202
    accepted = response.json()
    assert accepted["scanId"] is None
    job_id = accepted["jobId"]

    assert _wait_for(
        lambda: client.get(f"/api/jobs/{job_id}").json().get("status")
        == "failed"
    )

    # A failed job remains observable (within the retention window).
    failed = client.get(f"/api/jobs/{job_id}")
    assert failed.status_code == 200
    body = failed.json()
    assert body["status"] == "failed"
    assert body["phase"] == "failed"
    assert body["scanId"] is None
    assert body["error"]["code"] == "scan_failed"

    progress = client.get(f"/api/jobs/{job_id}/progress")
    assert progress.status_code == 200
    assert progress.json()["status"] == "failed"
    assert progress.json()["scanId"] is None

    # The generic message and the whole response never expose a path.
    assert scan_root[1] not in body["error"]["message"]
    assert scan_root[1] not in failed.text
    assert "boom" not in body["error"]["message"]


def test_scan_history_still_lists_desktop_scans(
    db_path: str, scan_root: tuple[str, str]
) -> None:
    """Phase 3 regression: the read-only list endpoint still works."""
    _, client = _make_client(db_path, (scan_root,))
    assert client.get("/api/scans").status_code == 200
    assert client.get("/api/scans", params={"source": "mobile"}).json() == []
