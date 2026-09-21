# AI Guard

**A deterministic reliability, memory, security, verification and token-efficiency layer that sits around the AI websites you already use.**

AI Guard is a Manifest V3 browser extension (Chrome / Edge, Firefox-ready architecture) that watches the answers you get from ChatGPT, Gemini, Claude, Grok, DeepSeek, Perplexity and friends, and checks them against **your own stored facts, requirements and goals** using ordinary code: parsers, rule tables, arithmetic, DOM inspection, IndexedDB and — only when you ask for it — HTTP requests to the sources the answer already cited.

```
USER  →  AI GUARD (memory · requirements · privacy · injection · context · tokens)
             ↓
        EXISTING AI WEBSITE          ← AI Guard never generates text for the AI
             ↓
        AI GUARD (audit · verify · compare · detect · warn)
             ↓
           USER
```

## Zero AI inside

There is **no model, no API key, no cloud service and no network call to any AI provider** anywhere in this codebase. No OpenAI, Gemini, Claude, Grok, DeepSeek, Ollama, Llama, Qwen or any other LLM is called, embedded or bundled. Every check is arithmetic, parsing, pattern matching, DOM reading, Web-Crypto or a fixed rule table.

The only outbound requests AI Guard can ever make are:

1. `GET` requests to **public URLs that an AI answer already cited**, so the citation can be checked (opt-in, host-permission gated, size/time capped, private/loopback addresses refused).
2. Nothing else. No telemetry, no analytics, no backend, no "phone home".

## Verified results in this checkout

| Check | Command | Result |
| --- | --- | --- |
| Type check | `npm run typecheck` | clean (`tsc --noEmit`) |
| Unit / integration tests | `npm test` | **164 tests passing** in 14 files (incl. production-readiness + user-turn regression suites) |
| Real-browser end-to-end | `npm run test:e2e` | **33/33 checks passing** in real Chrome 148 with the built extension loaded |
| Adversarial browser matrix | `npm run test:adversarial:browser` | **113/113** in real Chrome (9 adapters, dynamics, failure injection, vault at 10k facts, stress) |
| Engine metrics | `npm run test:adversarial:engines` | **122/122, 0 misclassified** (75 TP / 0 FP / 47 TN / 0 FN) |
| Live citations | `npm run test:adversarial:citations` | **19/19** (real network) |
| Production build | `npm run build` | `dist/` — 7 bundles, manifest, icons |
| Production package | `npm run release` | `release/ai-guard-production.zip` (+ versioned copy) with **packaging-time assertions**: no test hosts, no dev URLs, no source maps, no secrets |

Source size: **76 source files**, ~16.7k lines of TypeScript/CSS, plus ~1.5k lines of tests.

The end-to-end suite drives Chrome's DevTools Protocol directly (no test framework dependency) and verifies, against the *packaged* extension: the MV3 service worker starts and answers real `chrome.runtime` round-trips; the vault stores a user-confirmed fact in IndexedDB; an audit detects a wrong calculation (`250 * 3 = 700`) and escalates the verdict; an audit detects that a response says *MongoDB* while the vault says *MySQL*; the requirement lock catches a forbidden paid plan; the token optimizer shrinks a context and reports the estimator caveat; the content script injects on a `chatgpt.com` page, the ChatGPT adapter detects the assistant turn (not the generic fallback), an audit runs automatically and renders a badge into the page DOM; and a page whose DOM no longer matches the adapter degrades gracefully (`adapterFailed` reported, extension still alive, no uncaught exceptions).

## Install

### From the packaged build

1. `npm run release` (clean → build → package) or use the already-built `release/ai-guard-production.zip`.
2. Unzip it somewhere permanent.
3. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and pick the unzipped folder.

### From source

