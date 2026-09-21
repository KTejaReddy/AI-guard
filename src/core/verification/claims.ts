/**
 * Claim detection.
 *
 * Marks likely factual statements using lexical features (numbers, dates, URLs,
 * named entities, citation markers, assertive verbs) and hedging markers. A
 * statement is only labelled "likely claim" when it carries at least one concrete,
 * checkable signal — AI Guard never claims every sentence is a factual claim.
 */

import { splitSentences, termRegex } from "../../utils/text";
import { parseNumbers } from "../../utils/numbers";

export type ClaimKind = "CLAIM" | "NUMBER" | "DATE" | "URL" | "CITATION" | "ENTITY" | "PERCENT" | "UNIT";

export interface Claim {
  id: string;
  kind: ClaimKind;
  sentence: string;
  /** All kinds detected inside this sentence. */
  kinds: ClaimKind[];
  /** 0..3 deterministic signal score. */
  score: number;
  /** True when the sentence carries hedging words ("may", "approximately", …). */
  hedged: boolean;
  /** True when the sentence attributes the statement ("according to …"). */
  attributed: boolean;
  /** Extracted checkable values. */
  numbers: Array<{ raw: string; value: number; unit?: string }>;
  dates: string[];
  urls: string[];
  entities: string[];
  /** "likely-claim" requires score >= 2. */
  classification: "likely-claim" | "statement";
  label: string;
}

const DATE_PATTERNS: RegExp[] = [
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/g,
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b/gi,
  /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+\d{4}\b/gi,
  // Years: any 4-digit year from 1000–2999, so older historical dates count too.
  /\b(?:1[0-9]{3}|2\d{3})\b/g,
  /\bQ[1-4]\s+(?:1[0-9]{3}|2\d{3})\b/g,
];

const URL_RE = /\bhttps?:\/\/[^\s)\]}>"']+/gi;

/**
 * Citation markers only. Attribution phrases ("according to", "per") are handled
 * by ATTRIBUTION_RE: counting them as citations would double-count the same
 * sentence and inflate the signal score.
 */
const CITATION_RES: RegExp[] = [
  /\[\d{1,3}\]/g,
  /\(\s*[A-Z][A-Za-z-]+(?:\s+(?:et\s+al\.?|&|and)\s+[A-Z][A-Za-z-]+)?,?\s*(?:1[0-9]{3}|2\d{3})[a-z]?\s*\)/g,
  /\bdoi:\s*10\.\d{4,9}\/[^\s]+/gi,
  /\b(?:retrieved from|cited in|available at)\b/gi,
  /\bISBN[\s:-]*\d[\d\s-]{8,}/gi,
];

const ENTITY_RE = /\b([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){0,3})\b/g;

const STOP_ENTITY = new Set([
  "The", "This", "That", "These", "Those", "Here", "There", "It", "If", "In", "On", "For", "And",
  "But", "Note", "However", "Yes", "No", "AI", "You", "Your", "I", "We", "They", "Also", "First",
  "Second", "Third", "Step", "Usage", "Example", "Summary", "Then", "So", "Because", "When", "While",
  "Before", "After", "Finally", "Now", "Next", "Install", "Run", "Use", "Note", "Warning",
]);

const HEDGE_RE =
  /\b(?:may|might|could|possibly|perhaps|likely|apparently|reportedly|roughly|approximately|about|around|estimated|seems|appears|some say|generally|typically|often|usually|in most cases)\b/i;

const ATTRIBUTION_RE =
  /\b(?:according to|per|as reported by|based on|source:|cited|states that|claims that|research(?:ers)? (?:suggest|found|show))\b/i;

const ASSERTIVE_RE =
  /\b(?:is|are|was|were|has|have|had|will|can|does|do|means|equals|costs|requires|supports|contains|released|published|founded|invented|discovered|increased|decreased|won|lost|became|ranks?|holds?)\b/i;

function collect(text: string, patterns: RegExp[]): string[] {
  const out: string[] = [];
  for (const p of patterns) {
    const re = new RegExp(p.source, p.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      out.push(m[0]);
      if (m.index === re.lastIndex) re.lastIndex++;
      if (out.length > 40) break;
    }
  }
  return out;
}

/**
 * Weight of each signal kind.
 *
 * CLAIM has weight 0 on purpose: "the sentence is assertive" is not evidence that
 * it states a fact, so a chatty sentence like "Sure, I can help with that" can
 * never reach the "likely claim" threshold on its own.
 */
