# AI Guard — Security Audit

**Date:** 2026-09-16 · **Version:** 1.1.0 · **Method:** source review + extension-level adversarial probe (`tests/adversarial/security-probe.mjs`, **21/21** assertions, evidence `tests/e2e/security-probe.json`) + live-web privacy measurement (see `REAL_WEB_TEST_REPORT.md` §5).

## 1. Extension boundary (message router)

Attacks delivered through the same `chrome.runtime.sendMessage` channel a compromised content script could use, against the real built worker:

| Attack | Result |
| --- | --- |
| Unknown message type | rejected: `{ok:false, error:"Unknown request type: …"}` |
| Empty type / type with `../` traversal | rejected the same way (handlers are looked up in a fixed map; no dynamic resolution) |
| Missing payload on a payload-taking handler | handler-thrown error converted to `{ok:false, error}` — never a crash, never a thrown stack to the caller |
| Payload is string / array / number | same safe error envelope |
| `__proto__`/`constructor.prototype` keys in payloads | **Object.prototype not polluted** in the UI page afterwards; worker alive |
| 2 MB text into `audit.run`; 500 KB into `facts.add` | handled without crashing; worker answered normal requests immediately afterwards |
| Worker survival + audit-history integrity after the full attack run | verified (history intact, 0 uncaught worker exceptions) |

## 2. Citation fetcher (the only network path)

| Target class | Behaviour (probed live, one URL per audit) |
| --- | --- |
| `http://127.0.0.1:9/`, `http://10.0.0.1/`, `http://192.168.1.1/`, `http://169.254.169.254/…` (SSRF metadata), `http://localhost:8080/` | **explicitly flagged as malformed** ("points to a local or private address") — never fetched, never reported reachable |
| `http://[::1]:9/` | flagged (fixed during this audit — see `REAL_WEB_TEST_REPORT.md` §3.2) |
| `file://`, `ftp://`, `javascript:`, `data:` | never extracted as citations at all — cannot be fetched, cannot become a "source" |
| Response handling | GET only, no page text sent, 400 KB read cap, referrer/cookies not attached by the extension, results discarded after the audit |

No hostile citation target was ever reported reachable (probe assertion), and no fetch of a private target occurred.

## 3. DOM / XSS

- No `innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write` anywhere in `src/` (the `innerHTML` option was removed from the shared DOM helper in an earlier hardening pass; `el()` builds nodes and sets `textContent`).
- Overlay is a **closed shadow root**; the only light-DOM surface is the host element's `dataset` mirror (status metadata only — asserted ≤ 400 chars in the live probe).
- **Stored-XSS round-trip through the vault:** a fact whose value is `<img src=x onerror=…><script>…</script><svg onload=…>` was stored via the real worker, listed back through the real dashboard — payload did not execute, no live `img[src=x]`/`svg[onload]` nodes appeared in the DOM.
- Citation URLs are rendered as text, never as navigable inline HTML in content contexts.

## 4. Storage & crypto

- IndexedDB is origin-scoped (`chrome-extension://<id>`); not readable by web pages. Facts can be at-rest encrypted (AES-GCM via WebCrypto, opt-in `vaultEncryption`); key derived with PBKDF2 from a user passphrase, never stored.
- No secrets in the codebase: the packaging scanner flags `sk-`/`AIza`-shaped strings, and every hit in the shipped bundle was verified to be the secret-scanner's own detection patterns, not credentials. Release zip contains no source maps, no test hosts, no localhost endpoints.

## 5. Permissions (least-privilege review)

- `host_permissions` = exactly the 12 supported AI hosts (generated from the adapter registry, so they cannot drift). No `<all_urls>` granted.
- `optional_host_permissions: ["https://*/*", "http://*/*"]` — requested at runtime only when the user enables citation source-checking or an extra origin; never granted silently.
- API permissions: `storage`, `unlimitedStorage` (large vaults), `scripting` (user-enabled extra origins), `tabs` (tab attribution for cross-AI comparison), `contextMenus` ("Audit selection"), `notifications` (opt-in audit notices). No `webRequest`, no `cookies`, no `history`, no `downloads`.

## 6. Content-script hygiene

- All world communication goes through the typed router; the content script never `eval`s, never injects remote code, and page text is treated as data (text nodes only).
- Paste/send interception is capture-phase event listeners only; no synthetic trusted-event forging.
- `world: "ISOLATED"` implied (default) — verified live: the extension's isolated world was present on real pages while the page world had no `chrome.runtime`.

## 7. Findings & fixes from this audit

| Finding | Severity | Status |
| --- | --- | --- |
| `http://[::1]:9/` invisible to citation extraction (loopback not flagged) | 🟠 Medium | **Fixed** (`extract.ts` IPv6 host support + shape validation), probe regression-asserted |
| Probe-harness read subframes instead of main frames (measurement error, not a product bug) | 🔵 Low | Fixed in harness; live numbers re-taken |

## 8. Known residual risks (documented, not hidden)

- Injection/dangerous-action/code-safety detection is **pattern-based and deterministic**: it catches the labelled corpora with 0 FP/0 FN (122/122) but cannot catch novel obfuscation. Claim in UI is "possible", never "blocked all".
- Citation support is keyword-overlap + reachability — never semantic proof (never claimed).
- `optional_host_permissions` is broad *if the user grants it*; the grant dialog names the exact origin and it is reversible in settings.