```bash
npm install          # esbuild, typescript, vitest, fflate, jsdom, @types/*
npm run build        # → dist/  (load this folder unpacked)
npm run build:dev    # unminified build with inline source maps
npm run watch        # rebuild on change
npm run release      # clean + build + zip  → release/ai-guard-production.zip
```

To load `dist/` as an unpacked extension: `chrome://extensions` → Developer mode → **Load unpacked** → select `dist/`.

### Tests

```bash
npm run typecheck
npm test             # vitest, jsdom for adapter tests
npm run test:e2e     # real Chrome (set CHROME_PATH if Chrome is elsewhere); exits 2 when no Chrome is found
npm run verify       # typecheck + unit tests
```

## Supported AI websites

Adapters are selector packs plus a heuristic fallback, all in `src/adapters/sites.ts`.

| Adapter | Hosts | What it detects |
| --- | --- | --- |
| ChatGPT | `chatgpt.com`, `chat.openai.com` | assistant turns (`data-message-author-role`), composer (`#prompt-textarea`), send button, user prompt |
| Google Gemini | `gemini.google.com`, `bard.google.com` | `<model-response>`, `<user-query>`, Quill composer |
| Claude | `claude.ai` | `div.font-claude-message`, `div.font-user-message`, ProseMirror composer |
| Grok | `grok.com`, `x.com` | message bubbles, markdown blocks, composer |
| DeepSeek | `chat.deepseek.com` | `ds-markdown` answers, reasoning blocks separated from the answer |
| Perplexity | `perplexity.ai` | `.prose` answers plus the site's own **sources list as tool evidence** |
| Microsoft Copilot | `copilot.microsoft.com` | `[data-content='ai-message']` blocks |
| Le Chat (Mistral) | `chat.mistral.ai` | markdown answer blocks |
| **Generic** | any AI page you enable | DOM heuristics only (composer, assistant-ish markdown blocks) |

If a site redesigns its DOM, the adapters fail softly: the overlay shows *"AI Guard couldn't detect this page's response format. Generic tools are still available."*, `#ai-guard-root[data-adapter-failed="true"]` is set, and manual auditing, the vault, the dashboard and every engine keep working.

## Project structure

