# Stage 7 — Android End-to-End Validation Guide

This document describes how to reproduce, on Android, the end-to-end flow that
Stages 1–6 built: **SAF folder discovery → SHA-256 hashing → metadata ingest →
explicit-consent content upload → interruption/recovery → finalize**, plus the
compatibility checks that gate each step.

It is a **procedure and checklist**, not a record of results. Actual outcomes
belong in [`stage7-evidence.md`](./stage7-evidence.md). Nothing in this
document asserts that any run has passed.

> Scope note: this is the mobile client in `mobile/`. The Python/Streamlit app in
> the repository root is a separate application and is **not** exercised here.

---

## 0. What "end to end" means here

The validated path is the mobile scan lifecycle against the real FastAPI service
in `api/`:

1. Pick a folder through the Android Storage Access Framework (SAF).
2. Enumerate files and hash each one with the platform SHA-256 digest.
3. Register a scan and ingest API-safe metadata (no local paths, no tokens).
4. Pause at `awaiting_consent`; upload file content **only** after explicit
   opt-in (`uploadConsent === 'granted'` and `uploadScope === 'content_extraction'`).
5. Survive interruption (app backgrounded/killed, network loss) and resume
   without losing the bounded retry budget.
6. Finalize, or finish with unresolved assets, and reconcile server state.

Everything below is read-only with respect to the repository: no production
code, tests, dependencies, config, backend or database changes are required to
run this guide.

---

## 1. Prerequisites

- Python environment for the API: `.venv` at the repository root, with
  `requirements.txt` and `requirements-api.txt` installed.
- Node dependencies for the mobile app: `mobile/node_modules` present
  (`npm install` inside `mobile/` if missing).
- An Android target: either an **emulator** (Android Studio AVD) or a
  **physical device** with USB debugging enabled.
- The backend and the Android target must be able to reach each other on the
  network (see §3).

Optional, only if you intend to exercise PDF OCR fallback: Tesseract and
poppler installed on the API host. Without them, PDF text extraction still
works for text-bearing PDFs; OCR fallback is simply unavailable. Do not claim
OCR unless it actually ran.

---

## 2. Start the API reproducibly

The API is a FastAPI app served by uvicorn. It is **separate** from the
Streamlit app and never imports it.

### 2.1 Loopback (emulator-friendly default)

From the repository root:

```bash
.venv/bin/uvicorn api.main:app --host 127.0.0.1 --port 8000
```

- Default bind is `127.0.0.1:8000` (`DJ_BIND_HOST` / `DJ_BIND_PORT`).
- On a loopback bind, authentication is **off by default** and the API is only
  reachable from the same machine.
- `GET /api/health` is public and returns `status`, `version`, `bindScope` and
  `authRequired` — use it as the readiness probe.

### 2.2 LAN bind (required for a physical device)

A physical phone cannot reach `127.0.0.1` on your computer. Bind to the LAN
address instead:

```bash
DJ_API_TOKEN='<set-a-strong-token-in-your-shell>' \
  .venv/bin/uvicorn api.main:app --host 0.0.0.0 --port 8000
```

- Binding beyond loopback **requires** `DJ_API_TOKEN`; the app refuses to start
  otherwise (`validate_bind_safety`). This is intentional fail-closed behavior.
- With a non-loopback bind, `authRequired` becomes `true` automatically.
- Never paste a real token into a document, commit, screenshot or log. Set it in
  your shell environment only.

### 2.3 Relevant environment variables (names only)

All are optional; defaults shown. Values are never recorded here.

| Variable | Purpose | Default |
| --- | --- | --- |
| `DJ_BIND_HOST` | Bind address | `127.0.0.1` |
| `DJ_BIND_PORT` | Bind port | `8000` |
| `DJ_API_TOKEN` | Bearer token required off-loopback | unset |
| `DJ_AUTH_REQUIRED` | Explicit auth override | derived from bind host |
| `DJ_CORS_ORIGINS` | Comma-separated allowlist | empty |
| `DJ_DATABASE_PATH` | SQLite path | `data/digital_junk_ai.db` |
| `DJ_SCAN_ROOTS` | `id=path` allowlisted roots | common home folders |
| `DJ_MAX_UPLOAD_FILES` | Upload file-count limit | `5000` |
| `DJ_MAX_BYTES_PER_FILE` | Per-file byte limit | 100 MiB |
| `DJ_MAX_TOTAL_BYTES` | Total byte limit | 2 GiB |
| `DJ_UPLOAD_TICKET_TTL_SECONDS` | One-time ticket lifetime | `900` |
| `DJ_MOBILE_CONTENT_RETENTION_DAYS` | Extracted-text retention | `30` |

