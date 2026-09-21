/**
 * Shared UI toolkit.
 *
 * Small, dependency-free DOM helpers (no framework) used by the popup, dashboard,
 * settings, welcome and privacy pages. Everything is typed and there is no HTML
 * option at all, so stored or untrusted content can never inject markup.
 */

import type { Settings, ThemeMode } from "../../core/types";
import { call } from "../../utils/messaging";
import { log } from "../../utils/log";

export type Child = Node | string | null | undefined | false;

export interface ElementOptions {
  class?: string;
  text?: string;
  html?: string;
  title?: string;
  id?: string;
  dataset?: Record<string, string>;
  style?: Partial<CSSStyleDeclaration>;
  attrs?: Record<string, string | number | boolean | null>;
  on?: Partial<Record<keyof HTMLElementEventMap, (event: Event) => void>>;
}

/**
 * Element factory used by every extension page. Deliberately offers **no** HTML
 * option: untrusted strings must never be able to reach `innerHTML`. Use `text`
 * (text nodes) or compose children instead.
 */

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, options: ElementOptions = {}, children: Child[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.class) node.className = options.class;
  if (options.text !== undefined) node.textContent = options.text;
  if (options.title) node.title = options.title;
  if (options.id) node.id = options.id;
  if (options.dataset) for (const [key, value] of Object.entries(options.dataset)) node.dataset[key] = value;
  if (options.style) Object.assign(node.style, options.style);
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value === null || value === false) continue;
      node.setAttribute(key, String(value));
    }
  }
  if (options.on) {
    for (const [event, handler] of Object.entries(options.on)) {
      node.addEventListener(event, handler as EventListener);
    }
  }
  append(node, children);
  return node;
}

export function append(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (!child) continue;
    parent.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
}

export function clear(node: Node): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function button(label: string, onClick: () => void, options: { variant?: "primary" | "danger" | "ghost" | "default"; size?: "sm"; title?: string } = {}): HTMLButtonElement {
  const cls = ["btn"];
  if (options.variant && options.variant !== "default") cls.push(options.variant);
  if (options.size === "sm") cls.push("sm");
  const node = h("button", {
    class: cls.join(" "),
    text: label,
    ...(options.title ? { title: options.title } : {}),
    on: { click: () => onClick() },
  });
  node.type = "button";
  return node;
}

export function chip(label: string, kind: "ok" | "warn" | "fail" | "info" | "muted" = "muted"): HTMLElement {
  return h("span", { class: `chip ${kind}`, text: label });
}

export function statusChip(status: "ok" | "warn" | "fail" | "info" | "unavailable"): HTMLElement {
  const map: Record<string, { label: string; kind: "ok" | "warn" | "fail" | "info" | "muted" }> = {
    ok: { label: "OK", kind: "ok" },
    warn: { label: "Review", kind: "warn" },
    fail: { label: "Attention", kind: "fail" },
    info: { label: "Info", kind: "info" },
    unavailable: { label: "Not available", kind: "muted" },
  };
  const entry = map[status] ?? map.info;
  return chip(entry.label, entry.kind);
}

export function statCard(value: string | number, label: string, hint?: string): HTMLElement {
  return h("div", { class: "stat" }, [
    h("b", { text: String(value) }),
    h("span", { text: label }),
    hint ? h("small", { text: hint }) : null,
  ]);
}

export function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  return h("label", { class: "field" }, [h("span", { text: label }), input, hint ? h("small", { text: hint }) : null]);
}

export function toggle(label: string, description: string, checked: boolean, onChange: (value: boolean) => void): HTMLElement {
  const input = h("input", { attrs: { type: "checkbox", ...(checked ? { checked: "checked" } : {}) } });
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  return h("div", { class: "toggle" }, [
    h("div", { class: "grow" }, [h("p", { text: label }), h("small", { text: description })]),
    h("label", { class: "switch" }, [input, h("span")]),
  ]);
}

export function textInput(placeholder: string, value = "", options: { type?: string } = {}): HTMLInputElement {
  const input = h("input", { attrs: { type: options.type ?? "text", placeholder } });
  input.value = value;
  return input;
}

export function textarea(placeholder: string, value = ""): HTMLTextAreaElement {
  const node = h("textarea", { attrs: { placeholder } });
  node.value = value;
  return node;
}

export function select<T extends string>(options: Array<{ value: T; label: string }>, value: T): HTMLSelectElement {
  const node = h("select");
  for (const option of options) {
    const el = h("option", { text: option.label });
    el.value = option.value;
    node.appendChild(el);
  }
  node.value = value;
  return node;
}