```
ai-guard/
├── manifest.json                 (generated from src/manifest.ts into dist/)
├── src/
│   ├── manifest.ts               MV3 manifest definition (hosts, CSP, sandbox, permissions)
│   ├── background/               service worker
│   │   ├── index.ts              boot + lifecycle
│   │   ├── router.ts             typed message router (all state lives here)
│   │   ├── handlers.audit.ts     audit, citations, comparison, handoff, sandbox bridge
│   │   ├── handlers.memory.ts    vault, versions, requirements, goals, projects, stats
│   │   ├── fetcher.ts            permission-gated, size/time-capped citation fetcher
│   │   └── state.ts              current-tab / enabled-site state
│   ├── content/                  content script (no page globals, closed shadow root)
│   │   ├── index.ts              bootstrap, auto-audit, composer guards, actions
│   │   ├── observer.ts           MutationObserver response watcher + health reporting
│   │   ├── overlay.ts            floating control, audit panel, badges, toasts
│   │   ├── guardian.ts           paste/send guards (privacy, injection, dangerous)
│   │   ├── inject.ts             context insertion into the composer
│   │   ├── styles.ts             overlay styles (injected, page CSS cannot leak in)
│   │   └── content.css
│   ├── adapters/
│   │   ├── sites.ts              one selector pack per AI site
│   │   ├── registry.ts           URL → adapter resolution, host list for the manifest
│   │   ├── types.ts              SiteAdapter contract
│   │   └── shared/{factory,dom}.ts  config-driven factory + defensive DOM helpers
│   ├── core/                     the deterministic engines (no DOM, no browser APIs)
│   │   ├── audit.ts              orchestrator: runs every applicable check, builds the verdict
│   │   ├── memory/{entities,matching}.ts       stored-fact conflicts, provenance, staleness
│   │   ├── requirements/{engine,compliance,completeness}.ts  requirement lock, goal lock,
│   │   │                         explicit instruction compliance, response completeness
│   │   ├── verification/{claims,numbers,actions}.ts   claim signals, numeric consistency,
│   │   │                         action-claim vs verified-action
│   │   ├── math/{parser,verifier}.ts           own arithmetic parser + equation checking
│   │   ├── units/{convert,verifier}.ts         unit table + conversion checking
│   │   ├── dates/{parser,verifier}.ts          date/time consistency
│   │   ├── citations/{extract,verify}.ts       citation extraction + existence/support split
│   │   ├── privacy/secrets.ts                  secrets / PII detection + redaction
│   │   ├── security/{injection,dangerous}.ts   prompt-injection shield, dangerous-action guard
│   │   ├── code/{detect,staticCheck}.ts        code detection, structure checks, danger patterns
│   │   ├── context/compare.ts                  cross-AI comparison
│   │   ├── token/{estimator,optimizer}.ts      token estimation + context optimizer
│   │   └── types.ts              shared domain types
│   ├── database/                 IndexedDB + Web Crypto
│   │   ├── store.ts              IndexedDB wrapper (12 stores) + in-memory store for tests
│   │   ├── crypto.ts             PBKDF2-SHA256 (210k) + AES-GCM-256 vault encryption
│   │   ├── repositories.ts       facts/versions/requirements/goals/projects + provenance policy
│   │   ├── settings.ts           defaults + migration
│   │   ├── telemetry.ts          local activity ledger, audit history, response registry
│   │   └── stats.ts              dashboard statistics
│   ├── ui/                       popup, dashboard, settings, welcome, privacy, sandbox
│   └── utils/                    text/numbers/messaging/logging helpers
├── scripts/                      build.mjs, package.mjs, icons.mjs, clean.mjs
├── tests/                        14 vitest suites (164 tests) + tests/e2e/run-e2e.mjs + adversarial probes (real-sites, security, perf)
├── dist/                         built extension (load unpacked)
└── release/ai-guard-production.zip packaged extension
```

## What the extension actually does

### Knowledge vault (facts, provenance, versions, expiry)
Local IndexedDB only. Each fact has a value, category, provenance (`USER_CONFIRMED`, `DOCUMENT`, `MANUAL_ENTRY`, `WEB_SOURCE`, `AI_GENERATED`), source, timestamps, optional expiry and a version history with restore. A user-confirmed fact is **never** silently replaced by an AI-generated claim (`decideFactWrite` returns `needs_confirmation`). Expired facts are flagged, never deleted.

### Context consistency (stored fact vs AI answer)
Deterministic matching: subject terms (label, key, aliases) plus a known-value vocabulary per entity domain, plus numeric comparison, plus negation handling so *"you should not use MongoDB; your project uses MySQL"* is not reported as a conflict. Wording is deliberately neutral: *potential conflict*, *stored information differs*, *needs verification*. Every conflict carries a `why` explaining the exact mechanism and the provenance of the stored fact.

### Requirement lock & goal lock
Requirements are user-authored literal terms or regexes (`forbid` / `require`). Absent required terms are reported as **"not detected"**, never as proof of absence. The goal lock only reports a conflict when the response actually *recommends* the opposing option from an explicit contradiction rule table, so a passing mention never becomes a warning.

### Verification engines
Own arithmetic parser (no `eval`, no `Function`), unit table with exact SI factors and decimal/binary data units, date/time consistency, numerical-consistency grouping by preceding subject, claim-signal scoring, and citation checking that strictly separates **SOURCE EXISTS** from **SOURCE SUPPORTS CLAIM** (reachability is factual; keyword overlap is labelled *support unclear*).

### Privacy, injection, dangerous actions
Rule-based secret/PII detection with redaction (`[REDACTED]`, never transmitted), multi-rule prompt-injection scoring with signal categories, and a dangerous-command classifier (low / review / high) that only ever warns — nothing is ever executed.

