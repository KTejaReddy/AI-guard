/**
 * Citation verification.
 *
 * Network work is injected as a `CitationFetcher` so the logic stays testable and
 * so the caller (the background service worker) controls permissions, timeouts and
 * rate limits. The output distinguishes "the source exists" from "the source
 * appears relevant to the claim" — never "the claim is proven".
 */

import { contentWords, uniqueContentWords } from "../../utils/text";
import { domainOf, type Citation } from "./extract";

export type SourceStatus =
  | "SOURCE_EXISTS"
  | "SOURCE_UNREACHABLE"
  | "HTTP_ERROR"
  | "BLOCKED"
  | "MALFORMED"
  | "REDIRECTED"
  | "NOT_CHECKED";

export type SupportStatus = "SUPPORT_UNCLEAR" | "SOME_TERMS_MATCH" | "NO_RELEVANT_TERMS" | "NOT_CHECKED";

export interface FetchedPage {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  contentType: string;
  title: string | null;
  /** Visible-ish text, trimmed by the fetcher. */
  text: string;
  /** Bytes read (for transparency). */
  bytes: number;
  /** Publication year found by the fetcher (optional). */
  publishedYear?: number | null;
  error?: string;
  blockedReason?: string;
}

export type CitationFetcher = (url: string, timeoutMs: number) => Promise<FetchedPage>;

export interface CitationCheck {
  id: string;
  url: string;
  domain: string | null;
  status: SourceStatus;
  support: SupportStatus;
  httpStatus: number | null;
  finalUrl: string | null;
  redirected: boolean;
  title: string | null;
  publishedYear: number | null;
  /** Share of claim content words found on the page (0..1). */
  termOverlap: number;
  matchedTerms: string[];
  missingTerms: string[];
  /** Honest, non-inflated summary line. */
  message: string;
  detail: string;
  why: string;
  severity: "low" | "medium" | "high";
}

const STOP_FOR_CLAIM = new Set([
  "this", "that", "these", "those", "there", "their", "which", "while", "about", "would", "could",
  "should", "being", "other", "using", "used", "also", "more", "most", "than", "then", "they", "them",
  "have", "has", "had", "will", "with", "from", "into", "your", "you", "and", "for", "the", "are",
]);

export function claimTerms(claimSentence: string, extra: string[] = []): string[] {
  // URLs inside the sentence are location markers, not claim content: without
  // this strip, "https" and the cited domain itself would be counted as terms
  // and systematically dilute (or fake) the overlap score.
  const withoutUrls = claimSentence.replace(/\b\w+:\/\/[^\s)]+/g, " ");
  const properNouns = withoutUrls.match(/\b[A-Z][A-Za-z0-9-]{2,}\b/g) ?? [];
  const important = new Set([...extra, ...properNouns, ...extra.flatMap(() => [])]);
  const words = uniqueContentWords(withoutUrls).filter(
    (w) => w.length > 3 && !STOP_FOR_CLAIM.has(w) && !/^\d+$/.test(w),
  );
  const scored = words
    .map((w) => ({ w, weight: important.has(w) ? 2 : 1 }))
    .sort((a, b) => b.weight - a.weight || b.w.length - a.w.length)
    .slice(0, 12)
    .map((x) => x.w);
  return scored;
}

const MONTH_RE =
  /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b|(?:19|20)\d{2}/gi;

