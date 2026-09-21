/**
 * Overlay stylesheet (rendered inside the extension's shadow root so no page CSS
 * can leak in or out). Supports light/dark, reduced motion and compact mode.
 */

export const OVERLAY_STYLES = `
:host {
  --ag-radius: 14px;
  --ag-radius-sm: 9px;
  --ag-gap: 10px;
  --ag-bg: #11141b;
  --ag-bg-soft: #171b24;
  --ag-bg-raised: #1d2230;
  --ag-border: #2a3040;
  --ag-text: #eef1f7;
  --ag-text-dim: #a2acc2;
  --ag-accent: #5b8cff;
  --ag-accent-soft: rgba(91, 140, 255, 0.14);
  --ag-ok: #3ddc97;
  --ag-warn: #ffcc4d;
  --ag-fail: #ff6b6b;
  --ag-info: #7fb0ff;
  --ag-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  all: initial;
  font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  color-scheme: dark light;
}
:host([data-theme="light"]) {
  --ag-bg: #ffffff;
  --ag-bg-soft: #f6f7fb;
  --ag-bg-raised: #ffffff;
  --ag-border: #dfe3ec;
  --ag-text: #151a24;
  --ag-text-dim: #5a6478;
  --ag-accent: #2f62e0;
  --ag-accent-soft: rgba(47, 98, 224, 0.1);
  --ag-ok: #17a673;
  --ag-warn: #b4790b;
  --ag-fail: #d63b3b;
  --ag-info: #2f62e0;
  --ag-shadow: 0 16px 40px rgba(18, 24, 38, 0.18);
}
* { box-sizing: border-box; }

.ag-pill {
  position: fixed;
  right: 18px;
  bottom: 92px;
  z-index: 2147483000;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 13px;
  border-radius: 999px;
  background: var(--ag-bg);
  color: var(--ag-text);
  border: 1px solid var(--ag-border);
  box-shadow: var(--ag-shadow);
  cursor: pointer;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.2px;
  transition: transform 160ms ease, box-shadow 160ms ease, background 160ms ease;
  user-select: none;
}
.ag-pill:hover { transform: translateY(-1px); }
.ag-pill:focus-visible { outline: 2px solid var(--ag-accent); outline-offset: 2px; }
.ag-pill[data-compact="true"] { padding: 8px; }
.ag-pill .ag-dot {
  width: 9px; height: 9px; border-radius: 50%;
  background: var(--ag-text-dim);
  box-shadow: 0 0 0 0 rgba(0,0,0,0);
}
.ag-pill[data-status="ok"] .ag-dot { background: var(--ag-ok); }
.ag-pill[data-status="warn"] .ag-dot { background: var(--ag-warn); }
.ag-pill[data-status="fail"] .ag-dot { background: var(--ag-fail); animation: ag-pulse 1.8s infinite; }
.ag-pill[data-status="busy"] .ag-dot { background: var(--ag-accent); animation: ag-spin 1.1s linear infinite; }
@keyframes ag-pulse { 0%,100% { box-shadow: 0 0 0 0 rgba(255,107,107,0.5); } 50% { box-shadow: 0 0 0 6px rgba(255,107,107,0); } }
@keyframes ag-spin { from { transform: scale(0.8); opacity: .5 } to { transform: scale(1.15); opacity: 1 } }

.ag-panel {
  position: fixed;
  right: 18px;
  bottom: 140px;
  width: 412px;
  max-width: calc(100vw - 32px);
  max-height: min(70vh, 720px);
  display: none;
  flex-direction: column;
  background: var(--ag-bg);
  color: var(--ag-text);
  border: 1px solid var(--ag-border);
  border-radius: var(--ag-radius);
  box-shadow: var(--ag-shadow);
  z-index: 2147483000;
  overflow: hidden;
  animation: ag-in 180ms ease;
}
.ag-panel[data-open="true"] { display: flex; }
@keyframes ag-in { from { opacity: 0; transform: translateY(8px) scale(0.99) } to { opacity: 1; transform: none } }
@media (prefers-reduced-motion: reduce) { .ag-panel, .ag-toast { animation: none !important } }

.ag-head {
  display: flex; align-items: center; gap: 8px;
  padding: 11px 13px;
  border-bottom: 1px solid var(--ag-border);
  background: var(--ag-bg-soft);
}
.ag-title { font-size: 13px; font-weight: 700; letter-spacing: .3px; }
.ag-subtle { font-size: 11px; color: var(--ag-text-dim); }
.ag-grow { flex: 1; }
.ag-close, .ag-iconbtn {
  border: 1px solid transparent; background: transparent; color: var(--ag-text-dim);
  border-radius: 8px; cursor: pointer; font-size: 13px; line-height: 1; padding: 5px 7px;
}
.ag-close:hover, .ag-iconbtn:hover { background: var(--ag-accent-soft); color: var(--ag-text); }

.ag-tabs { display: flex; gap: 4px; padding: 8px 10px 0; border-bottom: 1px solid var(--ag-border); }
.ag-tab {
  border: none; background: transparent; color: var(--ag-text-dim);
  padding: 7px 10px; font-size: 12px; font-weight: 600; cursor: pointer;
  border-radius: 8px 8px 0 0; border-bottom: 2px solid transparent;
}
.ag-tab[aria-selected="true"] { color: var(--ag-text); border-bottom-color: var(--ag-accent); background: var(--ag-accent-soft); }

.ag-body { padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
.ag-body::-webkit-scrollbar { width: 9px }
.ag-body::-webkit-scrollbar-thumb { background: var(--ag-border); border-radius: 8px }

.ag-verdict { display: flex; align-items: center; gap: 9px; padding: 10px 11px; border-radius: var(--ag-radius-sm); background: var(--ag-bg-soft); border: 1px solid var(--ag-border); }
.ag-verdict strong { font-size: 13px; }
.ag-verdict p { margin: 2px 0 0; font-size: 11.5px; color: var(--ag-text-dim); line-height: 1.45 }

.ag-card { border: 1px solid var(--ag-border); border-radius: var(--ag-radius-sm); background: var(--ag-bg-raised); padding: 10px 11px; }
.ag-card h4 { margin: 0 0 6px; font-size: 12px; font-weight: 700; display: flex; align-items: center; gap: 7px }
.ag-item { display: flex; gap: 8px; padding: 8px 0; border-top: 1px solid var(--ag-border); }
.ag-item:first-of-type { border-top: none }
.ag-item p { margin: 0; font-size: 12px; line-height: 1.5 }
.ag-item .ag-evidence { margin-top: 5px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--ag-text-dim); background: var(--ag-bg-soft); border: 1px dashed var(--ag-border); border-radius: 7px; padding: 6px 7px; white-space: pre-wrap; word-break: break-word; max-height: 130px; overflow: auto }
.ag-chip { font-size: 10px; font-weight: 700; letter-spacing: .4px; padding: 2px 6px; border-radius: 999px; border: 1px solid var(--ag-border); color: var(--ag-text-dim); white-space: nowrap }
.ag-chip[data-s="ok"] { color: var(--ag-ok); border-color: color-mix(in srgb, var(--ag-ok) 45%, transparent) }
.ag-chip[data-s="warn"] { color: var(--ag-warn); border-color: color-mix(in srgb, var(--ag-warn) 45%, transparent) }
.ag-chip[data-s="fail"] { color: var(--ag-fail); border-color: color-mix(in srgb, var(--ag-fail) 45%, transparent) }
.ag-chip[data-s="info"] { color: var(--ag-info); border-color: color-mix(in srgb, var(--ag-info) 45%, transparent) }

.ag-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px }
.ag-btn {
  border: 1px solid var(--ag-border); background: var(--ag-bg-soft); color: var(--ag-text);
  padding: 5px 9px; font-size: 11.5px; font-weight: 600; border-radius: 8px; cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease;
}
.ag-btn:hover { background: var(--ag-accent-soft); border-color: var(--ag-accent) }
.ag-btn[data-primary="true"] { background: var(--ag-accent); border-color: var(--ag-accent); color: #fff }
.ag-btn[data-danger="true"] { border-color: color-mix(in srgb, var(--ag-fail) 55%, transparent); color: var(--ag-fail) }
.ag-details { margin-top: 7px; font-size: 11.5px; color: var(--ag-text-dim); line-height: 1.5; background: var(--ag-bg-soft); border-radius: 7px; padding: 7px 8px; display: none }
.ag-details[data-open="true"] { display: block }

.ag-foot { padding: 9px 11px; border-top: 1px solid var(--ag-border); display: flex; align-items: center; gap: 8px; background: var(--ag-bg-soft) }
.ag-input, .ag-textarea {
  width: 100%; background: var(--ag-bg-soft); color: var(--ag-text); border: 1px solid var(--ag-border);
  border-radius: 8px; padding: 7px 8px; font-size: 12px; font-family: inherit;
}
.ag-textarea { min-height: 74px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, monospace }
.ag-label { font-size: 11px; font-weight: 600; color: var(--ag-text-dim); margin: 6px 0 3px; display: block }
.ag-row { display: flex; gap: 6px; align-items: center }
.ag-empty { font-size: 12px; color: var(--ag-text-dim); padding: 6px 2px }
.ag-stat-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px }
.ag-stat { border: 1px solid var(--ag-border); border-radius: var(--ag-radius-sm); padding: 8px 9px; background: var(--ag-bg-raised) }
.ag-stat b { display: block; font-size: 17px; font-weight: 700 }
.ag-stat span { font-size: 10.5px; color: var(--ag-text-dim); text-transform: uppercase; letter-spacing: .4px }

.ag-toasts { position: fixed; right: 18px; top: 18px; z-index: 2147483001; display: flex; flex-direction: column; gap: 9px; width: 372px; max-width: calc(100vw - 32px) }
.ag-toast {
  background: var(--ag-bg); color: var(--ag-text); border: 1px solid var(--ag-border);
  border-left: 3px solid var(--ag-info); border-radius: var(--ag-radius-sm); box-shadow: var(--ag-shadow);
  padding: 10px 11px; animation: ag-in 160ms ease;
}
.ag-toast[data-sev="high"] { border-left-color: var(--ag-fail) }
.ag-toast[data-sev="medium"] { border-left-color: var(--ag-warn) }
.ag-toast[data-sev="low"] { border-left-color: var(--ag-ok) }
.ag-toast h5 { margin: 0 0 3px; font-size: 12.5px; font-weight: 700; display: flex; gap: 6px; align-items: center }
.ag-toast p { margin: 0; font-size: 11.5px; color: var(--ag-text-dim); line-height: 1.45; white-space: pre-wrap; word-break: break-word }
.ag-badge {
  display: inline-flex; align-items: center; gap: 5px; margin-left: 8px; padding: 2px 7px;
  border-radius: 999px; font-size: 10.5px; font-weight: 700; border: 1px solid var(--ag-border);
  background: var(--ag-bg); color: var(--ag-text-dim); cursor: pointer; vertical-align: middle;
}
.ag-badge[data-status="ok"] { color: var(--ag-ok) }
.ag-badge[data-status="warn"] { color: var(--ag-warn) }
.ag-badge[data-status="fail"] { color: var(--ag-fail) }
mark.ag-hl { background: color-mix(in srgb, var(--ag-warn) 45%, transparent); color: inherit; border-radius: 3px; padding: 0 2px }
`;
