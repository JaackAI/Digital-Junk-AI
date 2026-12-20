# Stage 7 — Android E2E Evidence

This file records **observed** results for the procedure in
[`stage7-android-e2e.md`](./stage7-android-e2e.md). It starts blank on purpose.

> Status: **UNVERIFIED — no runs recorded.**
> No emulator or physical-device validation has been performed or claimed.
> Fill in only what you actually observe. Leave unrun items blank. Use `N/A`
> only when a documented precondition is genuinely absent (e.g. OCR tooling).

Do not record secrets. Never write a bearer token, upload ticket, local
`content://`/`file://` URI, or personal file path here. Record "token
configured: yes/no" only.

---

## Run metadata

Copy this block once per run. Keep emulator and physical-device runs separate.

```
Run ID:                       (e.g. emu-001 / phys-001)
Date/time (UTC):
Target type:                  emulator | physical device
Device / AVD model:
Android version:
App build:                    (dev server / local build; no EAS)
API version (from /health):
API bind:                     loopback | lan
Base URL used:                (10.0.2.2 or LAN IP; no secrets)
Token configured:             yes | no
Tester:
```

---

## 1. Connectivity and compatibility

| Check | Expected | Result | Notes |
| --- | --- | --- | --- |
| `GET /api/health` status | `ok` | | |
| `version` | matches API | | |
| `bindScope` | `loopback` (emu) / `lan` (phys) | | |
| `authRequired` | `false` (emu) / `true` (phys) | | |
| `GET /api/capabilities` | 200 with token | | |
| `mobile.metadataIngestion` | `true` | | |
| `mobile.deviceSha256Reported` | `true` | | |
| `mobile.serverSha256VerifiedOnUpload` | `true` | | |
| `mobile.contentUpload` | `explicit_opt_in` | | |
| `mobile.nearDuplicates.available` | `false` (expected) | | |
| `textExtraction` | matches test files | | |
| `textExtractionFormats` | matches test files | | |
| `pdfOcrFallback` | reflects tooling | | |

---

## 2. SAF discovery and hashing

| Check | Expected | Result | Notes |
| --- | --- | --- | --- |
| SAF folder picker opens | yes | | |
| Recursive enumeration | files listed | | |
| SHA-256 shape | 64 hex chars | | |
| Empty file digest | `e3b0c442…b855` | | |
| Unknown-size provider | no crash | | |
| Cancel during discovery | clean stop | | |
| No local URI in payloads | none | | |

---

## 3. Metadata ingest and registration

| Check | Expected | Result | Notes |
| --- | --- | --- | --- |
| Scan created | yes | | |
| Batches ≤ 500 assets | yes | | |
| Truthful phase labels | yes | | |
| No paths/tokens/tickets in metadata | none | | |

---

## 4. Consent gate

| Check | Expected | Result | Notes |
| --- | --- | --- | --- |
| Pauses at `awaiting_consent` | yes | | |
| Decline finalizes without upload | yes | | |
| Grant records consent + scope | yes | | |
| Upload starts only after consent | yes | | |
| Persist failure blocks upload/finalize | yes | | |

---

## 5. Upload and verification

| Check | Expected | Result | Notes |
| --- | --- | --- | --- |
| `.txt` uploads | yes | | |
| `.pdf` uploads | yes | | |
| `.docx` uploads | yes | | |
| `.csv` uploads | yes | | |
| `.xlsx` uploads | yes | | |
| Unsupported skipped | yes | | |
| Server verifies size + SHA-256 | yes | | |
| Ticket used once | yes | | |
| Truthful per-asset outcomes | yes | | |
| No token/ticket/URI persisted | none | | |

---

## 6. Interruption and recovery

| Check | Expected | Result | Notes |
| --- | --- | --- | --- |
| Background/return resumes | yes | | |
| Kill/relaunch restores session | yes | | |
| Retry budget preserved | yes | | |
| Network loss → retryable | yes | | |
| Reconcile before re-upload | yes | | |
| `unresolved` only after 3 attempts | yes | | |
| Cancel aborts + reconciles | yes | | |
| Finalize with unresolved handled | per rules | | |

---

## 7. Finalize and reconciliation

| Check | Expected | Result | Notes |
| --- | --- | --- | --- |
| Finalize confirmed by server | yes | | |
| Aggregate summary matches assets | yes | | |
| History shows truthful status | yes | | |

---

## Summary

```
Emulator run(s):        not run
Physical-device run(s): not run
Overall status:         UNVERIFIED
```

Physical-device validation is a separate track and has **not** been performed.
No EAS build was used. Update this summary only after completing the
corresponding run metadata and checklists above.
