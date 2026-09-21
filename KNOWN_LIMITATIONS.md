# AI Guard — Known Limitations

Version 1.1.0 · 2026-09-16. Everything here is a boundary we can demonstrate, not a guess.

## Deterministic engine limits (by design — no AI model)

1. **Paraphrase conflicts without a known value are not detected.** "Database = MySQL" vs "uses MongoDB" is caught (entity/alias/term logic). A purely reworded claim with no checkable fact is not.
2. **Citation "support" is keyword overlap + reachability**, never semantic proof. A reachable source with matching terms is "supports (keyword level)"; it can never be "proves".
3. **Math/units/dates verification covers what the parsers recognise** — arithmetic, percentages, common conversions, ISO/common date forms, weekday claims. Unusual notations are skipped rather than guessed (and reported as unchecked, not passed).
4. **Token counts are heuristic** (±~12 %, labelled "estimated" in every UI surface).
5. **Injection / dangerous-action / code-safety detection is pattern-based.** The labelled corpora score 122/122 (0 FP / 0 FN), but novel obfuscation can evade it; the UI always says "possible".
6. **The sandbox** (dashboard "run example") executes only user-initiated snippets inside a dedicated extension page with no extension APIs — it is not a general code-execution feature, and AI code is never executed automatically.

## Live-web limits (measured 2026-09-16)

7. **Signed-in behaviour is unverified on every site** — no credentials were available and none were bypassed. All conversation-flow evidence (multi-turn, regenerate, edit-and-resend on real sites) is BLOCKED and was tested via the fixture/e2e matrix instead (113/113).
8. **Anonymous answers were only obtainable on Gemini** (full PASS) and ChatGPT (single answer). Grok/Perplexity/Copilot/Le Chat/Claude/DeepSeek did not converse anonymously — their live status is BLOCKED, not PASS.
9. **Adapter response selectors on ChatGPT/Grok** were verified against *served markup* and fixtures, not against a live signed-in conversation DOM.
10. **Anti-automation challenges** (Cloudflare/hCaptcha) block automated browsers on several sites. AI Guard never attempts to defeat them; the live probe records the site's own reset behaviour instead.

## Platform limits

11. **The installed stable Chrome (152.0.7977.83) refuses command-line unpacked extensions**: `--load-extension` is ignored and `Extensions.loadUnpacked`-loaded extensions are marked "blocked". Automated real-browser testing therefore uses Chrome for Testing 148; human installation via chrome://extensions → Developer Mode → Load unpacked works as normal.
12. **Firefox / Edge are unverified** (the build targets Chrome MV3; Firefox is a stated future goal).
13. **Multi-hour memory soak not run**; the stress suite covers 20 rapid navigations, 100 audits and 10k-fact vaults in one session.
14. **Accessibility** was built to the checklist (ARIA, keyboard tabs, icon-plus-text status, reduced-motion) but has not been validated with real assistive-technology users.

## Performance limits (measured)

15. **10k-fact vaults make each audit ~0.75 s** (linear in vault size). Fine for background audits; visible if you manually audit with a huge vault.
16. Citation checks add one real network round-trip (~0.4 s typical) per checked URL, capped at 5 by default.

## Product-scope limits

17. AI Guard does **not** know whether an AI answer is true. It reports specific, separately measured indicators with explicit `why` fields, and never a made-up accuracy score.
18. It does not replace any AI; it observes pages you already use, locally, and stores nothing outside your browser.
