/**
 * Deterministic context-consistency checks.
 *
 * Given the user's stored facts and an AI response, find sentences where the AI
 * makes an assertion about a stored subject and the value differs from the
 * stored value. The output never claims the AI is hallucinating: it reports a
 * "potential conflict" that "needs verification".
 */

import type { Fact, Severity } from "../types";
import { parseNumbers } from "../../utils/numbers";
import { normalize, normalizeValue, splitSentences, termRegex, type Sentence } from "../../utils/text";
import { ALL_VALUES, domainForSubject, type EntityDomain } from "./entities";
import { uid } from "../../utils/util";

export interface SubjectMatch {
  fact: Fact;
  sentence: Sentence;
  subjectTerm: string;
}

export interface ValueCandidate {
  text: string;
  source: "vocabulary" | "number" | "quoted" | "proper-noun";
  index: number;
  asserted: boolean;
  negated: boolean;
}

export type ConflictKind = "stored_value_differs" | "numeric_differs" | "alternative_mentioned";

export interface ContextConflict {
  id: string;
  kind: ConflictKind;
  factId: string;
  factLabel: string;
  factValue: string;
  factProvenance: Fact["provenance"];
  candidate: string;
  subjectTerm: string;
  /** The exact sentence from the AI response. */
  sentence: string;
  severity: Severity;
  /** Neutral wording shown in the UI. */
  message: string;
  comparison: string;
  why: string;
}

export interface ConflictScanResult {
  conflicts: ContextConflict[];
  /** Facts whose subject appeared in the text (used for statistics). */
  matchedFactIds: string[];
  /** Matched facts past their expiration date. */
  staleFacts: Array<{ fact: Fact; ageDays: number }>;
  scannedFacts: number;
}

const ASSERTION_VERBS =
  /\b(?:use|uses|using|used|is|are|was|were|will be|would be|should be|must be|built with|build with|based on|powered by|running on|runs on|deployed (?:on|to|with)|hosted (?:on|in)|written in|implemented in|chosen|choose|recommend|recommends|recommended|suggest|suggests|suggested|switch(?:ed|ing)? to|migrat(?:e|ed|ing|ion) to|go with|going with|pick|picked|adopt|adopts|adopted|let'?s use|i'?d use|should use|have to use|needs? to use|instead of|replace(?:s|d)? with|upgrade(?:d)? to|move(?:d)? to|refactor(?:ed)? to|configure(?:d)? with|store(?:d|s)? in|written using)\b/gi;

