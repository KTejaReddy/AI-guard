# AI Guard — Feature Matrix

**Version 1.1.0.** "Works locally" = deterministic on-device logic, no network. "Requires network" = the only outbound requests in the product are opt-in citation fetches. "Tested live" = verified in real Chrome (LIVE) / fixture DOM (FIXTURE) / labelled corpora (UNIT). Evidence: `REAL_WEB_TEST_REPORT.md`, `SECURITY_AUDIT.md`, `PERFORMANCE_AUDIT.md`.

| Feature | Works locally | Requires network | Tested live | Status |
| --- | --- | --- | --- | --- |
| Floating audit button + panel (closed shadow root) | ✓ | no | LIVE (all 8 real sites) | 🟢 |
| One-click 🔍 Audit answer | ✓ | no | LIVE | 🟢 |
| Audit modes: OFF / SMART / STRICT | ✓ | no | LIVE | 🟢 |
| Per-check section toggles (skip records shown, never silent) | ✓ | no | UNIT + LIVE settings round-trip | 🟢 |
| Separate audit indicators (never a fake accuracy %) | ✓ | no | LIVE (`no-accuracy-claim` probe) | 🟢 |
| Knowledge vault: create/edit/delete/search/filter/categories | ✓ | no | LIVE (10k-fact scale measured) | 🟢 |
| Provenance: 8 trust tiers + firewall (AI never silently overwrites user facts) | ✓ | no | LIVE | 🟢 |
| Version history + restore + expiry flags | ✓ | no | LIVE | 🟢 |
| Context conflict detection (exact/alias/vocabulary/negation/numeric) | ✓ | no | LIVE | 🟢 |
| User-turn guard (never audits the user's own message) | ✓ | no | LIVE (bug found on grok.com, fixed, re-verified both directions) | 🟢 |
| Paraphrase conflict detection (pure prose, no known value) | ✗ deterministic ceiling | no | UNIT (honest miss documented) | 🔴 documented limitation |
| Requirement lock / goal lock | ✓ | no | LIVE | 🟢 |
| Instruction compliance + completeness checklist | ✓ | no | LIVE | 🟢 |
| Math verification (own parser) | ✓ | no | LIVE | 🟢 |
| Unit verification (SI + data units) | ✓ | no | LIVE | 🟢 |
| Date & timeline verification | ✓ | no | LIVE | 🟢 |
| Numerical consistency grouping | ✓ | no | LIVE | 🟢 |
| Claim signals (numbers/dates/URLs/citations) | ✓ | no | LIVE | 🟡 signals only |
| Citations: URL validation + reachability + HTTP status + published year | keyword overlap only | opt-in GETs to cited URLs, permission-gated, SSRF-refusing | LIVE (real network 19/19; hostile-target probe 21/21) | 🟡 existence solid, support = keyword-level |
| Privacy guard: secrets/PII detection + redaction | ✓ | no | LIVE (0 FP corpus) | 🟢 |
| Paste/send interception with [Remove]/[Continue]/[Cancel] | ✓ | no | LIVE | 🟢 |
| Prompt-injection shield (pattern-based) | ✓ | no | LIVE | 🟡 pattern scope stated in UI |
| Dangerous-action guard (classify only, never executes) | ✓ | no | LIVE | 🟢 |
| Code detection + structural/danger checks (JS/TS/JSON full parse) | ✓ | no | LIVE | 🟡 per-language honesty labels |
| Sandboxed code execution (manifest sandbox, `connect-src 'none'`, hard timeout) | ✓ | no | FIXTURE | 🟡 |
| Action verification (AI claim vs verified action) | ✓ | no | LIVE | 🟡 |
| Token optimizer (never inflates, pinned facts, caveat shown) | ✓ | no | LIVE 1k–50k | 🟢 |
| AI handoff package ([Copy Context], cross-site) | ✓ | no | LIVE | 🟢 |
| Cross-AI comparison across tabs | ✓ | no | LIVE | 🟢 |
| Audit history + local statistics | ✓ | no | LIVE | 🟢 |
| Vault encryption (PBKDF2 210k + AES-GCM-256, passphrase never stored) | ✓ | no | UNIT + LIVE UI | 🟢 |
| Export / import / wipe all data | ✓ | no | LIVE | 🟢 |
| Dark/light/system theme, reduced motion, compact mode | ✓ | no | LIVE | 🟢 |
| Keyboard tab navigation + ARIA roles + live-region toasts | ✓ | no | LIVE (DOM assertions) | 🟡 no screen-reader study |
| Onboarding (4 steps, seeds facts/settings) | ✓ | no | FIXTURE | 🟡 |
| Desktop notifications (context menu audits) | ✓ | no | FIXTURE | 🟡 |
| Automatic audit of a real AI answer on a real site | ✓ | no | LIVE (Gemini: real answer → verdict + stored counts; ChatGPT anonymous answer below smart floor correctly skipped) | 🟢 mechanism verified live |
| Firefox build | — | — | NOT TESTED | 🔴 |
| Signed-in real-site conversation flow (regenerate/edit-and-resend on live sites) | — | — | BLOCKED — REAL SIGNED-IN SESSION REQUIRED (fixture/e2e matrix covers the logic: 113/113) | 🔴 until live-verified |

**Totals:** 34 features work fully locally; 1 optional feature (citation fetching) makes permission-gated network requests; 0 features call any AI service.
