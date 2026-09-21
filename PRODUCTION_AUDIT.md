# AI Guard — Production Audit

**Date:** 2026-09-16 · **Baseline:** v1.0.0 at audit start (144 unit / 33 e2e / 113 adversarial-matrix / 122 engine-metrics / 19 live-citations) → **released as v1.1.0** (164 unit tests) · **Scope:** full source tree (76 files, ~16.7k lines), manifest, build, tests, release process.

Method: every subsystem was re-inspected from source — not from the previous session's report — against the 32-phase production requirements. Findings below; fixes are applied in the same session and re-verified with the full battery.

## Second audit pass (real-web production audit, 2026-09-16)

The full real-web audit (`REAL_WEB_TEST_REPORT.md`, `SECURITY_AUDIT.md`, `PERFORMANCE_AUDIT.md`) found and fixed:

| Finding | Severity | Fix |
| --- | --- | --- |
| User's own message audited as an AI answer (live grok.com) | 🔴 Critical (false verdicts on user text) | `isPromptEcho` + composer-container exclusion in the watcher + pre-audit self-turn check; 9 regression tests; re-verified live in both directions |
| `http://[::1]:9/` invisible to citation extraction | 🟠 High | IPv6-host-aware URL pattern + explicit "local or private address" shape validation |
| Probe harness read subframes instead of main frames (measurement error) | 🔵 Low | main-frame-aware `evaluateMainFrame` |
| Bulk seeding for scale tests was O(n) runtime messages | 🔵 Low | `facts.addMany` batch API (test-only path; UI unchanged) |

---

## Verdict

The v1 architecture is sound and most phases are already met: the trust firewall (`decideFactWrite`) is correct, engines are pure and deterministic, permissions are minimal, the content script is closed-shadow with fail-soft adapters, no telemetry exists, and the adversarial evidence base is real. The gaps found are concentrated in **audit modes, the provenance hierarchy, per-check toggles, adapter metadata, and accessibility** — all fixable without structural change.

| Component | Current state | Problem | Severity | Recommended fix |
| --- | --- | --- | --- | --- |
| `decideFactWrite` / provenance firewall | Correct: lower-trust values require explicit confirmation; version ledger preserved | — | ✅ OK | keep |
| Audit automation | `autoAudit: boolean` only | Spec (Phase 19) requires OFF / SMART / STRICT modes; no per-check toggles | 🟠 High | Add `auditMode` + `disabledSections` settings, wire content script, overlay, popup, dashboard, core audit |
| Provenance model | 5 tiers (`USER_CONFIRMED`, `AI_GENERATED`, `WEB_SOURCE`, `DOCUMENT`, `MANUAL_ENTRY`) | Spec hierarchy (Phases 4/6) also requires `USER_UPDATED`, `VERIFIED_SOURCE`, `UNVERIFIED` | 🟠 High | Extend enum + deterministic weights; update vault UI; keep back-compat with stored data |
| Adapter packs | Config-driven, fail-soft, 8 sites + generic; verified in real Chrome | Packs carry no explicit version/verification stamp, so DOM-drift triage relies on the file header | 🟡 Medium | Add `packVersion` + `domVerified` to every pack and surface it in the dashboard |
| Overlay accessibility | Closed shadow root, compact, dismissible | Tabs are click-only (no arrow keys), pill/panel lack ARIA roles, toasts are not announced to screen readers | 🟡 Medium | Add roles/aria-live/keyboard handling (Phases 24/27) |
| `ui.ts` element helper | Typed DOM builder, never misused | Exposes an unused `innerHTML` option — an XSS footgun even if currently unused | 🟡 Medium | Remove the option so unsafe HTML cannot be written through the shared helper |
| Packaging | Fflate zip, manifest reference check | Does not assert the release manifest is the *production* manifest (no test hosts, no dev URLs, no source maps) | 🟡 Medium | Add release assertions to `package.mjs` |
| Auto-audit gating | 60-char floor + settle delay + fingerprint dedupe | With SMART/STRICT modes, STRICT must audit every supported response (no floor) | 🟡 Medium | Mode-dependent gating in content script |
| Settings migration | `withDefaults` partial merge | Existing users' `autoAudit: false` must map to the new OFF mode, not silently re-enable auditing | 🟠 High (data-correctness) | Migration in `withDefaults` + unit test |
| Permissions | `storage, unlimitedStorage, scripting, tabs, contextMenus, notifications`; hosts limited to the 8 supported sites; citation fetches opt-in via `optional_host_permissions` | No `<all_urls>`; no broad grants. Nothing to narrow. | ✅ OK | keep |
| Security posture | No `innerHTML` anywhere in content/UI code; router never throws; fetcher refuses loopback/private/link-local and is permission-gated; CSP strict; sandbox page isolated with `connect-src 'none'` | — | ✅ OK | keep |
| Privacy posture | No telemetry, no network outside cited-URL checks; secrets redacted locally; full export/wipe UI | — | ✅ OK | keep |
| Error handling | Every adapter method fails soft; `adapterFailed` path verified in real Chrome; messaging has timeouts; DB failures surfaced | — | ✅ OK | keep |
| Onboarding | 4-step welcome flow, seeds real facts, stores real settings | Already meets Phase 25 | ✅ OK | keep |
| Tests | 144 unit + 33 e2e + 3 adversarial suites; no weakened tests | New features need their own tests (modes, migration, provenance tiers, section toggles) | 🟡 Medium | Add tests with the fixes |
| Documentation | README honest and current through the adversarial phase | Needs Phase-29/32 artifacts (`PRODUCTION_ACCEPTANCE_REPORT.md`, `FEATURE_MATRIX.md`) + refreshed numbers | 🔵 Low | Final phase |
| Firefox/Edge | Chrome-targeted build; architecture avoids Chrome-only APIs | No `browser.*` shim/packaging pass | 🔵 Low (documented limitation) | keep documented |
| Pure-paraphrase conflict detection | Not detectable without a model — documented honestly in UI and reports | Deterministic ceiling | ✅ OK (documented) | keep documented; alias/vocabulary layers already maximize deterministic recall |

