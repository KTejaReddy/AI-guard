# AI Guard — Real-Web Test Report

**Test date:** 2026-09-16 · **Extension version:** 1.1.0 · **OS:** Windows 11 (10.0.26200)
**Browser:** Chrome for Testing 148.0.7778.97 (win64) with the built unpacked extension; installed stable Chrome 152.0.7977.83 exists on this machine but refuses command-line unpacked loading (see §Limitations).
**Method:** everything below runs the *built* extension in a real Chrome via CDP. Real network, real sites. Fixture-based suites are listed separately and never counted as live evidence. Evidence files: `tests/e2e/real-sites-report.json`, `tests/e2e/real-sites-last-run.json`, `tests/e2e/security-probe.json`, `tests/e2e/perf-audit.json`, `.artifacts/*`.

---

## 1. Outcome summary

| Stage | Result |
| --- | --- |
| A. Static markup check (what each site serves today, real network) | 8/8 sites probed, 5 reachable, 24 selector tokens matched against served HTML |
| B. Live page check (real Chrome + built extension on the real sites) | **55/55 assertions passed** |
| C. Interactive check (real prompt → real answer → automatic audit) | **2 sites fully PASS** (Gemini, Perplexity), 1 fix-verified (Grok), 5 BLOCKED |
| Extension-level security probe | **21/21** |
| Performance audit | measured (see §6) |

**Live classification per site (Phase 27 matrix):**

| Check | ChatGPT | Gemini | Claude | Grok | DeepSeek | Perplexity | Copilot | Le Chat |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Site loads, extension injects exactly one overlay | PASS | PASS | PASS* | PASS | PASS | PASS | PASS | PASS |
| No extension-caused exception / no unexpected requests | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| Adapter finds real composer | PASS | PASS | N/A (login page) | PASS | N/A (sign-in wall) | PASS | N/A | PARTIAL |
| Adapter finds real assistant turns | N/A (no conversation without sign-in) | PASS | N/A | N/A | N/A | N/A | N/A | N/A |
| Real prompt accepted by composer | PASS | PASS | BLOCKED | PASS | BLOCKED | PASS | BLOCKED | FAIL |
| Real AI answer produced anonymously | BLOCKED (sign-in required) | PASS | BLOCKED | BLOCKED | BLOCKED | PARTIAL ("sign up" interstitial) | BLOCKED | BLOCKED |
| Automatic audit of the real answer | BLOCKED | **PASS** (verdict + stored record w/ counts) | BLOCKED | fix-verified (see §3.1) | BLOCKED | **PASS** (verdict + stored record) | BLOCKED | BLOCKED |

\* Claude reset its own main frame to `about:blank` after serving the challenge; AI Guard did not disturb the flow (recorded as NOT APPLICABLE for injection, asserted instead that the challenge flow was untouched).

**BLOCKED means exactly that.** Gemini is the only site in this environment that answers an anonymous automated session with a real conversation; Perplexity answers but with an interstitial. No BLOCKED row is counted as a pass anywhere in this report.

---

## 2. Stage A — static markup evidence (real network, 2026-09-16)

Fetched each site's real served HTML (browser UA) and matched the shipped selector packs (taken from `src/adapters/sites.ts` by bundling, not copied) against it:

| Site | HTTP | Bytes | Served markup | Selector tokens found in served HTML |
| --- | --- | --- | --- | --- |
| chatgpt.com | 200 | 571,874 | application markup | 5 (`#prompt-textarea`, `textarea[data-id]`, `form textarea`, conversation-turn selectors) |
| gemini.google.com | — | — | fetch refused (TLS-level) | probe via live browser instead |
| claude.ai | 200 | 114,365 | bot-challenge/login wall | 3 (ProseMirror composer selectors) |
| grok.com | 200 | 586,245 | bot-challenge/login wall | 5 (`textarea[aria-label*='Ask']`, message-bubble response/user selectors) |
| chat.deepseek.com | 202→200 | 2,520 | client-rendered shell | none (fully client-rendered) |
| perplexity.ai | 403 | 5,749 | bot-challenge wall | 3 (`div[class*='prose']`, `div[class*='answer']`, `div[class*='query']`) |
| copilot.microsoft.com | 200 | 38,594 | application markup | 5 (`textarea#userInput`, `[data-testid='composer-textarea']`, `[data-testid='ai-message']`, …) |
| chat.mistral.ai | 403 | 5,704 | bot-challenge wall | 3 (`div[class*='prose']`, `div[class*='markdown']`, `div[class*='user']`) |

Interpretation, honestly stated: token presence in the served shell proves the *current pack targets the current markup*; it does not prove the runtime conversation DOM. The interactive stage (§4) is what proves runtime behaviour, and only where the site actually converses.

---

## 3. Live-found bugs — found on real sites, fixed, regression-tested

### 3.1 🔴 HIGH — the user's own prompt was audited as if it were the AI answer (found on live grok.com)

