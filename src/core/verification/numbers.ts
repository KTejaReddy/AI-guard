/**
 * Numerical consistency checker.
 *
 * Associates numbers with the noun phrase that precedes them and reports when the
 * same subject is given two different values or two different units in the same
 * answer. It never decides which value is right.
 */

import { parseNumbers } from "../../utils/numbers";
import { normalize, splitSentences, termRegex } from "../../utils/text";

export interface NumberMention {
  subject: string;
  raw: string;
  value: number;
  unit?: string;
  sentence: string;
}

export interface NumericInconsistency {
  id: string;
  subject: string;
  kind: "different-values" | "different-units";
  values: Array<{ raw: string; value: number; unit?: string }>;
  severity: "low" | "medium" | "high";
  message: string;
  evidence: string;
  why: string;
}

const STOP_SUBJECTS = new Set([
  "the", "a", "an", "this", "that", "these", "those", "it", "there", "here", "of", "in", "on", "at",
  "is", "are", "was", "were", "be", "and", "or", "but", "for", "with", "than", "then", "so", "such",
  "total", "e.g", "i.e", "about", "roughly", "approximately", "step", "version", "no", "not",
]);

const UNIT_ALIAS: Record<string, string> = {
  m: "length", cm: "length", mm: "length", km: "length", mi: "length", miles: "length", mile: "length",
  ft: "length", feet: "length", inch: "length", inches: "length", in: "length", yd: "length",
  kg: "mass", g: "mass", mg: "mass", lb: "mass", lbs: "mass", pounds: "mass", oz: "mass", ton: "mass",
  "km/h": "speed", mph: "speed", "m/s": "speed",
  s: "time", sec: "time", seconds: "time", min: "time", minutes: "time", h: "time", hr: "time",
  hours: "time", ms: "time", day: "time", days: "time", week: "time", weeks: "time", month: "time",
  months: "time", year: "time", years: "time",
  b: "data", kb: "data", mb: "data", gb: "data", tb: "data", pb: "data", bytes: "data", byte: "data",
  bit: "data", bits: "data",
};

/**
 * Verb forms that can sit between a subject and its number ("the population
 * reached 12 million"). They are stepped over so the subject survives, instead of
 * being glued to the verb ("reached population").
 */
const VERB_BETWEEN =
  /^(?:is|are|was|were|be|been|has|have|had|reached|reaches|reach|grew|grows|grow|fell|falls|fall|increased|increases|decreased|decreases|rose|rises|risen|dropped|drops|doubled|tripled|totaled|totalled|totals|equals|equal|costs|cost|contains|contain|supports|support|holds|hold|measures|measured|weighs|weighed|serves|lists|listed|shows|shown|stood|stands|ran|runs|represents|sits|sits at|provides|offers|accounts)$/i;

