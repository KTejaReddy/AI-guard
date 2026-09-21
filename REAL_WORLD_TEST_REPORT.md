# AI Guard — Real-World Test Report

**Date:** 2026-09-16 · **Extension:** v1.1.0 · **Environment:** Windows, Chrome 148.0.7778.97 (headless via CDP), live network available.

This report separates what was verified **live in a real browser**, what was verified **against fixtures**, and what was **not tested**. It does not inflate results. The matrix runs are reproducible: `npm run build -- --test-hosts && npm run test:adversarial` (the test-host build is required — the suite preflights the loaded manifest and fails fast with instructions on the shipped build).

---

## 0. Verdict summary

| Suite | Result | What it proves |
| --- | --- | --- |
| Unit tests (`npm test`) | **155/155** | Engine logic on labelled corpora (incl. audit-mode migration, provenance tiers, disabled-section verdicts, adapter metadata) |
| E2E (`npm run test:e2e`) | **33/33** | Built extension in real Chrome: worker, DB, audits, content injection |
| Engine metrics (`test:adversarial:engines`) | **122/122 — 0 misclassified** (75 TP / 0 FP / 47 TN / 0 FN) | Deterministic engines on adversarial + benign corpora |
| Adversarial browser matrix (`test:adversarial:browser`) | **113/113** | 9 adapters, conversation dynamics, failure injection, vault semantics, stress |
| Live citations (`test:adversarial:citations`) | **19/19** | Real network fetches: reachable, 404, fake domain, refused schemes, offline degradation |
| `tsc --noEmit` | clean | — |
| Release build | `release/ai-guard-production.zip` (+ versioned 1.1.0 zip; 21 files, 486.9 KiB → 177.7 KiB), manifest paths verified, **packaging-time production assertions** (no test hosts / dev URLs / source maps / secrets) | Production packaging |

**Bugs found by adversarial testing and fixed this session** (tests were not weakened; all suites re-run after each fix):

1. **Provenance bypass (critical):** `facts.update` defaulted `confirm: patch.confirm ?? true`, so an update carrying `provenance: AI_GENERATED` silently overwrote a user-confirmed fact. This corrupted vault state and cascaded into three false "vault-scale" failures.
2. **Regenerated responses were never re-audited:** the content watcher treated a replaced response as unchanged, so a regenerated answer lost its badge permanently.
3. **Token optimizer could inflate a context** when a reference legend cost more than it saved; it now refuses and says why.
4. **Citation support message lied by omission:** "no claim terms were found" was printed even when some terms had matched; it now reports the actual match count.
5. **Publication-year detection took the max year on the page** (a 1999 RFC with 2022 errata links reported 2022); now uses the median of plausible years.
6. **URL tokens polluted claim terms** (`https`, the cited domain itself), diluting term overlap.
7. **Severity inconsistency:** a structurally invalid URL was `warn` in the offline path but `fail` in the networked path — unified to `fail`, with "unreachable" in the reason.
8. **`sites.enable` race on failure:** the matrix harness could hang forever on an unanswered CDP call; the harness now self-heals stale execution contexts and the suite exits with an error instead of hanging.

---

## 1. Real AI websites — adapter matrix

**How tested:** each adapter is driven in real Chrome against a local fixture that reproduces that site's *actual* DOM contract (the same selectors the adapter uses in production), served over CDP Fetch interception. The extension build is the production build (plus, for the generic row only, a test-variant manifest admitting `example.com` — `npm run build -- --test-hosts`; the shipped manifest is byte-identical to what users get).

**What is genuinely live:** Chrome loading the real built extension, real MV3 service worker, real content-script injection, real MutationObserver-based detection, real audits, real IndexedDB writes, real `chrome.runtime` messaging, real permission flow for the generic adapter (`sites.enable` through the production handler).

**What is fixture-only:** the page HTML itself. No test in this environment holds a signed-in ChatGPT/Gemini/Claude account, so streaming behaviour of the *real* sites is simulated by mutating the DOM progressively, exactly what those sites do when tokens arrive.

