/** Text normalization and matching helpers used by every deterministic engine. */

/** Lowercase, strip diacritics, collapse whitespace. */
export function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Normalized form used for equality checks of fact values. */
export function normalizeValue(value: string): string {
  return normalize(value)
    .replace(/[`"'“”‘’]/g, "")
    .replace(/\s*([=:;,])\s*/g, "$1")
    .replace(/\s*-\s*/g, "-");
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Word-boundary regex for a term, tolerant of spaces vs hyphens/underscores. */
export function termRegex(term: string, flags = "gi"): RegExp {
  const parts = normalize(term)
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map(escapeRegExp);
  if (parts.length === 0) return /(?!)/g;
  const body = parts.join("[\\s_-]+");
  return new RegExp(`(?<![\\w-])${body}(?![\\w-])`, flags);
}

export function containsTerm(haystack: string, term: string): boolean {
  return termRegex(term, "i").test(haystack);
}

export function countMatches(haystack: string, term: string): number {
  const re = termRegex(term, "gi");
  let n = 0;
  while (re.exec(haystack) !== null) {
    n++;
    if (re.lastIndex === 0) break;
  }
  return n;
}

/** Split into sentences while keeping offsets so evidence can be quoted. */
export interface Sentence {
  text: string;
  index: number;
  offset: number;
}

/**
 * Abbreviations that end with a period but do not end a sentence.
 * Kept short and explicit so the splitter stays predictable.
 */
const ABBREVIATIONS = /\b(?:e\.g|i\.e|etc|vs|dr|mr|mrs|ms|prof|approx|fig|no|al|inc|ltd|dept|est|min|max|sec|hr|vol)$/;

/**
 * True when position `i` ends a sentence.
 *
 * A period only ends a sentence when whitespace (or the end of the text) follows
 * it, so decimals (“6.21”), domains (“example.com”), file names (“main.ts”) and
 * i.e./e.g. stay inside their sentence. This matters because every verifier quotes
 * sentences as evidence and a mis-split hides real content from the checkers.
 */
function isSentenceBoundary(text: string, i: number): boolean {
  const ch = text[i];
  if (ch === "\n") return true;
  if (ch !== "." && ch !== "!" && ch !== "?") return false;
  const next = text[i + 1];
  if (next === undefined) return true;
  if (!/\s/.test(next)) return false;
  const before = text.slice(Math.max(0, i - 6), i + 1).toLowerCase();
  if (ABBREVIATIONS.test(before)) return false;
  return true;
}

export function splitSentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  const push = (chunk: string, offset: number) => {
    const leading = chunk.length - chunk.replace(/^\s+/, "").length;
    const trimmed = chunk.trim();
    if (trimmed.length === 0) return;
    out.push({ text: trimmed, index: out.length, offset: offset + leading });
  };

  let start = 0;
  let i = 0;
  while (i < text.length) {
    if (!isSentenceBoundary(text, i)) {
      i++;
      continue;
    }
    push(text.slice(start, i + 1), start);
    let j = i + 1;
    while (j < text.length && /\s/.test(text[j])) j++;
    start = j;
    i = j;
  }
  push(text.slice(start), start);
  return out;
}

export function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

export function wordCount(text: string): number {
  const m = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return m ? m.length : 0;
}

export function hasWordBoundary(haystack: string, needle: string): boolean {
  return termRegex(needle, "i").test(haystack);
}

/** Content words (drop stopwords) used for cheap deterministic relevance. */
const STOPWORDS = new Set(
  `a an and are as at be by for from has have how i if in into is it its me my no not of on or our so
   that the their them then there these they this to too up us was we were what when where which who why
   will with you your yours do does did done can could should would may might must about above after again
   against all am any because been before being below between both but during each few he her here him his
   more most other over same some such than those through under until very while also than via per e.g ie`
    .split(/\s+/)
    .filter(Boolean),
);

export function contentWords(text: string): string[] {
  const words = (normalize(text).match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) ?? []).map((w) =>
    w.replace(/[.+-]+$/, ""),
  );
  const out: string[] = [];
  for (const w of words) {
    if (w.length < 2) continue;
    if (STOPWORDS.has(w)) continue;
    out.push(w);
  }
  return out;
}

export function uniqueContentWords(text: string): string[] {
  return Array.from(new Set(contentWords(text)));
}

/**
 * True when `candidate` is (essentially) the text the user just sent, i.e. the user's
 * own turn rather than the AI's answer.
 *
 * Real AI sites render the user's message with the same markdown/typography classes
 * they use for answers (`prose`, `markdown`, message bubbles), so a selector pack can
 * match the user's own bubble. Auditing that text produced a bogus "needs review"
 * verdict on live grok.com; this guard is the deterministic backstop, independent of
 * any one site's markup.
 *
 * Deliberately conservative: short texts are never treated as echoes, and an exact
 * normalized match or a near-identical content-word overlap is required.
 */
export function isPromptEcho(candidate: string, prompt: string): boolean {
  const a = normalize(candidate).replace(/[\s\u00a0]+/g, " ").trim();
  const b = normalize(prompt).replace(/[\s\u00a0]+/g, " ").trim();
  if (a.length < 12 || b.length < 12) return false;
  if (a === b) return true;
  // Length guard first: an answer that merely *quotes* the prompt (and then actually
  // answers it) must not be mistaken for the echo. Only comparable lengths qualify.
  const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
  if (ratio < 0.8) return false;
  // A site may also wrap or trim the echo ("You said: …", trailing punctuation gone).
  if (a.includes(b) || b.includes(a)) return true;
  // Finally, allow small edits: near-identical content-word overlap.
  return similarity(a, b) >= 0.9;
}

/** Jaccard similarity over content-word sets (0..1). */
export function similarity(a: string, b: string): number {
  const A = new Set(uniqueContentWords(a));
  const B = new Set(uniqueContentWords(b));
  if (A.size === 0 && B.size === 0) return 1;
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

/** Shingles (word n-grams) used for near-duplicate detection. */
export function shingles(text: string, n = 4): Set<string> {
  const words = contentWords(text);
  const out = new Set<string>();
  for (let i = 0; i + n <= words.length; i++) out.add(words.slice(i, i + n).join(" "));
  return out;
}

export function jaccard<T>(a: Set<T>, b: Set<T>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Strip markdown/code noise so detectors see plain prose. */
export function stripCodeFences(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " ");
}

export function stripMarkdownInline(text: string): string {
  return text
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]*)\*\*/g, "$1")
    .replace(/\*([^*]*)\*/g, "$1")
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, "$1");
}