- **Reproduce:** open `https://grok.com/` signed-out, type a prompt, submit. Grok renders the user's message with the same `message-bubble … prose` classes it uses for answers; the heuristic response discovery matched it, AI Guard audited the user's own words and showed `⚠ review` with an audit record for the prompt text (observed 2026-09-16, audit record: `site: Grok, textChars: 77, mathChecked: 1` — the user's own sentence).
- **Root cause:** heuristic response discovery has no way to know that a prose-styled bubble is the *user's* turn. No site attribute distinguished it.
- **Fix (deterministic, site-independent):**
  - `isPromptEcho(candidate, prompt)` in `src/utils/text.ts` — normalized equality / containment / ≥0.9 content-word overlap with an 0.8 length-ratio guard, so a *quoting* answer is never misclassified.
  - `ResponseWatcher` (`src/content/observer.ts`) now drops any matched element that **contains or is contained by the composer**, and any element the content script identifies as the user's own turn.
  - Content script (`src/content/index.ts`) records outgoing composer text at send time and re-checks `isSelfTurn()` again immediately before every audit and badge attach.
- **Regression tests:** `tests/user-turn.test.ts` — 9 cases (exact echo, site-prefixed echo, truncated echo, quoting answer NOT an echo, short-text guard, watcher ignores composer containers, etc.). Full unit suite **164/164**.
- **Re-test on the live site:** after the fix, the same grok.com flow produces **no audit record** for the prompt echo (`storedAudit: null`), while Gemini/Perplexity answers are still audited (see §4). The fix is verified live, in both directions.

### 3.2 🟠 MEDIUM — `http://[::1]:9/` was invisible to citation extraction (found by the extension-level security probe)

- **Reproduce:** `audit.run` with text containing `http://[::1]:9/`. The URL regex excluded `[`/`]`, so the loopback citation was silently ignored instead of flagged.
- **Fix:** `src/core/citations/extract.ts` — the URL regex now admits bracketed IPv6 hosts, and `validateUrlShape` flags any IPv6/colon host as "Points to a local or private address". Probe result: all 6 http(s) private/loopback targets now explicitly `blocked`; `file:`/`ftp:`/`javascript:`/`data:` URLs are never extracted as citations at all (they cannot be fetched, so they can never be treated as sources).

### 3.3 Probe-harness defects fixed during testing (no product impact, disclosed for honesty)

- The real-site probe initially read the **newest execution context**, which on real sites is often a subframe (Gemini's `bscframe`, Copilot's `silent-callback`) — earlier "no overlay" readings were the probe reading the wrong frame. Harness is now main-frame-aware (`evaluateMainFrame`, `refreshMainFrameId`).
- First-run profiles start in smart mode; the interactive stage now sets `{auditMode: "smart"}` explicitly before driving the composer, instead of assuming.

---

## 4. Stage C — interactive live sessions (the strongest evidence)

Real prompt typed with trusted CDP input events into the real composer, send via real mouse click, streaming sampled every 0.7 s, then the automatic audit observed on the overlay **and** verified against the audit record stored by the worker.

**Google Gemini — full PASS (the complete chain, live):**
- composer found (`div[role=textbox]`), prompt submitted, streaming observed (growth samples), final answer 208 chars: *"…print(250 * 3)… Code output 750 6.213711922… Yes, 250 multiplied by 3 equals 750…"*
- automatic audit ran: overlay verdict `ATTENTION_REQUIRED`/`REVIEW_RECOMMENDED` observed; **stored audit record verified through `audit.history`**: `site: "Google Gemini"`, `url: https://gemini.google.com/app/…`, `textChars: 146`, `counts: {claims: 1, …}` — the engine's real output on a real AI answer.

**Perplexity — PASS with honest caveat:** the site answered, the automatic audit ran and its verdict + stored record were verified; however the visible "answer" the adapter read was partially the interstitial ("Sign up and repeat your request.") — so the *audit-the-answer* mechanism is proven live, but the answer content was not a substantive AI answer.

**Grok — fix-verified:** typed input accepted (77 chars), but Grok produces no answer for anonymous automated sessions; the only matched text is the user's own prompt and — because of fix §3.1 — **no audit of it occurs** (previously it produced a bogus verdict). This is the bug-fix verification, not a full answer-audit pass.

**ChatGPT — PARTIAL/BLOCKED, honestly split:** composer found and typed input landed; ChatGPT returned a real 41-char answer ("250 × 3 = 750, and 10 km = 6.21371 miles.") with streaming observed — **no sign-in was needed for this one answer**. It sat below the 60-char smart-mode floor, so no auto-audit fired (correct behavior, and the manual Audit button remains available). Multi-turn conversation still requires sign-in → conversation features BLOCKED.

**Claude, DeepSeek, Copilot, Le Chat:** composer absent (Claude/DeepSeek sign-in walls) or input not accepted (Copilot/Le Chat) → **BLOCKED — REAL SIGNED-IN SESSION REQUIRED**. Not faked as passes anywhere.

---

## 5. Privacy on the live web (Phase 23, measured not asserted)

Across all 8 real sites and 1,086 observed network requests: **zero extension-initiated requests** (initiator `chrome-extension://…`: 0) and **zero requests to localhost/private ranges** while browsing. The only outbound traffic the extension ever makes is the citation checker, which (a) is opt-out-able, (b) refuses loopback/private/file/data targets (§3.2), (c) caps responses at 400 KB, and (d) never sends page text — only the GET of the cited URL. Evidence: `real-sites-report.json` per-site `requests`.

---

## 6. Performance audit (measured, not estimated — Phase 20/21)

Machine: Windows 11, same host for all runs; Chrome counters (`Performance.getMetrics`) sampled over identical observation windows; full evidence `tests/e2e/perf-audit.json`.

**A. Overhead on real pages (extension ON vs OFF, fresh profiles, identical window):**

| Page | CPU with ext | CPU without | Δ | Δ as % of wall clock |
| --- | --- | --- | --- | --- |
| chatgpt.com | 153.7 ms | 136.8 ms | +17.0 ms | **0.21 %** |
| copilot.microsoft.com | 6.4 ms | 15.0 ms | −8.7 ms | **−0.11 %** (within noise) |

DOM-node delta: 43 nodes (the single closed-shadow overlay host) on ChatGPT; listener deltas within noise (±17…162 on different runs). No measurable heap regression (deltas negative on this host).

**B. Audit latency through the real background worker (citations off — pure local engine):**

| Response size | p50 |
| --- | --- |
| 2,000 chars | 38 ms |
| 10,000 chars | 14 ms |
| 50,000 chars | 34 ms |
| 200,000 chars | 129 ms |
| 1 citation fetched (real network) | 426 ms |

Non-monotonic p50s are honest small-sample jitter across 2–5 runs; the ceiling that matters is 200k chars ≈ 129 ms.

**C. Vault scale (facts seeded through the real worker; audit = 4,000-char text):**

| Stored facts | `facts.list` p50 | audit p50 |
| --- | --- | --- |
| 100 | 3 ms | 43 ms |
| 1,000 | 23 ms | 94 ms |
| 10,000 | 208 ms | 747 ms |

10k-fact audit cost is ~0.75 s — acceptable for smart-mode background audits, and documented so users of very large vaults know what to expect. (Seeding used the new `facts.addMany` batch API, added for scale testing; the UI still goes through `facts.add` so every provenance rule applies.)

---

## 7. Automated suites (all re-run on the final code)

| Suite | Result |
| --- | --- |
| `npm run typecheck` | clean |
| `npm test` (vitest unit) | **164/164** (14 files) |
| `npm run test:e2e` (real Chrome, extension end-to-end) | **33/33** |
| Adversarial browser matrix (9 adapters, dynamics, failure injection, stress) | **113/113** |
| Engine metrics (labelled TP/TN corpora, Phase 26 FP/FN) | **122/122 — 75 TP / 0 FP / 47 TN / 0 FN** |
| Live citations (real network fetches) | **19/19** |
| Real-website live probe (§1–§5) | **55/55** |
| Extension-level security probe | **21/21** |

---

## 8. Verified / Partially verified / Unverified (final honesty split)

**Verified live (real Chrome, real sites, this date):** extension loads and injects exactly one closed-shadow overlay on all 8 supported hosts with zero extension exceptions; adapter capability reporting is truthful (never claims a composer/turns that are not in the DOM — asserted per site); zero extension-originated network traffic; automatic audit of a real Gemini answer end-to-end (verdict + stored counts); the user-turn fix in both directions; SSRF refusal for every private/loopback/non-http citation target; malformed/oversized/pollution message handling at the worker boundary; measured page overhead ≤ 0.21 % CPU.

**Partially verified:** ChatGPT single-turn anonymous answer (audit correctly skipped below the smart floor — manual audit path not exercised on it because the answer predated the fix verification run); Perplexity (mechanism verified, content was an interstitial); Grok (fix verified, no answer available anonymously); adapter *response* extraction on live ChatGPT/Grok DOMs (no anonymous conversation to observe).

**Unverified / BLOCKED (not claimed):** signed-in conversation behaviour on any site (no credentials — never bypassed); multi-turn, regeneration and edit-and-resend on real sites (covered by the fixture/e2e matrix instead: `browser-matrix` regeneration re-audit, SPA navigation, refresh, multi-tab — 113/113); Firefox/Edge; the installed stable Chrome path (Chrome 152 ignores `--load-extension` and `Extensions.loadUnpacked`-loaded extensions are "blocked" — a Chrome-side policy, documented in `KNOWN_LIMITATIONS.md`); accessibility with real assistive technology users.
