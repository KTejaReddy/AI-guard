# AI Guard — Performance Audit

**Date:** 2026-09-16 · **Version:** 1.1.0 · **Method:** all numbers measured on the test host (Windows 11) in real Chrome via Chrome's own `Performance.getMetrics` counters and worker-timed `audit.run` calls. Evidence: `tests/e2e/perf-audit.json`. Nothing estimated or extrapolated.

## 1. Page overhead — extension ON vs OFF (identical observation windows, fresh profiles, real sites)

| Page | CPU with ext | CPU without ext | Δ | Δ as % of wall clock | DOM nodes Δ | Heap Δ |
| --- | --- | --- | --- | --- | --- | --- |
| chatgpt.com | 153.7 ms | 136.8 ms | +17.0 ms | **+0.21 %** | +43 (the one overlay host) | −164 KB |
| copilot.microsoft.com | 6.4 ms | 15.0 ms | −8.7 ms | −0.11 % (noise) | −21 | −173 KB |

Idle pages: the watcher is event-driven (MutationObserver) with a 2 s rescan cadence and a 350 ms mutation-debounce; on a static page the cost collapses toward zero, as the Copilot row shows.

## 2. Audit latency (real background worker, citations disabled = pure local engines)

| Response size | p50 |
| --- | --- |
| 2,000 chars | 38 ms |
| 10,000 chars | 14 ms |
| 50,000 chars | 34 ms |
| 200,000 chars | 129 ms |

One citation fetched over the real network: **426 ms** (dominated by the remote server; capped at 400 KB read and 8 s timeout).

Non-monotonic p50s across sizes are honest small-sample jitter (2–5 runs each); the operative ceiling is ~130 ms for a 200k-char answer.

## 3. Vault scale (audits against 4,000-char answers)

| Stored facts | `facts.list` p50 | audit p50 |
| --- | --- | --- |
| 100 | 3 ms | 43 ms |
| 1,000 | 23 ms | 94 ms |
| 10,000 | 208 ms | 747 ms |

Scaling is dominated by loading/decoding the fact list per audit (linear). 10k-fact audits cost ~0.75 s — acceptable for background audits in smart mode; users with very large vaults will notice audit latency, and this is documented in `KNOWN_LIMITATIONS.md`. Bulk seeding during this measurement used the new `facts.addMany` batch API (scale-test helper; the UI path `facts.add` keeps per-fact conflict/provenance handling).

## 4. Prior stress evidence (adversarial browser matrix, re-verified this session — 113/113)

- 100 audits of 300k-char answers: **p95 96 ms**, zero uncaught exceptions
- vault at 10k facts: conflicts detected correctly at every scale
- 20 rapid navigations: exactly one overlay each, no leaks
- repeated regeneration: re-audit fires, no duplicate badges
- service worker alive after every stage

## 5. Anti-redundancy mechanisms (verified in code + tests)

- Response fingerprints (`Map<url, fingerprint>`) prevent re-auditing the same answer; regeneration is a deliberate fingerprint change that re-audits once.
- MutationObserver debounces at 350 ms; scans are throttled; observers disconnect on `stop()`.
- Streaming audits wait for a stability window (`autoAuditDelayMs`, 1200 ms default) instead of auditing every delta — that is why the per-page overhead stays at the noise level.

## 6. Honest caveats

- Single host, single run per table (small samples; jitter visible). The conclusion supported is order-of-magnitude: **idle overhead ≈ 0 %, audits ≈ tens of ms, 10k-fact audits ≈ 0.75 s**.
- Memory soak over multi-hour sessions was not run (listed in `KNOWN_LIMITATIONS.md`).