Severity legend: 🔴 Critical · 🟠 High · 🟡 Medium · 🔵 Low · ✅ OK.

**No 🔴 Critical findings are open.** (The one critical bug found during the adversarial phase — the `facts.update` provenance bypass — was already fixed and is regression-tested.)

## Post-fix findings (resolved)

**Matrix-vs-production-build interaction.** The adversarial browser matrix's generic-adapter row drives the real `sites.enable` handler on `example.com`. On the shipped build that origin is intentionally not host-permitted, so the handler waits on a permission dialog that headless Chrome cannot answer — the dashboard `evaluate` then never settles and the suite died after the 8 site rows with a bare `CDP timeout: Runtime.evaluate` (100% reproducible, deterministic at check 64). Resolution: (1) the suite now **preflights** the loaded manifest and fails immediately with build instructions if `example.com` is absent; (2) `npm run build -- --test-hosts` remains the documented way to run the matrix; (3) the release packaging asserts the production manifest so the two variants can never be confused. Harness timeouts now also name the victim session, and CDP attach events record target descriptions to make future hangs diagnosable in one line.

## Fix order

1. 🟠 Settings: `auditMode` (off/smart/strict) + `disabledSections` + migration of `autoAudit`.
2. 🟠 Provenance hierarchy: `USER_UPDATED`, `VERIFIED_SOURCE`, `UNVERIFIED` + weights + vault UI.
3. 🟡 Core audit: honour `disabledSections`; STRICT mode removes the 60-char floor.
4. 🟡 Adapter packs: `packVersion`/`domVerified` metadata + dashboard display.
5. 🟡 Overlay/popup/dashboard: mode select, per-check toggles, ARIA roles, keyboard tabs, live regions.
6. 🟡 `ui.ts`: remove the `innerHTML` option.
7. 🟡 `package.mjs`: assert production manifest (no test hosts, no dev URLs, no source maps) and refresh release name.
8. Tests for every change; full battery re-run; release + Phase-29/32 documents.