/** Best-effort publication year from a page body / metadata. */
export function extractPublishedYear(html: string): number | null {
  const meta = /(?:article:published_time|datePublished|pubdate|date-modified|og:updated_time)[^\d]{0,40}((?:19|20)\d{2})/i.exec(html);
  if (meta) return Number(meta[1]);
  const time = /<time[^>]*datetime=["']((?:19|20)\d{2})/i.exec(html);
  if (time) return Number(time[1]);
  const copyright = /©[^\d]{0,20}((?:19|20)\d{2})/i.exec(html);
  if (copyright) return Number(copyright[1]);
  const years = (html.match(MONTH_RE) ?? []).filter((y) => /^(?:19|20)\d{2}$/.test(y)).map(Number);
  if (years.length === 0) return null;
  const plausible = years.filter((y) => y > 1990 && y <= new Date().getFullYear() + 1);
  if (plausible.length === 0) return null;
  // A page can mention many years (footers, errata links, cross-references).
  // The document's own year is the densest cluster of mentions — not the max.
  // Median (rounded down) is robust against a few outlier links.
  const sorted = [...plausible].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Minimal recall widening: plural → singular stem for substring matching. */
function stem(term: string): string {
  return term.length > 4 && term.endsWith("s") ? term.slice(0, -1) : term;
}

function titleMatchesClaim(title: string | null, terms: string[]): number {
  if (!title) return 0;
  const words = new Set(contentWords(title).map(stem));
  return terms.filter((t) => words.has(stem(t))).length;
}

/** Verify one citation. */
export async function verifyCitation(
  citation: Citation,
  fetcher: CitationFetcher,
  options: { timeoutMs?: number; pageTextLimit?: number } = {},
): Promise<CitationCheck> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const terms = claimTerms(citation.claimSentence, citation.label ? [citation.label] : []);

  const base: CitationCheck = {
    id: citation.id,
    url: citation.url ?? citation.raw,
    domain: citation.url ? domainOf(citation.url) : null,
    status: "NOT_CHECKED",
    support: "NOT_CHECKED",
    httpStatus: null,
    finalUrl: null,
    redirected: false,
    title: null,
    publishedYear: null,
    termOverlap: 0,
    matchedTerms: [],
    missingTerms: terms,
    message: "",
    detail: "",
    severity: "low",
    why: "",
  };

  if (!citation.url) {
    return {
      ...base,
      message:
        citation.kind === "author-year" || citation.kind === "numbered-reference"
          ? "Citation has no link, so AI Guard cannot check that it exists. Only the textual form was inspected."
          : "No URL available for this citation.",
      status: citation.malformed.length > 0 ? "MALFORMED" : "NOT_CHECKED",
      support: "NOT_CHECKED",
      severity: citation.malformed.length > 0 ? "medium" : "low",
      why:
        "Author-year and numbered references can only be validated if a matching link or DOI exists in the text. " +
        "AI Guard does not search the web for them and does not guess.",
    };
  }

  if (citation.malformed.length > 0) {
    return {
      ...base,
      status: "MALFORMED",
      support: "NOT_CHECKED",
      message: `Malformed citation: ${citation.malformed.join("; ")}.`,
      severity: "high",
      why: "The URL failed structural validation before any network request was made.",
    };
  }

  let page: FetchedPage;
  try {
    page = await fetcher(citation.url, timeoutMs);
  } catch (err) {
    return {
      ...base,
      status: "SOURCE_UNREACHABLE",
      message: `Source unreachable: ${citation.url} could not be loaded (${err instanceof Error ? err.message : String(err)}).`,
      severity: "high",
      why: "The request failed entirely — DNS error, TLS error, timeout or the host refused the connection.",
    };
  }

  if (page.blockedReason) {
    return {
      ...base,
      status: "BLOCKED",
      httpStatus: page.status || null,
      finalUrl: page.finalUrl || null,
      message: `Not checked: ${citation.url} was not fetched because ${page.blockedReason}.`,
      severity: "low",
      why: "Citation checks only run against public http(s) pages and never against local or private addresses.",
    };
  }

  const redirected = page.finalUrl !== page.requestedUrl && page.finalUrl.length > 0;
  const support = scoreAgainst(page, terms, citation.claimSentence);

  if (!page.ok) {
    return {
      ...base,
      status: page.status === 0 ? "SOURCE_UNREACHABLE" : "HTTP_ERROR",
      httpStatus: page.status || null,
      finalUrl: page.finalUrl || null,
      redirected,
      title: page.title,
      publishedYear: page.publishedYear ?? extractPublishedYear(page.text),
      termOverlap: support.overlap,
      matchedTerms: support.matched,
      missingTerms: support.missing,
      message:
        page.status === 0
          ? `Source unreachable: ${citation.url}${page.error ? ` (${page.error})` : ""}.`
          : `Source responded with HTTP ${page.status} — the page may be removed or require a login.`,
      severity: page.status >= 400 && page.status < 500 ? "high" : "medium",
      why: "The URL resolved but did not return a successful response, so the citation cannot be confirmed to exist in the form given.",
    };
  }

  // Report the actual counts — never claim "no terms found" when some matched.
  const message =
    support.label === "SOME_TERMS_MATCH"
      ? `✓ Source reachable — some claim terms appear on the page (${support.matched.length}/${terms.length}); support unclear.`
      : support.matched.length > 0
        ? `✓ Source reachable — only ${support.matched.length}/${terms.length} claim terms appear on the page, so support is unclear.`
        : `✓ Source reachable — but no claim terms were found in the extracted text, so support is unclear.`;

  return {
    ...base,
    status: redirected ? "REDIRECTED" : "SOURCE_EXISTS",
    support: support.label,
    httpStatus: page.status,
    finalUrl: page.finalUrl || citation.url,
    redirected,
    title: page.title,
    publishedYear: extractPublishedYear(page.text),
    termOverlap: support.overlap,
    matchedTerms: support.matched,
    missingTerms: support.missing,
    message,
    detail: `SOURCES EXISTENCE: confirmed. CLAIM SUPPORT: ${
      support.label === "SOME_TERMS_MATCH" ? "unclear (keyword overlap only)" : "not established"
    }. Title: ${page.title ? page.title.slice(0, 120) : "(no <title>)"}`,
    severity: support.label === "SOME_TERMS_MATCH" ? "low" : "medium",
    why:
      "AI Guard downloaded the page and compared the claim's significant words with the extracted text. " +
      "Keyword overlap is NOT proof: a page can mention the same words and still contradict the claim. " +
      "Reachability is factual; support is deliberately labelled unclear unless the wording is very close.",
  };
}

function scoreAgainst(
  page: FetchedPage,
  terms: string[],
  claimSentence: string,
): { overlap: number; matched: string[]; missing: string[]; label: SupportStatus } {
  if (terms.length === 0) return { overlap: 0, matched: [], missing: [], label: "SUPPORT_UNCLEAR" };
  const haystack = `${page.title ?? ""}\n${page.text}`.toLowerCase();
  // A term matches when it (or its singular stem) appears as a substring.
  const matched = terms.filter((t) => {
    const lower = t.toLowerCase();
    return haystack.includes(lower) || (stem(lower) !== lower && haystack.includes(stem(lower)));
  });
  const missing = terms.filter((t) => !matched.includes(t));
  const overlap = matched.length / terms.length;
  const titleHits = titleMatchesClaim(page.title, terms);
  // Exact phrase match of a distinctive chunk of the claim is the strongest signal available.
  const phrase = claimSentence
    .toLowerCase()
    .replace(/\b\w+:\/\/[^\s)]+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 4)
    .slice(0, 6)
    .join(" ");
  const phraseHit = phrase.length > 12 && haystack.includes(phrase);
  if (phraseHit || (overlap >= 0.6 && titleHits >= 1) || (overlap >= 0.5 && titleHits >= 2) || overlap >= 0.75) {
    return { overlap, matched, missing, label: "SOME_TERMS_MATCH" };
  }
  if (overlap === 0) return { overlap, matched, missing, label: "NO_RELEVANT_TERMS" };
  return { overlap, matched, missing, label: "SUPPORT_UNCLEAR" };
}