function subjectBefore(sentence: string, index: number): string {
  const before = sentence.slice(Math.max(0, index - 60), index);
  const words = before.match(/[\p{L}][\p{L}\p{N}'’-]*/gu) ?? [];
  const collected: string[] = [];
  for (let i = words.length - 1; i >= 0 && collected.length < 4; i--) {
    const w = words[i];
    // A verb between the subject and the number is skipped, not collected.
    if (VERB_BETWEEN.test(w)) continue;
    if (STOP_SUBJECTS.has(w.toLowerCase())) {
      if (collected.length > 0) break;
      continue;
    }
    collected.unshift(w);
  }
  return collected.join(" ").trim();
}

/** Extract (subject → number) associations from the text. */
export function extractNumberMentions(text: string): NumberMention[] {
  const out: NumberMention[] = [];
  for (const sentence of splitSentences(text)) {
    const numbers = parseNumbers(sentence.text);
    for (const n of numbers) {
      const subject = subjectBefore(sentence.text, n.index);
      if (!subject) continue;
      out.push({
        subject,
        raw: n.raw,
        value: n.value,
        ...(n.unit ? { unit: n.unit } : {}),
        sentence: sentence.text.trim(),
      });
    }
  }
  return out;
}

function singular(key: string): string {
  return key
    .split(/\s+/)
    .map((w) => w.replace(/(ies)$/, "y").replace(/(ses|xes|zes|ches|shes)$/, (m) => m.slice(0, -2)).replace(/([^s])s$/, "$1"))
    .join(" ");
}

/** Find numeric contradictions for the same subject. */
export function findNumericInconsistencies(
  text: string,
  options: { minSubjectLength?: number; relTolerance?: number } = {},
): NumericInconsistency[] {
  const minSubjectLength = options.minSubjectLength ?? 3;
  const relTolerance = options.relTolerance ?? 0.02;
  const mentions = extractNumberMentions(text).filter((m) => m.subject.length >= minSubjectLength);
  const groups = new Map<string, NumberMention[]>();
  for (const m of mentions) {
    const key = normalize(singular(m.subject));
    if (key.length < minSubjectLength) continue;
    const arr = groups.get(key);
    if (arr) arr.push(m);
    else groups.set(key, [m]);
  }

  const out: NumericInconsistency[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const distinct: NumberMention[] = [];
    for (const m of list) {
      if (!distinct.some((d) => Math.abs(d.value - m.value) <= Math.max(Math.abs(d.value), 1) * 1e-9 && d.unit === m.unit)) {
        distinct.push(m);
      }
    }
    if (distinct.length < 2) continue;

    // Units first: same subject with different measurement kinds is clearer than a value clash.
    const unitKinds = Array.from(new Set(distinct.map((d) => (d.unit ? UNIT_ALIAS[d.unit] ?? d.unit : "")).filter(Boolean)));
    if (unitKinds.length > 1) {
      out.push({
        id: `units:${key}`,
        subject: list[0].subject,
        kind: "different-units",
        values: distinct.map((d) => ({ raw: d.raw, value: d.value, ...(d.unit ? { unit: d.unit } : {}) })),
        severity: "medium",
        message: `“${list[0].subject}” is given in different measurement kinds (${unitKinds.join(", ")}).`,
        evidence: distinct.map((d) => d.sentence).slice(0, 3).join(" ⏐ "),
        why:
          "The same subject was followed by numbers carrying units from different measurement families. " +
          "One of the mentions may be a conversion, a different scenario, or an error — AI Guard does not decide which.",
      });
      continue;
    }

    const significant = distinct.filter((d) => {
      const others = distinct.filter((o) => o !== d);
      return others.every((o) => Math.abs(o.value - d.value) > Math.max(Math.abs(d.value), Math.abs(o.value), 1) * relTolerance);
    });
    if (significant.length >= 2) {
      out.push({
        id: `values:${key}`,
        subject: list[0].subject,
        kind: "different-values",
        values: significant.map((d) => ({ raw: d.raw, value: d.value, ...(d.unit ? { unit: d.unit } : {}) })),
        severity: "high",
        message: `Possible numerical inconsistency: “${list[0].subject}” appears as ${significant
          .map((d) => d.raw)
          .join(" and ")} in the same answer — needs verification.`,
        evidence: significant.map((d) => d.sentence).slice(0, 3).join(" ⏐ "),
        why:
          "AI Guard groups numbers by the noun phrase in front of them and flags groups that disagree by more than " +
          `${Math.round(relTolerance * 100)}%. Two different numbers may be legitimate (different years, scenarios or ranges), so AI Guard does not decide which one is right — read both sentences yourself.`,
      });
    }
  }
  return out;
}

/** True when a subject appears with a contradictory explicit comparison ("10 % ... 15 %"). */
export function hasExplicitContrast(text: string, subject: string): boolean {
  const re = new RegExp(`\\b${subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b[^.]{0,40}\\b(?:however|but|whereas|contradict|conflict)\\b`, "i");
  return re.test(text) || termRegex(subject, "i").test(text);
}