`DJ_DEBUG=true` additionally enables `/docs` and `/openapi.json`.

---

## 3. Emulator vs physical-device URLs

The mobile app talks to the API through a **base URL configured in Settings**,
not a compiled-in constant. The correct value depends on the target.

### 3.1 Android emulator

The emulator's own `localhost` is the emulator, not your computer. Use the
emulator's host-loopback alias:

```
http://10.0.2.2:8000
```

- `10.0.2.2` maps to the host machine's `127.0.0.1` from inside a standard
  Android Studio AVD.
- With the loopback API bind (§2.1), no bearer token is required.
- This is **emulator testing**, not physical-device testing.

### 3.2 Physical device

Use the computer's LAN IP address and the LAN bind (§2.2):

```
http://<your-computer-lan-ip>:8000
```

- Find the LAN IP with your OS network settings (e.g. `ip addr` / `ifconfig`).
- The phone and computer must be on the same network and the port must not be
  blocked by a firewall.
- A bearer token is **required**; configure it in Settings (§4).
- This is **physical-device testing** and must be recorded separately from
  emulator runs.

### 3.3 URL rules

- Always include the scheme (`http://` or `https://`) and the port.
- Do not hardcode `localhost` for a physical device; it will point at the phone.
- The app validates the URL shape in Settings and rejects malformed values.

---

## 4. Bearer-token setup (no secrets in this repo)

The backend uses a **single process-wide bearer token**, not per-user accounts.

1. Choose a strong random token and export it in the API shell as
   `DJ_API_TOKEN` (see §2.2). Do not write it to a file that is committed.
2. In the app, open **Settings**, enter the backend URL, and save the token.
   The token is stored in the platform secure store (Android Keystore-backed),
   never in AsyncStorage, never logged, and never placed in API payloads.
3. Use the Settings "test" action to confirm the backend and token are accepted
   before scanning.

Rules enforced by the client and server:

- The token travels only in the `Authorization: Bearer …` header.
- Missing or invalid tokens yield HTTP 401 with a generic message.
- Tokens are never persisted in scan sessions, upload tickets, or evidence.

**Do not** put real credentials in this document, in `stage7-evidence.md`, in
screenshots, or in commits. Record only "token configured: yes/no".

---

## 5. Validation checklists

Each item is a discrete, observable check. Mark results in
`stage7-evidence.md`; leave them blank until actually run. "N/A" is a valid
result when a precondition (e.g. OCR tooling) is absent — but never mark a check
"pass" without observing it.

### 5.1 Connectivity and compatibility

- [ ] `GET /api/health` returns `status: "ok"` and the expected `version`.
- [ ] `bindScope` matches the bind used (`loopback` for emulator, `lan` for
      physical device).
- [ ] `authRequired` matches expectation (`false` loopback, `true` LAN).
- [ ] `GET /api/capabilities` succeeds with the configured token.
- [ ] `mobile.metadataIngestion` is `true`.
- [ ] `mobile.deviceSha256Reported` is `true`.
- [ ] `mobile.serverSha256VerifiedOnUpload` is `true`.
- [ ] `mobile.contentUpload` is `"explicit_opt_in"`.
- [ ] `mobile.nearDuplicates.available` is `false` (expected; not a failure).
- [ ] `textExtraction` and `textExtractionFormats` match the files under test.
- [ ] `pdfOcrFallback` reflects whether OCR tooling is installed.

### 5.2 SAF discovery and hashing