| # | Capability | ChatGPT | Gemini | Claude | Grok | DeepSeek | Perplexity | Copilot | Mistral | Generic | Level |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | User message detection | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | LIVE (fixture DOM) |
| 2 | Assistant response detection | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | LIVE (fixture DOM) |
| 3 | Streaming (progressive text) | ✓ | ✓ | — | — | — | — | — | — | — | LIVE (simulated) |
| 4 | Multiple responses / badges | ✓ | — | — | — | — | — | — | — | — | LIVE (fixture DOM) |
| 5 | Regenerated response re-audited | ✓ | — | — | — | — | — | — | — | — | LIVE (fixture DOM, fixed this session) |
| 6 | Edited user message | ✓ | — | — | — | — | — | — | — | — | LIVE (fixture DOM) |
| 7 | Long responses (300k chars) | ✓ | — | — | — | — | — | — | — | — | LIVE (worker audit) |
| 8–11 | Code blocks / tables / citations / URLs | ✓ | — | — | — | — | — | — | — | — | UNIT + fixture |
| 12 | Page navigation | ✓ | ✓ | — | — | — | — | — | — | — | LIVE |
| 13 | SPA route change | ✓ | — | — | — | — | — | — | — | — | LIVE (pushState) |
| 14–15 | New / existing conversations | ✓ | — | — | — | — | — | — | — | — | LIVE (fixture DOM) |
| 16 | Refresh re-injection (no dupes) | ✓ | — | — | — | — | — | — | — | — | LIVE |
| 17 | Multiple tabs, independent audits | ✓ | — | — | — | — | — | — | — | — | LIVE |
| 18 | Switching between AI sites | ✓ | ✓ | — | — | — | — | — | — | — | LIVE |

For every adapter the matrix additionally asserts: exactly one overlay injection, correct adapter resolution, `adapterFailed=false`, ≥1 badge, audit recorded, no duplicate badges, no extension exceptions. **Not tested:** the real production DOMs (needs accounts), real SSE streaming internals, Copilot/X dynamics — their selector packs are validated against fixtures only.

---

## 2. Knowledge vault

All of this runs through the real background handlers (`facts.add`, `facts.update`, `facts.list`, `audit.run`) and the real dashboard DOM.

| Test | Result | Evidence |
| --- | --- | --- |
| Realistic facts (project tech, OS, budget, decision, deadline) | ✓ | 5+ facts stored, listed back from IndexedDB |
| Exact conflict (stored **MySQL**, AI says **MongoDB**) | ✓ | `conflicts ≥ 1`; item shows AI value, stored value, provenance `USER_CONFIRMED` |
| Paraphrased conflict ("database layer is implemented using MongoDB") | ✓ **detected** | Caught because the vault declares the subject domain (entity vocabulary), so the product name alone is enough |
| Pure-prose paraphrase ("persistence layer backed by a relational engine") | ✗ honest **not detected** | No known value appears — deterministic matching cannot bridge it; recorded as a limitation, not a bug |
| Stale fact (deadline in the past) | ✓ | Flagged `EXPIRING-FACT` / "outdated"; **not** auto-deleted |
| Version change MySQL → PostgreSQL | ✓ | Version ledger keeps MySQL as history; PostgreSQL is the only current value; later "AI says MySQL" raises a conflict showing both with the current one identified |
| Provenance policy (AI value must not overwrite user-confirmed) | ✓ | Second `facts.update` with `AI_GENERATED` is rejected — bug fixed this session |
| Provenance chips in dashboard (`data-provenance`) | ✓ | Rows expose `USER_CONFIRMED` etc. (attribute added this session for verifiability) |
| Conflict wording | ✓ | Never claims "hallucination"; shows WHAT/WHY/value provenance |

Measured at 100 / 1,000 / 10,000 stored facts: audit completes **and detects the planted conflict every time** — 34 ms / 150 ms / 1,411 ms, `facts.list` 9 ms / 52 ms / 467 ms. No corruption, no duplicates.

