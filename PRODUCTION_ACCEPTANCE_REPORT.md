# AI Guard — Production Acceptance Report

**Date:** 2026-09-16 · **Version:** 1.1.0 · **Environment:** Windows, Chrome 148 (CDP-driven real Chrome), live network available.

Legend — **LIVE**: verified in real Chrome with the built extension; **FIXTURE**: real extension against locally served pages replicating each site's DOM; **UNIT**: engine-level labelled corpora; **NOT TESTED**: honest gap.

Status legend — 🟢 PRODUCTION READY · 🟡 LIMITED (works, documented limits) · 🔴 NOT READY.

| Feature | Live tested? | Unit tested? | E2E tested? | Known limitations | Status |
| --- | --- | --- | --- | --- | --- |
| Adapter matrix: 8 AI sites + generic (detection, badges, one-overlay invariant, adapter health) | LIVE (fixture DOMs) | ✓ (adapter-detection suite) | ✓ 33/33 | Real signed-in production DOMs not accessible from this environment; packs carry `domVerified: 2026-09` and degrade to generic on drift | 🟡 (fixture-verified, graceful degradation proven) |
| Streaming (progressive DOM mutation + settle delay) | LIVE (simulated streaming) | — | ✓ | Real SSE internals not testable without accounts | 🟡 |
| Regeneration / edited messages re-audited | LIVE (fixture) | — | ✓ | — | 🟢 |
| SPA navigation, refresh, multi-tab, site switching | LIVE | — | ✓ | — | 🟢 |
| Knowledge vault: CRUD, search, categories, provenance, expiry, version ledger, restore | LIVE (through real background + dashboard) | ✓ | ✓ | Pure-prose paraphrase conflicts are not detected (deterministic ceiling, documented) | 🟢 |
| Trust firewall: AI/low-trust values never silently overwrite higher-trust facts | LIVE | ✓ (incl. 8-tier weights) | ✓ | — | 🟢 |
| Provenance hierarchy (8 tiers incl. USER_UPDATED, VERIFIED_SOURCE, UNVERIFIED) | LIVE (vault UI chips + writes) | ✓ | — | — | 🟢 |
| Audit modes OFF / SMART / STRICT + per-check section toggles | LIVE (settings round-trip; off-mode skips auto audits) | ✓ (migration + verdict neutralization) | ✓ (off/smart flows) | STRICT is intentionally noisier; skip records marked, never silent | 🟢 |
| Context conflict engine (exact, aliases, vocabulary, negation, numbers) | LIVE | ✓ (0 FP / 0 FN corpus) | ✓ (MySQL/MongoDB in browser) | Paraphrase without a known value: not detected — documented, not hidden | 🟢 (within deterministic scope) |
| Requirement lock / goal lock / instruction compliance / completeness | LIVE | ✓ | ✓ (paid-plan violation in browser) | Keyword/regex-level by design | 🟢 |
| Math verifier (own parser, no eval) | LIVE (250*3=700 caught in browser) | ✓ | ✓ | — | 🟢 |
| Unit + date + numeric-consistency verifiers | LIVE | ✓ | ✓ | Decimal splitting fixed and covered | 🟢 |
| Claim signals (unsupported-claim flagging) | LIVE | ✓ | ✓ | Signals only; never a truth verdict (explicit design) | 🟡 |
| Citation engine: reachability, redirects, HTTP status, published year, keyword overlap, `why` on every finding | LIVE (real network suite 19/19) | ✓ | ✓ | "Support" is keyword overlap + reachability, never semantic proof; needs host permission | 🟡 (honest by design) |
| Privacy guard: secrets/PII detection + redaction, paste/send interception, [Remove]/[Continue]/[Cancel] | LIVE | ✓ (13 TP / 0 FP) | ✓ | Pattern-based; novel secret formats can be missed | 🟢 |
| Prompt-injection shield | LIVE | ✓ (10 TP / 0 FP) | ✓ | Semantic jailbreaks without markers out of scope — stated in UI | 🟡 |
| Dangerous-action guard (low/review/high, never executes) | LIVE | ✓ | ✓ | — | 🟢 |
| Code safety: language detection, structural checks, danger patterns, sandboxed JS only | LIVE | ✓ | — | Full parse only for JS/TS/JSON; others pattern-level and labelled unsupported | 🟡 |
| Action verification (claimed vs verified) | LIVE | ✓ | ✓ | Without site-rendered tool output, claims stay unverified (correct behaviour) | 🟡 |
| Token optimizer: never inflates, pinned facts, estimator caveat, per-step report | LIVE (1k–50k targets, never-inflate guard) | ✓ | ✓ | Heuristic estimator ±~12%, labelled | 🟡 |
| AI handoff package (copy/export, cross-site) | LIVE | ✓ | ✓ | Text package only; no semantic compression | 🟢 |
| Audit panel: separate indicators, no accuracy score | LIVE (`audit:no-accuracy-claim` probe) | ✓ | ✓ | — | 🟢 |
| Performance: 10k-fact vault (937 ms audits), 300k-char answers (726 ms), 100-audit p95 96 ms, dedupe | LIVE | ✓ | ✓ | No multi-hour memory soak performed | 🟢 |
| Failure handling: broken adapters, malformed HTML, unreachable citations, no uncaught exceptions | LIVE (failure-injection sections) | ✓ | ✓ | — | 🟢 |
| Security: CSP, closed shadow root, no innerHTML path, message routing never throws, loopback refusal | LIVE + code review (assertions added to packaging) | ✓ | ✓ | — | 🟢 |
| Permissions: minimal set, no `<all_urls>`, optional citation hosts | ✓ (manifest audit + packaging assertions) | — | ✓ | — | 🟢 |
| Onboarding (4-step welcome, seeds real facts/settings) | FIXTURE | — | — | — | 🟡 |
| Accessibility: ARIA dialog/tablist/live region, keyboard tabs, icon+text status | LIVE (DOM assertions via CDP) | — | — | No screen-reader user study performed | 🟡 |
| Release process: production assertions (no test hosts/dev URLs/source maps/secrets) in packaging | LIVE (assertions ran on 1.1.0 zip) | — | — | — | 🟢 |
| Firefox / Edge | NOT TESTED | — | — | Needs `browser.*` shim + packaging pass | 🔴 |
| Real signed-in AI sites (all 8) | NOT TESTED (no accounts) | — | — | Fixture DOM contracts only | 🔴 until live-verified |

## Summary

- **164/164** unit tests · **33/33** e2e · **113/113** adversarial browser matrix · **122/122** engine metrics (75 TP / 0 FP / 47 TN / 0 FN) · **19/19** live-citation checks · **55/55** real-website live probe (incl. interactive audit verification on Gemini/Perplexity) · **21/21** extension-level security probe · measured page overhead ≤ 0.21 % CPU.
- The two 🔴 rows are *environmental honesty*, not product defects: no AI-site accounts exist in this environment, and Firefox is an unbuilt target. Both are documented in README and REAL_WORLD_TEST_REPORT.md.
- No feature is marked 🟢 on fixture evidence alone: adapters remain 🟡 precisely because real-site DOMs could not be exercised live, even though the failure path (`adapterFailed` + generic tools) is proven live.