- [ ] Tapping scan opens the system SAF folder picker.
- [ ] Selecting a folder enumerates files recursively.
- [ ] Each file's SHA-256 is a 64-character hex digest.
- [ ] A deliberately empty file hashes to the empty-string SHA-256
      (`e3b0c442…b855`) and is treated as a true zero-byte file.
- [ ] A provider that cannot report size is handled without crashing (size may
      be reported as `0`; this ambiguity is a known limitation).
- [ ] Cancelling during discovery stops cleanly between files (the native digest
      call itself is not interruptible).
- [ ] No `content://` or `file://` URI appears in any API request payload.

### 5.3 Metadata ingest and scan registration

- [ ] A scan is created and metadata is ingested in batches (≤ 500 assets).
- [ ] The UI shows a truthful phase; it does not show "completed" before the
      backend confirms.
- [ ] No local paths, tokens, or tickets appear in ingested metadata.

### 5.4 Consent gate

- [ ] With content upload available, the scan pauses at `awaiting_consent`
      before any file content is sent.
- [ ] Declining consent finalizes without content upload and without errors.
- [ ] Granting consent records `uploadConsent: granted` and
      `uploadScope: content_extraction`.
- [ ] Content upload begins only after consent is granted.
- [ ] A persist failure during the consent transition does not upload or
      finalize (surfaces a `persist_failed` path).

### 5.5 Upload and verification

- [ ] Supported extensions (`.txt`, `.pdf`, `.docx`, `.csv`, `.xlsx`) upload.
- [ ] Unsupported extensions are skipped as unsupported, not uploaded.
- [ ] The server verifies size and SHA-256; a mismatch is reported, not hidden.
- [ ] One-time upload tickets are used and not reused.
- [ ] Per-asset outcomes are truthful (`extracted`, `no_text`,
      `verification_failed`, `extraction_failed`, etc.).
- [ ] No token, ticket, or local URI is persisted in the session or evidence.

### 5.6 Interruption and recovery

- [ ] Backgrounding the app mid-upload and returning resumes correctly.
- [ ] Killing and relaunching the app restores the session and its retry budget.
- [ ] Losing network mid-upload surfaces a retryable state, not a false success.
- [ ] Retry reconciles with the server before re-uploading (no duplicate work).
- [ ] An asset is parked as `unresolved` only after the bounded attempts
      (1 try + 2 retries) are exhausted.
- [ ] Cancelling during upload aborts in-flight work and reconciles state.
- [ ] Finalizing with unresolved assets is blocked or explicitly acknowledged,
      per the existing rules.

### 5.7 Finalize and reconciliation

- [ ] Finalize succeeds only when the server confirms it.
- [ ] Aggregate upload summary matches per-asset outcomes.
- [ ] History reflects the completed scan with a truthful status.

---

## 6. Emulator vs physical-device separation

These are **distinct** validation tracks and must not be conflated:

| Aspect | Emulator | Physical device |
| --- | --- | --- |
| Base URL | `http://10.0.2.2:8000` | `http://<lan-ip>:8000` |
| API bind | loopback (`127.0.0.1`) | LAN (`0.0.0.0`) |
| Auth | typically off | required (`DJ_API_TOKEN`) |
| SAF provider | emulator storage provider | real device storage / SD card |
| Interruption realism | limited (host-controlled) | real backgrounding/kill |
| Evidence track | "emulator" | "physical device" |

Record each track separately in the evidence file. A green emulator run does
**not** imply physical-device validation, and vice versa.

---

## 7. Known limitations to state honestly

- The native SHA-256 digest cannot be interrupted mid-file; cancellation is
  cooperative between files.
- A provider that cannot report file size may be indistinguishable from a true
  zero-byte file (`0`).
- Near-duplicate detection is **not available** for mobile uploads
  (`requires_compatible_perceptual_hashes`); do not claim it.
- PDF OCR fallback depends on Tesseract/poppler being installed on the API host.
- No EAS build is part of this stage; builds are reviewed and authorized
  separately.

---

## 8. What this stage does NOT do

- It does not modify production code, tests, dependencies, config, backend, or
  database.
- It does not perform or claim physical-device validation.
- It does not authorize an EAS build.
- It does not commit, push, reset, or amend Git history.