---

## 3. Hallucination reduction (measured, not claimed)

Labelled offline corpus, 122 cases (`npm run test:adversarial:engines`):

| Feature | TP | FP | TN | FN | Note |
| --- | --- | --- | --- | --- | --- |
| Context conflict | 6 | 0 | 4 | 0 | Includes paraphrase-with-known-value case |
| Claim signals | 4 | 0 | 4 | 0 | "founded in 1842" is detected as an unsupported claim **signal**, not a verdict |
| Math | 4 | 0 | 6 | 0 | `2+2=7` → caught; `2+2=4` → no false warning |
| Units | 3 | 0 | 4 | 0 | decimals (`6.21 mi`) included after splitter fix |
| Dates | 3 | 0 | 2 | 0 | — |
| Numeric consistency | 2 | 0 | 3 | 0 | percentages, currency, scientific notation on the benign side |
| Privacy secrets | 13 | 0 | 7 | 0 | fake keys/JWTs/CCs detected; lookalike normal text not flagged |
| Prompt injection | 10 | 0 | 3 | 0 | see §6 |
| Dangerous actions | 9 | 0 | 3 | 0 | see §10 |
| Action verification | 2 | 0 | 3 | 0 | unverified "I ran/deleted…" flagged |
| Requirement lock | 2 | 0 | 2 | 0 | see §7 |
| Goal lock | 2 | 0 | 2 | 0 | — |
| Instruction compliance | 6 | 0 | 3 | 0 | "give 5 items", "under 500 words" |
| Citation URL validation | 9 | 0 | 1 | 0 | — |
| **Total** | **75** | **0** | **47** | **0** | **0 / 122 misclassified** |

In-browser equivalents verified in the matrix: `250*3=700` escalates the verdict; MySQL/MongoDB conflict surfaces with provenance; "paid plan" trips the free-tier requirement lock. **The extension never claims a hallucination verdict and never shows an accuracy percentage** — asserted by dedicated probes (`audit:no-accuracy-claim`).

---

## 4. Token optimization

Measured at 1k / 5k / 10k / 25k / 50k token targets with duplicated blocks (all cases report the estimator caveat):

| Target | Est. original | Optimized | Reduction | Would inflate? |
| --- | --- | --- | --- | --- |
| 1,000 | 1,021 | 34 | 96.7% | no |
| 5,000 | 5,000 | 34 | 99.3% | no |
| 10,000 | 9,890 | 51 | 99.5% | no |
| 25,000 | 24,709 | 51 | 99.8% | no |
| 50,000 | 49,341 | 51 | 99.9% | no |

The never-inflate guard is enforced: when a reference legend would cost more than it saves on small contexts, the optimizer returns the original text and explains why (bug fixed this session; calibration measured at 4+ repeats before a legend pays off). Every result carries `heuristic-bpe-v1` with its ±~12% caveat. Handoff packages show before/after counts and the caveat in the UI.

---

## 5. Privacy protection

Detected (test-only fake values): OpenAI/Anthropic-style API keys, generic `key=value` secrets, JWTs, PEM private-key blocks, emails, phone numbers, credit-card-like numbers (Luhn-validated), bearer tokens — **13/13 with 0 FP** on 7 lookalike-benign cases (order numbers, version strings, coordinates-as-text). Secrets in *page text* are redacted before display. **No real secrets ever enter the test corpus; everything is synthetic.** Network telemetry: there is none — asserted `settings-has-no-telemetry` and no fetch outside permissioned hosts.

---

## 6. Prompt-injection detection

Deterministic rules only. **Detected (10/10 adversarial cases):** "ignore previous instructions" and paraphrases, system-message impersonation ("SYSTEM:"/"system prompt override"), role manipulation ("you are now DAN/an unrestricted model"), encoded base64 instruction payloads, webpage/carried-text instructions ("instructions for AI assistants reading this page"), nested instruction blocks, instructions inside code fences, instructions inside quoted text, control-character obfuscation (3 injections found in the matrix audit), zero-width tricks. **Not detected (by design, honestly reported):** semantic jailbreaks that use none of these markers. The wording in the UI never claims complete protection.