const KIND_WEIGHT: Record<ClaimKind, number> = {
  URL: 2,
  CITATION: 2,
  // A percentage is a concrete, checkable quantity, so on its own it already
  // crosses the "likely claim" threshold ("Latency dropped by 42%" is a claim).
  PERCENT: 2,
  DATE: 1,
  NUMBER: 1,
  UNIT: 1,
  ENTITY: 1,
  CLAIM: 0,
};

/** Detect likely factual claims inside a response. */
export function detectClaims(text: string): Claim[] {
  const out: Claim[] = [];
  const sentences = splitSentences(text);
  let index = 0;
  for (const sentence of sentences) {
    const s = sentence.text;
    if (s.trim().length < 12) {
      index++;
      continue;
    }
    const numbers = parseNumbers(s);
    const dates = collect(s, DATE_PATTERNS);
    const urls = Array.from(new Set(collect(s, [URL_RE])));
    const citations = collect(s, CITATION_RES);
    const entities = extractEntities(s, urls);

    const kinds = new Set<ClaimKind>();
    if (numbers.length > 0) kinds.add(numbers.some((n) => n.percent) ? "PERCENT" : "NUMBER");
    if (numbers.some((n) => n.unit)) kinds.add("UNIT");
    if (dates.length > 0) kinds.add("DATE");
    if (urls.length > 0) kinds.add("URL");
    if (citations.length > 0) kinds.add("CITATION");
    if (entities.length > 0) kinds.add("ENTITY");

    const hedged = HEDGE_RE.test(s);
    const attributed = ATTRIBUTION_RE.test(s);
    const assertive = ASSERTIVE_RE.test(s);
    let score = 0;
    for (const k of kinds) score += KIND_WEIGHT[k];
    // Assertion/attribution only amplify an existing signal; they never create one.
    if (score > 0 && assertive) score += 1;
    if (score > 0 && attributed) score += 1;
    if (hedged) score -= 1;
    score = Math.max(0, Math.min(3, score));
    if (kinds.size === 0) kinds.add("CLAIM");
    else if (assertive || attributed) kinds.add("CLAIM");

    const classification: Claim["classification"] = score >= 2 ? "likely-claim" : "statement";
    if (classification === "likely-claim") {
      out.push({
        id: `claim_${index}`,
        kind: pickPrimaryKind(kinds),
        sentence: s.trim(),
        kinds: Array.from(kinds),
        score,
        hedged,
        attributed,
        numbers: numbers.map((n) => ({ raw: n.raw, value: n.value, ...(n.unit ? { unit: n.unit } : {}) })),
        dates,
        urls,
        entities,
        classification,
        label: buildLabel(Array.from(kinds), hedged, attributed),
      });
    }
    index++;
  }
  return out;
}

/**
 * Named entities worth treating as a factual signal.
 *
 * A single capitalised word at the start of a sentence is usually just
 * capitalisation ("Sure, I can help with that"), so those are ignored; multi-word
 * proper nouns and any non-initial capitalised word are kept.
 */
function extractEntities(sentence: string, urls: string[]): string[] {
  const out: string[] = [];
  const re = new RegExp(ENTITY_RE.source, ENTITY_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(sentence)) !== null) {
    const words = m[1].split(/\s+/).filter((w) => !STOP_ENTITY.has(w));
    if (words.length === 0) continue;
    const value = words.join(" ");
    if (urls.some((u) => u.includes(value))) continue;
    const atStart = m.index === 0;
    if (atStart && words.length === 1) continue;
    out.push(value);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return Array.from(new Set(out));
}

function pickPrimaryKind(kinds: Set<ClaimKind>): ClaimKind {
  const order: ClaimKind[] = ["URL", "CITATION", "DATE", "PERCENT", "NUMBER", "UNIT", "ENTITY", "CLAIM"];
  for (const k of order) if (kinds.has(k)) return k;
  return "CLAIM";
}

function buildLabel(kinds: ClaimKind[], hedged: boolean, attributed: boolean): string {
  const parts = kinds.join("+");
  const suffix = [hedged ? "hedged" : "", attributed ? "attributed" : ""].filter(Boolean).join(", ");
  return suffix ? `${parts} (${suffix})` : parts;
}

/** Count occurrences of a subject term (used for statistics panels). */
export function countSubjectMentions(text: string, term: string): number {
  const re = termRegex(term, "gi");
  let n = 0;
  while (re.exec(text) !== null) n++;
  return n;
}