### Token saver / context optimizer
Six deterministic passes (whitespace, duplicate blocks, duplicate sentences, relevance filtering with IDF weighting, structured compaction, repeated-entity references) with a per-step token report, a documented estimator (`heuristic-bpe-v1`, explicitly *not* any specific model's tokenizer) and a caveat shown in the UI. **The optimizer never returns a bigger context than it was given**: a reference legend is only used when it measurably pays for itself, and otherwise the original text is returned unchanged with a step explaining why.

### Audit panel
`🔍 Audit answer` runs every applicable check and reports **separate indicators**, never a universal accuracy percentage: claims detected, context conflicts, math checks passed, unit checks, citation existence, requirement checks, compliance, sensitive-data findings, injection signals, numerical consistency, action claims, code findings, and a verdict of `OK` / `REVIEW_RECOMMENDED` / `ATTENTION_REQUIRED` derived from explicit rules.

### Automatic audit modes (Phase 19 of the production spec)
- **OFF** — manual audits only.
- **SMART** (default) — significant answers are audited automatically (length floor + settle delay for streaming).
- **STRICT** — every supported answer is audited, no length floor (intentionally noisier).

Individual check groups (math, citations, privacy, injection, …) can each be turned off in Settings → Audit checks. A disabled group is skipped entirely and marked with a visible skip record in every report — it never silently disappears, and it cannot influence the verdict.

### Provenance trust hierarchy (Phases 4/6)
`USER_CONFIRMED → USER_UPDATED → VERIFIED_SOURCE → DOCUMENT → MANUAL_ENTRY → WEB_SOURCE → AI_GENERATED → UNVERIFIED`. Lower-trust information can never silently overwrite higher-trust information: such writes require explicit confirmation, are versioned in the ledger, and the firewall is covered by dedicated tests.

## Honest capability statement

**IMPLEMENTED (real, deterministic, tested)**

* Local knowledge vault: facts, categories, provenance, versioning + restore, expiry, search, import/export, optional passphrase encryption (PBKDF2 + AES-GCM, no hard-coded keys).
* Context conflict detection, staleness/expiry warnings, provenance-priority policy.
* Requirement lock, goal lock, explicit instruction compliance, response completeness checklist.
* Math verifier, unit verifier, date/time verifier, numerical consistency checker.
* Claim-signal detection with hedging/attribution flags.
* Citation existence + redirect + HTTP status + published-year checks, source registry with trust flags.
* Privacy guard (secrets/PII + redaction), prompt-injection shield, dangerous-action guard.
* Code detection, JSON validation with the real parser, structural checks, dangerous-pattern scan, sandboxed JavaScript execution in a manifest sandbox page (`connect-src 'none'`, hard timeout, worker terminated).
* Context optimizer with est. before/after tokens and per-step reports; AI handoff context package.
* Cross-AI comparison across open tabs (shared values, divergences, recommendation conflicts).
* Dashboard with real local statistics, popup, settings, welcome, privacy page, dark/light theme, per-site enablement, per-section policies (block / warn / allow).

**PARTIALLY IMPLEMENTED (deterministic part built, limits labelled in the UI)**

* *Claim detection* — lexical signals, not comprehension. It reports "likely claim" only when explicit signals exist and never claims every sentence is a fact.
* *Context consistency* — keyword/entity/number matching. Paraphrases it has no vocabulary for will be missed; the UI says so.
* *Citation support* — reachability and keyword overlap only. Semantic entailment is impossible without a model, so support is reported as *unclear*.
* *Outdated information* — date extraction plus age thresholds; an old source is flagged as possibly outdated, never as false.
* *Action verification* — unless the website itself renders tool output, "file created" stays *claimed-unverified*.
* *Cross-AI comparison* — numbers, units and recommendation patterns; not a semantic diff.
* *Token estimation* — heuristic estimator, roughly ±12% on English prose, explicitly labelled approximate.
* *Adapter coverage* — selector packs are verified against fixtures shaped like the real DOMs; live sites change without notice, which is why the generic fallback and graceful degradation exist.
* *Code reliability* — real parse for JSON; structure/danger scans for JS/TS/HTML/CSS/YAML/SQL; everything else is labelled "ℹ️ Static verification unavailable for this language".

**DELIBERATELY NOT BUILT (would require a model, so it is not faked)**

* Understanding arbitrary meaning or intent, semantic entailment, paraphrased-conflict detection.
* Judging whether a claim is true in the world, or which of two conflicting numbers is correct.
* Generating, rewriting or "improving" the AI's answer.
* Any form of automatic trust score that pretends to be an accuracy percentage.

## Privacy posture

* Local-first: browser → extension → local processing → IndexedDB. No backend exists in this project.
* No conversation content, passwords, API keys, browsing history or personal data are collected, uploaded or logged. Detected secrets are redacted before display and are never persisted in cleartext unless you explicitly store them in the encrypted vault.
* Citation checks are the only outbound requests: opt-in, limited to public `http(s)` URLs that the answer itself cited, permission-gated per domain, capped in size and time, with loopback/private/link-local addresses refused.
* `npm test` and the e2e suite run entirely offline; the e2e suite intercepts its `chatgpt.com` fixtures locally.
* The privacy page in the extension states all of the above in the UI.

## Known limitations

* **Currency of selectors.** Sites change their DOM often. Adapters degrade to generic heuristics rather than breaking, but detection quality on a redesigned site can drop until `src/adapters/sites.ts` is updated.
* **English-centric heuristics.** Rule tables, stopwords and injection patterns are English-first; other languages work only where the numeric/unit/date engines are language-independent.
* **Tuned thresholds.** Duplicate/relevance/rounding thresholds are documented constants chosen by testing, not learned values. They trade false positives against false negatives.
* **Estimator accuracy.** Token counts are estimates of an "average" BPE tokenizer and can be off by roughly 10–15% per text; savings are always labelled estimated.
* **`x.com`/Grok and Copilot** selector packs are built from documented/observable DOM shapes but were validated against synthetic fixtures, not live accounts (no accounts were used while building this).
* **Firefox** is not yet a build target: the architecture avoids Chrome-only APIs where practical, but `manifest.ts`, the service-worker bootstrap and the `chrome.*` usage would need a `browser.*` shim and an MV2/MV3 packaging pass.
* The e2e suite needs a Chrome/Chromium binary; it exits with code 2 when none is found so it can never silently pass.

## Development notes

* `npm run build` writes the manifest from `src/manifest.ts`, so host permissions, CSP, the sandbox page and web-accessible resources stay in one reviewable place.
* All state lives in the service worker; content scripts and UI pages talk to it through the typed protocol in `src/utils/messaging.ts` (every call has a timeout, so a crashed worker can never hang a page).
* The engines in `src/core/**` are pure functions with no DOM or browser dependency, which is why the whole verification layer is unit-testable and can also run inside the sandboxed page.
* `tests/e2e/run-e2e.mjs` reports machine-readable results to `tests/e2e/last-run.json`.

## Production documentation

- `PRODUCTION_AUDIT.md` — component-by-component audit with severities and fixes.
- `PRODUCTION_ACCEPTANCE_REPORT.md` — per-feature acceptance with LIVE/FIXTURE/UNIT/NOT-TESTED levels and 🟢/🟡/🔴 status.
- `FEATURE_MATRIX.md` — feature × (works locally / needs network / tested live / status).
- `REAL_WORLD_TEST_REPORT.md` — adversarial real-browser test evidence and measured false-positive/negative rates.
- `PRIVACY.md` — what is stored, what leaves the device, permissions, and how to clear data.

## License

MIT.
