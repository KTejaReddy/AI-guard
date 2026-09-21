# AI Guard — Privacy Audit

**Date:** 2026-09-16 · **Version:** 1.1.0 · **Method:** full-source outbound-request review + live measurement on 8 real AI sites (1,086 requests observed — evidence `tests/e2e/real-sites-report.json`).

## What was measured on the live web

While browsing all 8 supported real sites with the built extension:

- requests initiated by the extension (`initiator` = `chrome-extension://…`): **0**
- requests to localhost / private ranges: **0**
- extension-caused page exceptions: **0**

## Full outbound-capability review of the source

| Construct | Where it appears | Purpose |
| --- | --- | --- |
| `fetch(` | `src/background/fetcher.ts` only | Citation reachability checks: **GET of a cited URL only**, user-revocable, off by default-able, 400 KB read cap, refuses loopback/private/file/data targets, sends no page text, no cookies/referrer attached by the extension |
| `XMLHttpRequest` / `WebSocket` / `sendBeacon` / `EventSource` | **nowhere** | — |
| "telemetry" / "analytics" / "tracking" | **nowhere in product code** (the word appears only in a test asserting its absence) | — |
| Remote scripts / remote CSS / remote fonts | **nowhere** — every asset is bundled | — |
| `chrome.identity`, `chrome.cookies`, `chrome.history`, `chrome.downloads` | **not requested, not used** | — |

The extension contains **no AI model, calls no AI API, and has no backend**. There is no account, no sync, no server.

## What is stored, where

| Data | Location | Leaving the device? |
| --- | --- | --- |
| Knowledge-vault facts (+ version ledger), requirements, goals, decisions | IndexedDB, extension origin; optionally encrypted at rest (AES-GCM/PBKDF2, opt-in) | Never |
| Audit history (verdicts + counts, response text retained locally for comparison) | IndexedDB | Never |
| Settings, dismissal memory, local usage counters ("telemetry" in name only — local tables only) | IndexedDB / `chrome.storage` | Never |

## Network requests that can ever occur

1. **Citation checks** (only when a response contains URLs and citation checking is enabled): GET of the cited URL. Disable via Settings → Citations, or per-audit.
2. Nothing else. No update pings, no config fetches, no crash reports.

## Secrets / personal data handling

- Privacy Guard detection is fully local; detected items are shown with context snippets **inside the closed-shadow UI** and are never persisted or transmitted.
- Redaction ("Remove & paste") rewrites the local clipboard payload only.
- The 21/21 security probe verified: no transmission, no persistence of detected secrets, worker survival under hostile payloads.

## Clearing local data

Dashboard → Settings → **Clear all data** (facts, audits, requirements, settings), or remove the extension (IndexedDB is origin-scoped and destroyed with it). Export/import is a local JSON file the user saves themselves.

## Telemetry

None. There is no opt-in or opt-out because there is nothing to opt into: the build contains no send-capable code path other than citation GETs.
