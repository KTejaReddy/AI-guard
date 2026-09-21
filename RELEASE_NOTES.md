# Release Notes — AI Guard 1.1.0 (audited production build)

**Date:** 2026-09-16 · **Channel:** production · **Manifest:** MV3 · **AI-free:** yes (deterministic local code only)

## What changed since the last audited build

### Found on real websites and fixed
- **User's own message was audited as an AI answer** (found live on grok.com): sites style the user's turn with the same prose classes as answers, so the heuristic response discovery matched it and AI Guard produced a bogus "review" verdict on the user's own words. Now the watcher drops the composer's container and any echo of the text you just sent (`isPromptEcho`, deterministic, site-independent), with a double-check before every audit. 9 new regression tests (unit 155 → 164).
- **`http://[::1]:9/` slipped past citation validation** (found by the new extension-level security probe): the URL pattern excluded brackets, so an IPv6 loopback citation was silently ignored. Now extracted and explicitly flagged as "local or private address"; all private/loopback http(s) targets are flagged, and `file:`/`ftp:`/`javascript:`/`data:` URLs are never treated as sources.

### New, from this audit
- **Real-website live probe** (`tests/adversarial/real-sites.mjs`): three genuinely live stages — static-markup selector check against what each AI site serves *today*, live-page injection/health/privacy check in real Chrome, and an interactive stage that types a real prompt, watches streaming, and verifies the automatic audit against the worker's stored record. 55/55 assertions. Sites that require sign-in are reported BLOCKED, never PASS.
- **Extension-level security probe** (`security-probe.mjs`, 21/21): malformed/unknown/oversized/prototype-polluting messages at the worker boundary, stored-XSS round-trip through the vault UI, SSRF-shaped citation targets, worker survival + history integrity.
- **Measured performance audit** (`perf-audit.mjs`): page CPU overhead ≤ 0.21 % on real sites; audits 14–129 ms up to 200k chars; vault scale to 10,000 facts (new `facts.addMany` batch API used for scale seeding; the UI path is unchanged).
- **Main-frame-aware test harness** (`evaluateMainFrame`) — real sites keep subframes, and the earlier harness read the wrong context on them.

### Verification on the final code
typecheck clean · unit **164/164** · e2e **33/33** · adversarial browser matrix **113/113** · engine metrics **122/122 (0 FP / 0 FN)** · live citations **19/19** · real-website probe **55/55** · security probe **21/21**.

### Known limits (unchanged, documented)
Deterministic-only detection (no AI model): paraphrase-without-value conflicts are not detected; citation support is keyword-level; signed-in site behaviour unverified (no credentials, none bypassed); Firefox unverified; installed-Chrome automation blocked by Chrome policy (human Load-unpacked works normally). Full list: `KNOWN_LIMITATIONS.md`.
