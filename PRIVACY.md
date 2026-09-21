# AI Guard — Privacy

**Last updated:** 2026-09-16 · Applies to AI Guard v1.1.0+

AI Guard is built local-first. There is **no backend, no account, no analytics and no telemetry** anywhere in the product.

## What AI Guard stores

Everything is stored **locally in your browser** (IndexedDB, origin `chrome-extension://<AI Guard's id>`):

| Data | Purpose | Where |
| --- | --- | --- |
| Knowledge-vault facts (label, value, category, provenance, expiry, version history) | Context-conflict checking and handoff packages | Local IndexedDB; optional passphrase encryption (PBKDF2-SHA256 210k iterations + AES-GCM-256) |
| Requirements and goals | Requirement/goal lock during audits | Local IndexedDB |
| Audit history (verdicts, counts, the audited text) | History view and cross-AI comparison | Local IndexedDB |
| Settings (theme, modes, per-check toggles) | Your preferences | Local `chrome.storage`/IndexedDB |
| Local activity ledger (counter events) | The statistics you see in the dashboard | Local IndexedDB |

**No data is ever sent to us or to any third party by AI Guard.** There is no server to send it to.

## What leaves your device

Only one feature performs outbound requests, and only when **you** enable it:

- **Citation checking.** When an AI answer cites a public web page and citation checking is on, AI Guard issues a `GET` request to that specific URL to verify it exists and estimate keyword overlap. These requests are:
  - **opt-in** (off until you grant host permission; revocable in Settings → Source & citation checking),
  - **permission-gated** per origin (the extension refuses to fetch domains you have not permitted),
  - **capped** in response size and time,
  - **refused** for `javascript:`/`ftp:`/`file:` URLs, loopback, private and link-local addresses,
  - sent **without cookies or referrer**.

  Requesting a cited page necessarily tells that page's server your IP address and the request timing — that is inherent to any fetch and identical to you opening the link yourself. No AI Guard identifiers are added, and the page content is processed locally.

Everything else — secret detection, injection detection, math/unit/date verification, conflict detection, token estimation, code checks — runs entirely on your device with no network access at all.

## AI-free guarantee

AI Guard contains no AI model and calls no AI API: no OpenAI, Gemini, Claude, Grok, DeepSeek, Ollama, Llama, Qwen or any other model/API. Your conversation text is never used for training or inference by anyone, because it never leaves your device (except the opt-in citation fetches described above).

## Secrets and sensitive data

- The privacy guard detects API keys, passwords, tokens, private keys, card-like numbers, emails and phone numbers **locally**, in memory, before they are sent to an AI.
- Detected values are shown **masked** in the UI. They are never logged, never persisted in cleartext (unless you deliberately store a fact in the encrypted vault) and never transmitted.
- The test corpora contain only synthetic values; the extension ships no real secrets.

## Telemetry

**None.** There are no counters that leave the device, no crash reporting, no usage analytics, no A/B flags. The dashboard statistics are computed from your own local audit history. This is asserted by automated tests (`settings-has-no-telemetry` probe, no-fetch network assertions in the adversarial suite).

## Permissions

| Permission | Why it is needed |
| --- | --- |
| `storage`, `unlimitedStorage` | Local IndexedDB (a 10k-fact vault exceeds default quotas) |
| `scripting` | Registering the content script on extra origins **you** explicitly enable |
| `tabs` | Knowing which AI tab produced which response (comparison, cleanup) |
| `contextMenus` | The "Audit selection" right-click entry |
| `notifications` | Optional desktop notification for right-click audits |
| host permissions | Only the supported AI sites (chatgpt.com, gemini.google.com, claude.ai, grok.com, x.com, chat.deepseek.com, perplexity.ai, copilot.microsoft.com, chat.mistral.ai). No `<all_urls>`. |

Citation fetching uses `optional_host_permissions` and is requested interactively only when you ask for it.

## Clearing your data

- **Dashboard → Settings → Your data:** export a JSON snapshot, clear audit history / activity ledger / collected answers, or **Delete everything** (wipes all stores).
- **Uninstalling the extension** removes all local data automatically (browsers delete extension storage).
- The optional vault passphrase is never stored; without it, encrypted vault contents are unrecoverable by design.