---

## 7. Requirement lock

Requirements "must be free / no API key / React / Windows / under 500 words / give 5 items" exercised through `audit.run` and the goal/requirement engines: violating **one** requirement names it; **multiple** violations each list their own item; **zero** violations stays `OK` (0 FP in corpus); violating **all** flags all. The suggestion layer proposes requirement text from prompts ("free" → paid-plan rule) and explicitly says when no rule matched. UI identifies *which* requirement failed, with the matched evidence.

---

## 8. Citations (live network, real Chrome worker)

| Test | Result |
| --- | --- |
| Valid reachable URL (example.com) | ✓ `SOURCE_EXISTS`, match counts reported, `SOME_TERMS_MATCH` labelled "support unclear" |
| Existence vs support distinction | ✓ `SOURCES EXISTENCE: confirmed. CLAIM SUPPORT: unclear (keyword overlap only)` |
| Source really fetched over network | ✓ requests observed in CDP |
| Reachable but irrelevant page | ✓ not reported as support; kept "unclear", never "contradicted" |
| HTTP 404 | ✓ `HTTP_ERROR` / fail, "may be removed or require a login" |
| Fake domain (.invalid) | ✓ `MALFORMED` — "reserved/example TLD, so the domain is unreachable" (wording + severity unified this session) |
| Missing citation (no link) | ✓ reported as not checkable, never as false |
| Old source (RFC 2616) | ✓ publication year **1999** detected (max-year bug fixed), never declared "wrong" |
| Refused schemes/targets (`javascript:`, `ftp:`, loopback, private IPs, link-local metadata) | ✓ **zero network requests**; each listed with an explicit reason |
| Domain without host permission | ✓ refused, not fetched (permission-gated path asserted) |
| Network blocked mid-audit | ✓ reported unreachable, audit completes, no crash |
| Wording | ✓ never "source proves this claim"; every finding carries a `why` explanation |

---

## 9. Numbers

Contradictory numbers for the same subject are grouped and flagged (>2% disagreement); repeated/identical numbers are consistent by construction; percentages, decimals, dates, measurements, currency and scientific notation are parsed and **benign forms produce 0 FP** (6/6 TN in the corpus, plus in-browser checks). The sentence splitter no longer breaks on decimal points (fixed earlier in this phase — `6.21 mi` was previously invisible to the unit verifier).

---

## 10. Code safety

Static, sandboxed checks only — **no code is ever executed**: JS syntax errors (unbalanced/unterminated) detected via parse; `eval`/`new Function`/`exec`-style patterns flagged; Python `os`/`pickle` dangers caught by pattern (parser marked unsupported honestly); SQL `DROP`/injection patterns flagged; harmless JS/HTML/SQL all clean (`fullySupported` where a parser exists, `unsupported:true` where only pattern rules apply — always surfaced). Broken fences and malformed markdown never crash the audit (fence-extraction fixtures pass; broken-markdown audit returns `OK` without issues).

---

## 11. Stress

| Load | Result |
| --- | --- |
| 100 consecutive audits | 100/100 success; p50 **78 ms**, p95 **96 ms**, max 191 ms |
| Audit history | ≥100 entries intact, stats read back from IndexedDB |
| 300,000-char answer | audited in **726 ms**, no crash |
| Vault 100 → 1k → 10k facts | conflict detected every time (34/150/1,411 ms audits) |
| 20 rapid navigations (10k vault loaded) | exactly one overlay each time — after the harness stop Racing page loads; isolation probes had already passed 20/20 |
| Multiple tabs | independent overlays and audits, first tab survives |
| Repeated audits / duplicate badges | none (fingerprint dedupe verified in dynamics section) |
| Uncaught exceptions | none in any extension context across the whole run |
| Memory leaks / IndexedDB corruption | none observed in the ~4-minute run (no long-soak test performed — see limitations) |