const NEGATION_BEFORE =
  /(?:not|no|never|instead of|rather than|avoid|avoids|avoiding|without|unlike|deprecat\w*|replac\w*|migrat\w+ from|switch\w* from|do not use|don'?t use|stop using|drop|dropp\w*)\s+(?:the\s+)?$/i;

const WINDOW_AFTER_VERB = 48;

/** Terms that identify a fact's subject. */
export function subjectTerms(fact: Fact): string[] {
  const terms = new Set<string>();
  const push = (raw: string) => {
    const t = raw.trim();
    if (t.length < 2) return;
    if (/^(it|this|that|them|they|value|the)$/i.test(t)) return;
    terms.add(t);
  };
  push(fact.label);
  if (fact.key && fact.key !== normalize(fact.label)) push(fact.key.replace(/[_-]+/g, " "));
  for (const a of fact.aliases) push(a);
  return Array.from(terms).sort((a, b) => b.length - a.length);
}

/** Find stored facts whose subject is mentioned in the text. */
export function matchFactSubjects(text: string, facts: Fact[]): SubjectMatch[] {
  const sentences = splitSentences(text);
  const out: SubjectMatch[] = [];
  for (const fact of facts) {
    for (const term of subjectTerms(fact)) {
      const re = termRegex(term, "gi");
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const sentence = sentences.find((s) => m!.index >= s.offset && m!.index < s.offset + s.text.length);
        if (sentence) out.push({ fact, sentence, subjectTerm: m[0] });
        if (m.index === re.lastIndex) re.lastIndex++;
        break; // one match per sentence-ish is enough; sentence lookup loop continues below
      }
    }
  }
  // De-duplicate on fact + sentence.
  const seen = new Set<string>();
  return out.filter((m) => {
    const k = `${m.fact.id}|${m.sentence.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function candidateIndexes(sentence: string, pattern: RegExp | string): number[] {
  const re = typeof pattern === "string" ? new RegExp(pattern, "gi") : new RegExp(pattern.source, pattern.flags);
  const out: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(sentence)) !== null) {
    out.push(m.index);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

function isNegated(sentence: string, index: number): boolean {
  const before = sentence.slice(Math.max(0, index - 40), index);
  return NEGATION_BEFORE.test(before);
}

function assertionWindows(sentence: string): Array<[number, number]> {
  const starts = candidateIndexes(sentence, ASSERTION_VERBS);
  return starts.map((s) => [s, s + WINDOW_AFTER_VERB] as [number, number]);
}

function inWindow(index: number, windows: Array<[number, number]>): boolean {
  return windows.some(([a, b]) => index >= a - 6 && index <= b);
}

/** Extract value candidates for a stored fact inside one sentence. */
export function valueCandidates(sentence: string, fact: Fact): ValueCandidate[] {
  const out: ValueCandidate[] = [];
  const windows = assertionWindows(sentence);
  const subjectIdx = (() => {
    for (const term of subjectTerms(fact)) {
      const m = termRegex(term, "i").exec(sentence);
      if (m) return m.index;
    }
    return -1;
  })();
  const push = (text: string, index: number, source: ValueCandidate["source"]) => {
    const cleaned = text.trim().replace(/[.,;:]$/, "");
    if (!cleaned) return;
    if (normalizeValue(cleaned) === normalizeValue(fact.value)) return;
    if (fact.value && normalizeValue(cleaned).includes(normalizeValue(fact.value))) return;
    out.push({
      text: cleaned,
      source,
      index,
      asserted: inWindow(index, windows),
      negated: isNegated(sentence, index),
    });
  };

  const subjectText = `${fact.label} ${fact.key} ${fact.aliases.join(" ")}`;
  const domain: EntityDomain | null = domainForSubject(subjectText);
  const vocabulary = domain ? domain.values : ALL_VALUES;
  for (const value of vocabulary) {
    const re = termRegex(value, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(sentence)) !== null) {
      push(m[0], m.index, "vocabulary");
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }

  for (const num of parseNumbers(sentence)) {
    push(num.raw, num.index, "number");
  }

  const quoted = /"([^"\n]{1,48})"|'([^'\n]{1,48})'|“([^”\n]{1,48})”/g;
  let q: RegExpExecArray | null;
  while ((q = quoted.exec(sentence)) !== null) {
    const value = q[1] ?? q[2] ?? q[3] ?? "";
    push(value, q.index, "quoted");
  }

  const proper = /\b([A-Z][A-Za-z0-9.+#-]*(?:\s+[A-Z][A-Za-z0-9.+#-]*){0,2})\b/g;
  let p: RegExpExecArray | null;
  while ((p = proper.exec(sentence)) !== null) {
    const value = p[1];
    if (!value) continue;
    const isSentenceStart = p.index === 0 || /[.!?]\s*$/.test(sentence.slice(Math.max(0, p.index - 3), p.index));
    if (isSentenceStart) continue;
    if (subjectIdx >= 0 && p.index <= subjectIdx + value.length + 1 && p.index >= subjectIdx - 1) continue;
    if (windows.length === 0 || !inWindow(p.index, windows)) continue;
    push(value, p.index, "proper-noun");
  }

  // Prefer the longest text for overlapping indexes (e.g. "Microsoft SQL Server").
  const sorted = out.sort((a, b) => a.index - b.index || b.text.length - a.text.length);
  const deduped: ValueCandidate[] = [];
  for (const c of sorted) {
    if (deduped.some((d) => d.text.toLowerCase() === c.text.toLowerCase())) continue;
    if (deduped.some((d) => c.index >= d.index && c.index + c.text.length <= d.index + d.text.length)) continue;
    deduped.push(c);
  }
  return deduped;
}

function severityFor(fact: Fact, asserted: boolean): Severity {
  if (!asserted) return "low";
  if (fact.provenance === "AI_GENERATED" || fact.provenance === "WEB_SOURCE") return "medium";
  return "high";
}

const PROVENANCE_HINT: Record<Fact["provenance"], string> = {
  USER_CONFIRMED: "This fact is user confirmed (provenance USER_CONFIRMED), so it takes priority until you change it.",
  USER_UPDATED: "This fact was last changed by you (provenance USER_UPDATED), so it takes priority until you change it again.",
  VERIFIED_SOURCE: "This fact was confirmed against a source you checked (provenance VERIFIED_SOURCE), so it outranks AI-generated claims.",
  DOCUMENT: "This fact came from a stored document (provenance DOCUMENT), so it takes priority until you change it.",
  MANUAL_ENTRY: "This fact was entered manually (provenance MANUAL_ENTRY), so it takes priority until you change it.",
  WEB_SOURCE: "This fact came from a web source (provenance WEB_SOURCE) and is less reliable than a user confirmed fact.",
  AI_GENERATED: "This fact was generated by an AI (provenance AI_GENERATED) and is near the bottom of the trust hierarchy.",
  UNVERIFIED: "This fact is unverified (provenance UNVERIFIED) and has the lowest trust; treat it as a hint, not a truth.",
};

/** Words in a fact's subject that are too generic to identify it on their own. */
const GENERIC_SUBJECT_WORDS = new Set([
  "the", "and", "for", "with", "our", "your", "their", "this", "that", "main", "primary", "current",
  "value", "name", "type", "using", "use", "used", "project", "app", "application", "system",
]);

/** Distinctive single words of a fact's subject ("API port" → api, port). */
export function subjectWords(fact: Fact): string[] {
  const words = new Set<string>();
  for (const term of subjectTerms(fact)) {
    for (const word of normalize(term).split(/[\s_-]+/)) {
      if (word.length < 3) continue;
      if (GENERIC_SUBJECT_WORDS.has(word)) continue;
      words.add(word);
    }
  }
  return Array.from(words);
}

/** Run the full deterministic conflict scan. */
export function scanContext(
  text: string,
  facts: Fact[],
  options: { now?: number; maxConflicts?: number } = {},
): ConflictScanResult {
  const now = options.now ?? Date.now();
  const maxConflicts = options.maxConflicts ?? 15;
  const active = facts.filter((f) => f.status !== "archived");
  const matches = matchFactSubjects(text, active);
  const conflicts: ContextConflict[] = [];
  const matchedFactIds = new Set<string>();

  // A fact is "referenced" when its subject or its value appears, even without the
  // subject word (e.g. an answer that only says “your app uses MySQL”).
  for (const fact of active) {
    if (fact.value.length >= 3 && termRegex(fact.value, "i").test(text)) matchedFactIds.add(fact.id);
  }

  for (const match of matches) {
    matchedFactIds.add(match.fact.id);
    const fact = match.fact;
    if (conflicts.length >= maxConflicts) continue;

    const candidates = valueCandidates(match.sentence.text, fact);
    for (const candidate of candidates) {
      if (candidate.negated) continue;
      const factNumber = Number(fact.value.replace(/[,\s%$]/g, ""));
      const candidateNumber = parseNumbers(candidate.text)[0]?.value;
      const numericBoth = Number.isFinite(factNumber) && candidateNumber !== undefined;
      if (numericBoth && Math.abs(factNumber - candidateNumber) < 1e-9) continue;
      const kind: ConflictKind = candidate.asserted
        ? numericBoth
          ? "numeric_differs"
          : "stored_value_differs"
        : "alternative_mentioned";
      const id = `${fact.id}:${normalizeValue(candidate.text)}`;
      if (conflicts.some((c) => c.id === id)) continue;
      conflicts.push({
        id,
        kind,
        factId: fact.id,
        factLabel: fact.label,
        factValue: fact.value,
        factProvenance: fact.provenance,
        candidate: candidate.text,
        subjectTerm: match.subjectTerm,
        sentence: match.sentence.text,
        severity: severityFor(fact, candidate.asserted),
        message: candidate.asserted
          ? `Stored information differs: the response states “${candidate.text}” for ${fact.label}.`
          : `The response mentions “${candidate.text}” for ${fact.label}, which differs from your stored value.`,
        comparison: fact.value,
        why:
          `AI Guard matched the stored subject “${fact.label}” in this sentence and compared the value your vault holds ` +
          `(“${fact.value}”) with the value written by the AI (“${candidate.text}”). ` +
          `${PROVENANCE_HINT[fact.provenance]} This is a keyword-and-value comparison, not a judgement about correctness — ` +
          `please verify before changing anything.`,
      });
      if (conflicts.length >= maxConflicts) break;
    }
  }

  // Second pass: the answer may never name the subject ("your application uses
  // MongoDB") while still asserting a value from a known domain. In that case a
  // different stored value is reported as a potential conflict, but only when the
  // stored value itself is nowhere in the text (otherwise the AI is comparing both).
  if (conflicts.length < maxConflicts) {
    const sentences = splitSentences(text);
    for (const fact of active) {
      if (conflicts.length >= maxConflicts) break;
      if (matches.some((m) => m.fact.id === fact.id)) continue;
      if (termRegex(fact.value, "i").test(text)) continue;
      const domain = domainForSubject(`${fact.label} ${fact.key} ${fact.aliases.join(" ")}`);
      const words = subjectWords(fact);
      const storedNumber = /^-?[\d.,]+$/.test(fact.value.trim())
        ? Number(fact.value.replace(/[,\s]/g, ""))
        : null;

      for (const sentence of sentences) {
        if (conflicts.length >= maxConflicts) break;
        let handled = false;

        if (domain) {
          for (const candidate of valueCandidates(sentence.text, fact)) {
            if (!candidate.asserted || candidate.negated) continue;
            const isKnownValue = domain.values.some(
              (v) => normalizeValue(v) === normalizeValue(candidate.text),
            );
            if (!isKnownValue) continue;
            const id = `implied:${fact.id}:${normalizeValue(candidate.text)}`;
            if (conflicts.some((c) => c.id === id)) continue;
            conflicts.push({
              id,
              kind: "stored_value_differs",
              factId: fact.id,
              factLabel: fact.label,
              factValue: fact.value,
              factProvenance: fact.provenance,
              candidate: candidate.text,
              subjectTerm: `${domain.id} (implied)`,
              sentence: sentence.text,
              severity: severityFor(fact, true),
              message:
                `Stored information differs: the response states “${candidate.text}”, which is a different ${domain.id} than your stored “${fact.value}”. ` +
                "The response does not name the subject, so check what it is actually talking about.",
              comparison: fact.value,
              why:
                `AI Guard recognised “${candidate.text}” as a known ${domain.id} value in an assertive sentence and compared it with “${fact.value}” for ${fact.label}. ` +
                "This is a keyword-and-value comparison of your own stored value, not a judgement about correctness — the response never names the subject itself, so verify what it refers to. " +
                PROVENANCE_HINT[fact.provenance],
            });
            handled = true;
            break;
          }
        }

        if (!handled && storedNumber !== null && words.some((w) => termRegex(w, "i").test(sentence.text))) {
          const mention = parseNumbers(sentence.text).find((n) => Math.abs(n.value - storedNumber) > 1e-9);
          if (mention && !isNegated(sentence.text, mention.index)) {
            const id = `implied:${fact.id}:${normalizeValue(mention.raw)}`;
            if (!conflicts.some((c) => c.id === id)) {
              conflicts.push({
                id,
                kind: "numeric_differs",
                factId: fact.id,
                factLabel: fact.label,
                factValue: fact.value,
                factProvenance: fact.provenance,
                candidate: mention.raw,
                subjectTerm: words.find((w) => termRegex(w, "i").test(sentence.text)) ?? fact.label,
                sentence: sentence.text,
                severity: severityFor(fact, true),
                message:
                  `Stored information differs: the sentence gives “${mention.raw}” while your vault holds “${fact.value}” for ${fact.label}.`,
                comparison: fact.value,
                why:
                  "This is a keyword-and-value comparison: the sentence mentions part of your stored subject and states a different number than the one you stored. " +
                  "It may be a different quantity of the same thing — read the sentence before changing your vault. " +
                  PROVENANCE_HINT[fact.provenance],
              });
              handled = true;
            }
          }
        }

        if (handled) {
          matchedFactIds.add(fact.id);
          break;
        }
      }
    }
  }

  const staleFacts: Array<{ fact: Fact; ageDays: number }> = [];
  for (const fact of active) {
    if (!matchedFactIds.has(fact.id)) continue;
    if (fact.expiresAt && fact.expiresAt < now) {
      staleFacts.push({ fact, ageDays: Math.floor((now - fact.expiresAt) / 86_400_000) });
    }
  }

  return {
    conflicts,
    matchedFactIds: Array.from(matchedFactIds),
    staleFacts,
    scannedFacts: active.length,
  };
}

/** Facts whose expiration date has passed (never auto-deleted). */
export function expiredFacts(facts: Fact[], now = Date.now()): Array<{ fact: Fact; ageDays: number }> {
  return facts
    .filter((f) => f.status !== "archived" && f.expiresAt !== null && f.expiresAt < now)
    .map((f) => ({ fact: f, ageDays: Math.floor((now - f.expiresAt!) / 86_400_000) }));
}

/** Facts expiring within `days` (to warn early). */
export function expiringFacts(facts: Fact[], days = 7, now = Date.now()): Array<{ fact: Fact; daysLeft: number }> {
  const limit = now + days * 86_400_000;
  return facts
    .filter((f) => f.status !== "archived" && f.expiresAt !== null && f.expiresAt >= now && f.expiresAt <= limit)
    .map((f) => ({ fact: f, daysLeft: Math.ceil((f.expiresAt! - now) / 86_400_000) }));
}
