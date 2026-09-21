/**
 * Citation fetcher.
 *
 * Runs in the service worker. Only http(s) URLs are fetched, private/loopback
 * addresses are refused, responses are capped in size and time, and permission is
 * checked first. Nothing about the user is attached to the request: no cookies are
 * sent (credentials are omitted) and no referrer is set.
 */

import type { CitationFetcher, FetchedPage } from "../core/citations/verify";

const MAX_BYTES = 400_000;

/** Hosts we refuse to touch (SSRF-ish protection). */
const BLOCKED_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^0\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^\[?::1\]?$/,
  /\.local$/i,
  /\.internal$/i,
  /\.home\.arpa$/i,
  /^metadata\.google\.internal$/i,
  /^169\.254\.169\.254$/,
];

export function blockedReasonFor(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "the URL could not be parsed";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return `the protocol “${parsed.protocol}” is not http(s)`;
  }
  if (BLOCKED_HOST_PATTERNS.some((pattern) => pattern.test(parsed.hostname))) {
    return "the address is local or private";
  }
  return null;
}

/** Cheap deterministic HTML → text extraction (no DOM in the service worker). */
export function extractReadableText(html: string): { title: string | null; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeEntities(titleMatch[1]).trim() : null;
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const stripped = withoutScripts
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return { title, text: decodeEntities(stripped).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() };
}

export function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCharCode(Number(code)));
}

async function readCapped(response: Response, maxBytes = MAX_BYTES): Promise<{ body: string; bytes: number }> {
  const body = response.body;
  if (!body) {
    const text = await response.text();
    return { body: text.slice(0, maxBytes), bytes: Math.min(text.length, maxBytes) };
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let out = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value?.byteLength ?? 0;
      out += decoder.decode(value ?? new Uint8Array(), { stream: true });
      if (received >= maxBytes) {
        await reader.cancel();
        break;
      }
    }
  } catch {
    /* partial body is fine for keyword comparison */
  }
  out += decoder.decode();
  return { body: out, bytes: received };
}

export interface FetcherDeps {
  /** Checks host permission for a URL (optional_host_permissions). */
  hasPermission: (url: string) => Promise<boolean>;
  fetchImpl?: typeof fetch;
}

/** Build the CitationFetcher used by the citation verifier. */
export function createFetcher(deps: FetcherDeps): CitationFetcher {
  const doFetch = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  return async (url: string, timeoutMs: number): Promise<FetchedPage> => {
    const blocked = blockedReasonFor(url);
    if (blocked) {
      return {
        requestedUrl: url,
        finalUrl: url,
        status: 0,
        ok: false,
        contentType: "",
        title: null,
        text: "",
        bytes: 0,
        blockedReason: blocked,
      };
    }
    const permitted = await deps.hasPermission(url);
    if (!permitted) {
      return {
        requestedUrl: url,
        finalUrl: url,
        status: 0,
        ok: false,
        contentType: "",
        title: null,
        text: "",
        bytes: 0,
        blockedReason: "AI Guard does not have host permission for this domain yet (enable “check sources” for it)",
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(url, {
        method: "GET",
        redirect: "follow",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
        headers: { Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5" },
      });
      const contentType = response.headers.get("content-type") ?? "";
      const { body, bytes } = await readCapped(response);
      const readable = contentType.includes("text/html") ? extractReadableText(body) : { title: null, text: body };
      return {
        requestedUrl: url,
        finalUrl: response.url || url,
        status: response.status,
        ok: response.ok,
        contentType,
        title: readable.title,
        text: readable.text.slice(0, 200_000),
        bytes,
      };
    } finally {
      clearTimeout(timer);
    }
  };
}
