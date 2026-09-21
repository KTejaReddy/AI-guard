/**
 * Citation extraction.
 *
 * Deterministic parsing of Markdown links, bare URLs, numbered references,
 * author-year citations, DOIs and ISBNs — plus structural validation that does
 * not require any network access.
 */

import { contentWords, splitSentences } from "../../utils/text";

export type CitationKind = "markdown-link" | "bare-url" | "numbered-reference" | "author-year" | "doi" | "isbn";

export interface Citation {
  id: string;
  kind: CitationKind;
  raw: string;
  url: string | null;
  domain: string | null;
  /** Sentence in which the citation appeared. */
  claimSentence: string;
  /** Structural problems found without network access. */
  malformed: string[];
  /** Optional label text from a Markdown link. */
  label: string | null;
  index: number;
}

// Square brackets are handled specially: excluded from the generic class, but allowed
// inside a bracketed IPv6 host. Without this, `http://[::1]:9/` is invisible to
// extraction and a loopback citation would be silently ignored instead of flagged.
const URL_RE = /\bhttps?:\/\/(?:\[[0-9a-fA-F:.]+\]|[^\s<>()[\]{}"'])+/gi;
const MD_LINK_RE = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/g;
const DOI_RE = /\b(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)(10\.\d{4,9}\/[^\s]+)/gi;
const ISBN_RE = /\bISBN(?:-1[03])?:?\s*((?:97[89][-\s]?)?\d[-\s]?\d{2,5}[-\s]?\d{2,7}[-\s]?[\dXx])/gi;
const AUTHOR_YEAR_RE = /\(?\b([A-Z][A-Za-z-]{2,}(?:\s+(?:et\s+al\.?|&|and)\s+[A-Z][A-Za-z-]{2,})?)\s*,\s*((?:19|20)\d{2})[a-z]?\)?/g;
const NUMBERED_RE = /\[(\d{1,3})\]/g;

const KNOWN_BAD_TLDS = new Set(["local", "test", "invalid", "example", "internal", "lan", "corp"]);

/**
 * A sentence that carries no real claim, e.g. "Sources:" or a bare link line.
 * Kept deliberately explicit: only these shapes trigger the walk-back, so a real
 * sentence is never replaced by an unrelated one.
 */
const LEAD_IN_ONLY =
  /^(?:sources?|refs?|references?|links?|urls?|citations?|see|see also|read more|via|from|per|according to|as cited (?:in|by)|available at|published (?:at|on))\s*[:,\-–]?\s*$/i;

function carriesClaim(sentenceWithoutCitation: string): boolean {
  const stripped = sentenceWithoutCitation
    .replace(/[`*_>#[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length === 0) return false;
  if (LEAD_IN_ONLY.test(stripped.replace(/[.:;,\-–]+$/, "").trim())) return false;
  return contentWords(stripped).length >= 3;
}


/** Structural checks that need no network access. */
export function validateUrlShape(url: string): string[] {
  const problems: string[] = [];
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return ["URL cannot be parsed by the browser's URL parser"];
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") problems.push(`Unsupported protocol “${parsed.protocol}”`);
  const host = parsed.hostname;
  if (!host.includes(".")) problems.push("Host has no dot, so it is not a registrable domain");
  const tld = host.split(".").pop() ?? "";
  if (KNOWN_BAD_TLDS.has(tld)) problems.push(`“${tld}” is a reserved/example TLD, so the domain is unreachable`);
  if (/\.(local|internal)$/i.test(host)) problems.push("Local-only hostname");
  if (/\s/.test(url)) problems.push("URL contains whitespace");
  if (/[,;]$/.test(url)) problems.push("URL ends with punctuation that is probably not part of the address");
  if (
    parsed.hostname === "localhost" ||
    /^\d+\.\d+\.\d+\.\d+$/.test(parsed.hostname) ||
    // Bracketed IPv6 literals (e.g. http://[::1]:9/) and bare IPv6 hosts.
    parsed.hostname.startsWith("[") ||
    parsed.hostname.includes(":") ||
    /^localhost$/i.test(parsed.hostname)
  ) {
    problems.push("Points to a local or private address");
  }
  if (url.length > 2000) problems.push("Unusually long URL (truncated links are common)");
  return problems;
}

export function domainOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Extract structured citations from an AI response. */
export function extractCitations(text: string): Citation[] {
  const out: Citation[] = [];
  const sentences = splitSentences(text);
  const claimed = new Set<number>();
  let counter = 0;

  /**
   * The sentence a citation belongs to.
   *
   * Responses very often put a link in its own lead-in sentence ("Source:
   * https://…", "See the docs at https://…"). In that case the *claim* is the
   * previous sentence, so we walk back to the nearest sentence that still has
   * substantive words once the citation text itself is removed.
   */
  const sentenceAt = (index: number, matchText = ""): string => {
    const at = sentences.findIndex((x) => index >= x.offset && index < x.offset + x.text.length);
    if (at < 0) return "";
    const own = sentences[at];
    if (carriesClaim(own.text.replace(matchText, " "))) return own.text.trim();
    for (let i = at - 1; i >= 0; i--) {
      if (carriesClaim(sentences[i].text)) return sentences[i].text.trim();
    }
    return own.text.trim();
  };

  const push = (c: Omit<Citation, "id">) => {
    const id = `cite_${counter++}`;
    const key = `${c.kind}:${c.url ?? c.raw}`;
    if (out.some((x) => `${x.kind}:${x.url ?? x.raw}` === key)) return;
    out.push({ id, ...c });
  };

  // Markdown links first (they claim the most text).
  let m: RegExpExecArray | null;
  const md = new RegExp(MD_LINK_RE.source, MD_LINK_RE.flags);
  while ((m = md.exec(text)) !== null) {
    for (let i = m.index; i < m.index + m[0].length; i++) claimed.add(i);
    push({
      kind: "markdown-link",
      raw: m[0],
      url: m[2],
      domain: domainOf(m[2]),
      claimSentence: sentenceAt(m.index, m[0]),
      malformed: validateUrlShape(m[2]),
      label: m[1],
      index: m.index,
    });
  }

  const bare = new RegExp(URL_RE.source, URL_RE.flags);
  while ((m = bare.exec(text)) !== null) {
    if (claimed.has(m.index)) continue;
    for (let i = m.index; i < m.index + m[0].length; i++) claimed.add(i);
    const url = m[0].replace(/[.,;:]+$/, "");
    push({
      kind: "bare-url",
      raw: m[0],
      url,
      domain: domainOf(url),
      claimSentence: sentenceAt(m.index, m[0]),
      malformed: validateUrlShape(url),
      label: null,
      index: m.index,
    });
  }

  const dois = new RegExp(DOI_RE.source, DOI_RE.flags);
  while ((m = dois.exec(text)) !== null) {
    const doi = m[1];
    push({
      kind: "doi",
      raw: m[0],
      url: `https://doi.org/${doi}`,
      domain: "doi.org",
      claimSentence: sentenceAt(m.index, m[0]),
      malformed: [],
      label: null,
      index: m.index,
    });
  }

  const isbns = new RegExp(ISBN_RE.source, ISBN_RE.flags);
  while ((m = isbns.exec(text)) !== null) {
    const digits = m[1].replace(/[^0-9Xx]/g, "");
    const problems: string[] = [];
    if (digits.length !== 10 && digits.length !== 13) problems.push(`ISBN must have 10 or 13 digits (found ${digits.length})`);
    else if (!isbnChecksumValid(digits)) problems.push("ISBN checksum is invalid");
    push({
      kind: "isbn",
      raw: m[0],
      url: null,
      domain: null,
      claimSentence: sentenceAt(m.index, m[0]),
      malformed: problems,
      label: null,
      index: m.index,
    });
  }

  const authors = new RegExp(AUTHOR_YEAR_RE.source, AUTHOR_YEAR_RE.flags);
  while ((m = authors.exec(text)) !== null) {
    if (claimed.has(m.index)) continue;
    // Require a nearby citation-ish marker to avoid matching prose.
    const around = text.slice(Math.max(0, m.index - 80), m.index + m[0].length + 20).toLowerCase();
    if (!/(according to|source|reference|study|research|report|paper|per |cited|\(see )/.test(around)) continue;
    push({
      kind: "author-year",
      raw: m[0],
      url: null,
      domain: null,
      claimSentence: sentenceAt(m.index),
      malformed: [],
      label: m[1],
      index: m.index,
    });
  }

  const numbered = new RegExp(NUMBERED_RE.source, NUMBERED_RE.flags);
  while ((m = numbered.exec(text)) !== null) {
    if (claimed.has(m.index)) continue;
    push({
      kind: "numbered-reference",
      raw: m[0],
      url: null,
      domain: null,
      claimSentence: sentenceAt(m.index),
      malformed: [],
      label: m[1],
      index: m.index,
    });
  }

  return out.sort((a, b) => a.index - b.index);
}

export function isbnChecksumValid(raw: string): boolean {
  if (raw.length === 10) {
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      const ch = raw[i];
      const value = ch === "X" || ch === "x" ? 10 : Number(ch);
      if (!Number.isFinite(value)) return false;
      sum += value * (10 - i);
    }
    return sum % 11 === 0;
  }
  if (raw.length === 13) {
    let sum = 0;
    for (let i = 0; i < 13; i++) {
      const value = Number(raw[i]);
      if (!Number.isFinite(value)) return false;
      sum += value * (i % 2 === 0 ? 1 : 3);
    }
    return sum % 10 === 0;
  }
  return false;
}

/** Sources that can be probed over the network. */
export function fetchableCitations(citations: Citation[]): Citation[] {
  return citations.filter((c) => c.url !== null && c.malformed.length === 0);
}