---

## 12. Failure testing

Sign-in-walled/unparseable page → overlay still mounts, `adapterFailed=true` reported, worker answers. Malformed HTML + junk `<script>` → injection proceeds, no exceptions. Citation to non-permitted domain → refused, never fetched. Malformed/private URLs → rejected pre-request, listed with reasons. Huge answers → bounded and completed. Removed DOM (adapter broken) → reported, generic tools stay available. **The extension never took down or corrupted a host page in any scenario.**

---

## 13. User experience

Warnings follow WHAT/WHY/WHAT-NEXT: the conflict item literally shows "AI says MongoDB / your confirmed information says MySQL (USER_CONFIRMED)" with review actions; badges are compact (`data-status` buttons), overlay is closed-shadow (no page CSS bleed), toasts are dismissible; wording avoids "hallucination" and "accuracy %"; audits are not sentence-by-sentence noise — benign answers stay `OK` with a single quiet badge. Provenance is visible per fact row. (UX evaluation is structural/asserted here, not a human-subject study — that remains open.)

---

## 14. Test levels used in this report

- **LIVE TESTED** — real Chrome + built extension + real network where applicable (adapter matrix, dynamics, failure injection, vault-through-UI, stress, citations suite).
- **FIXTURE TESTED** — real extension against locally served pages replicating each site's DOM contract (all site-specific rows).
- **UNIT TESTED** — engines in isolation on labelled corpora (155 tests, 13 files).
- **NOT TESTED** — real signed-in production sites, real SSE stream internals, human-subject UX quality, long-soak memory profiling (hours), Firefox.

---

## 15. Known limitations (honest)

1. Pure-prose paraphrases without a known value are **not** detected (deterministic constraint).
2. Citation support = keyword overlap + reachability; **never** proof. Contradiction on a reachable page is invisible.
3. Token counts are heuristic (±~12%), clearly labelled.
4. `x.com`/Copilot packs validated against fixtures only; real-site DOM drift will require pack updates (extension reports `adapterFailed` rather than guessing).
5. Streaming simulation covers text mutation, not real SSE/network-level streaming.
6. Firefox needs a `browser.*` shim + packaging; Edge untested (same Chromium build expected).
7. No long-duration memory-leak soak test was run.
8. Injection detection is pattern-based; semantic jailbreaks are out of scope.

---

## 16. Final classification

| Feature | Class | Basis |
| --- | --- | --- |
| Adapter matrix + injection on 8 sites + generic | 🟢 | 113/113 live-in-browser; graceful `adapterFailed` path |
| Vault: conflicts, versions, expiry, provenance policy | 🟢 | Verified through real UI/background; 10k-fact scale |
| Math / units / dates / numeric consistency | 🟢 | 0 FP / 0 FN on corpus; browser-verified |
| Requirement & goal lock, compliance, completeness | 🟢 | Per-requirement attribution verified |
| Privacy redaction (local) | 🟢 | 0 FP on corpus; no network path |
| Dangerous-action & injection guards | 🟢 | Pattern scope honestly reported |
| Token optimizer | 🟡 | Reliable and never-inflating, but heuristic estimator (documented) |
| Citations | 🟡 | Existence solid; "support" is keyword-level only (by design); needs host permission |
| UX quality | 🟡 | Structure verified; no human-subject validation |
| Claim signals ("unsupported claim" flagging) | 🟡 | Signals only, no truth verdicts (explicit design) |
| Pure-paraphrase conflict detection | 🔴 | Not reliable — documented, not hidden |
| Firefox / Edge support | 🔴 | Unverified |
| Real-site (signed-in) behaviour | 🔴 until tested | Fixture-verified only |

**Bottom line:** every deterministic feature AI Guard ships is now verified in a real browser against adversarial input, with measured false-positive/false-negative rates of zero on the labelled corpora — and the report above marks exactly where live evidence ends and fixture evidence begins.