export function confirmDialog(title: string, body: string, confirmLabel: string): Promise<boolean> {
  return new Promise((resolve) => {
    const close = (result: boolean) => {
      backdrop.remove();
      resolve(result);
    };
    const backdrop = h("div", { class: "modal-backdrop", on: { click: (event) => { if (event.target === backdrop) close(false); } } }, [
      h("div", { class: "modal" }, [
        h("h3", { text: title }),
        h("p", { text: body }),
        h("div", { class: "row", style: { justifyContent: "flex-end" } }, [
          button("Cancel", () => close(false)),
          button(confirmLabel, () => close(true), { variant: "danger" }),
        ]),
      ]),
    ]);
    document.body.appendChild(backdrop);
  });
}

/* --------------------------------- toasts --------------------------------- */

let toastHost: HTMLElement | null = null;

export function toast(message: string, kind: "ok" | "fail" | "info" = "info", timeoutMs = 5000): void {
  if (!toastHost) {
    toastHost = h("div", { class: "toast-host" });
    document.body.appendChild(toastHost);
  }
  const node = h("div", { class: `toast ${kind === "ok" ? "ok" : kind === "fail" ? "fail" : ""}` }, [h("div", { text: message })]);
  toastHost.appendChild(node);
  setTimeout(() => node.remove(), timeoutMs);
}

/* --------------------------------- theme ---------------------------------- */

export function applyTheme(theme: ThemeMode, reduceMotion = false): void {
  const resolve = (): "dark" | "light" => {
    if (theme === "dark" || theme === "light") return theme;
    return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  };
  document.documentElement.dataset.theme = resolve();
  if (reduceMotion) document.documentElement.dataset.motion = "reduced";
  if (theme === "system") {
    const media = window.matchMedia?.("(prefers-color-scheme: light)");
    media?.addEventListener?.("change", () => {
      document.documentElement.dataset.theme = resolve();
    });
  }
}

export async function loadSettings(): Promise<Settings | null> {
  try {
    return await call("settings.get", undefined);
  } catch (err) {
    log.warn("could not load settings", err);
    return null;
  }
}

export function pageHeader(title: string, subtitle: string, actions: HTMLElement[] = []): HTMLElement {
  return h("div", { class: "row between wrap", style: { gap: "12px", marginBottom: "14px" } }, [
    h("div", { class: "grow" }, [h("h1", { text: title }), h("p", { style: { margin: "0" }, text: subtitle })]),
    h("div", { class: "row wrap" }, actions),
  ]);
}

export function relativeTime(ts: number, now = Date.now()): string {
  const diff = now - ts;
  const abs = Math.abs(diff);
  const units: Array<[number, string]> = [
    [60_000, "second"],
    [3_600_000, "minute"],
    [86_400_000, "hour"],
    [604_800_000, "day"],
  ];
  if (abs < 45_000) return diff >= 0 ? "just now" : "soon";
  for (let i = 0; i < units.length; i++) {
    const [limit, name] = units[i];
    if (abs < limit) {
      const divisor = i === 0 ? 1000 : units[i - 1][0];
      const value = Math.round(abs / divisor);
      return diff >= 0 ? `${value} ${name}${value === 1 ? "" : "s"} ago` : `in ${value} ${name}${value === 1 ? "" : "s"}`;
    }
  }
  const days = Math.round(abs / 86_400_000);
  return diff >= 0 ? `${days} days ago` : `in ${days} days`;
}

export function formatDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatDay(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { dateStyle: "medium" });
}

/** Ask the browser for host permission for an origin (needs a user gesture). */
export async function requestOriginPermission(origin: string): Promise<boolean> {
  const chromeApi = globalThis.chrome;
  if (!chromeApi?.permissions) return false;
  try {
    return await chromeApi.permissions.request({ origins: [origin.endsWith("/*") ? origin : `${origin}/*`] });
  } catch {
    return false;
  }
}

export async function hasOriginPermission(origin: string): Promise<boolean> {
  const chromeApi = globalThis.chrome;
  if (!chromeApi?.permissions) return false;
  try {
    return await chromeApi.permissions.contains({ origins: [origin.endsWith("/*") ? `${origin.replace(/\/$/, "")}/*` : `${origin}/*`] });
  } catch {
    return false;
  }
}

export function originPattern(origin: string): string {
  return origin.endsWith("/*") ? origin : `${origin.replace(/\/$/, "")}/*`;
}
