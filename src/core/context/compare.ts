/**
 * Cross-AI comparison.
 *
 * Compares answers collected from several AI tabs by matching explicit values
 * (numbers with units) and recommendation patterns. Agreement is reported as
 * "the models say the same thing", never as truth.
 */

import { parseNumbers } from "../../utils/numbers";
import { contentWords, splitSentences, termRegex } from "../../utils/text";

export interface ComparisonEntry {
  site: string;
  url: string;
  at: number;
  text: string;
}

export interface ComparisonValue {
  /** Normalized value label, e.g. "3000 ms" or "24 %". */
  value: string;
  numeric: number;
  unit: string | null;
  /** Sites that stated this value. */
  sites: string[];
}

export interface Recommendation {
  site: string;
  /** The entity that was recommended. */
  entity: string;
  sentence: string;
}

export interface ComparisonResult {
  entries: Array<{ site: string; url: string; at: number; length: number }>;
  values: ComparisonValue[];
  sharedNumbers: ComparisonValue[];
  divergentNumbers: ComparisonValue[];
  recommendations: Recommendation[];
  recommendationConflicts: Array<{ left: Recommendation; right: Recommendation; note: string }>;
  agreements: string[];
  conflicts: string[];
  note: string;
}

const RECOMMEND_RE =
  /\b(?:recommend|suggest|prefer|best option is|you should use|i(?:'d| would) use|go with|choose|opt for|stick with)\b[^.\n]{0,60}/gi;

/** Extract the recommended entity from a recommendation sentence. */
export function extractRecommendedEntity(sentence: string): string | null {
  const proper = sentence.match(/\b[A-Z][A-Za-z0-9.+#-]*(?:\s+[A-Z][A-Za-z0-9.+#-]*){0,2}\b/g);
  if (proper && proper.length > 0) {
    const filtered = proper.filter((p) => !/^(?:The|This|That|If|You|I|We|It|They|For|In|A|An|My|Our)$/.test(p));
    if (filtered.length > 0) return filtered[0];
  }
  const backtick = /`([A-Za-z0-9._-]{2,30})`/.exec(sentence);
  if (backtick) return backtick[1];
  return null;
}

function valueKey(numeric: number, unit: string | null): string {
  const rounded = Number(numeric.toFixed(6));
  return `${rounded}${unit ? ` ${unit}` : ""}`;
}

/** Compare two or more AI responses deterministically. */
export function compareResponses(entries: ComparisonEntry[]): ComparisonResult {
  const unique = new Map<string, ComparisonEntry>();
  for (const entry of entries) {
    const existing = unique.get(entry.site);
    if (!existing || existing.at < entry.at) unique.set(entry.site, entry);
  }
  const list = Array.from(unique.values()).sort((a, b) => a.site.localeCompare(b.site));

  const valueMap = new Map<string, ComparisonValue>();
  const recommendations: Recommendation[] = [];

  for (const entry of list) {
    for (const num of parseNumbers(entry.text)) {
      if (Math.abs(num.value) < 1 && num.value !== 0) continue;
      const unit = num.percent ? "%" : (num.unit ?? null);
      const key = valueKey(num.value, unit);
      const existing = valueMap.get(key);
      if (existing) {
        if (!existing.sites.includes(entry.site)) existing.sites.push(entry.site);
      } else {
        valueMap.set(key, { value: key, numeric: num.value, unit, sites: [entry.site] });
      }
    }
    for (const sentence of splitSentences(entry.text)) {
      const re = new RegExp(RECOMMEND_RE.source, RECOMMEND_RE.flags);
      const m = re.exec(sentence.text);
      if (!m) continue;
      const entity = extractRecommendedEntity(sentence.text);
      if (!entity || entity.length < 2) continue;
      recommendations.push({ site: entry.site, entity, sentence: sentence.text.trim().slice(0, 300) });
      if (recommendations.length > 40) break;
    }
  }

  const values = Array.from(valueMap.values()).sort((a, b) => b.sites.length - a.sites.length || b.numeric - a.numeric);
  const sharedNumbers = values.filter((v) => v.sites.length >= 2);
  const divergentNumbers = values.filter((v) => v.sites.length === 1).slice(0, 25);

  const recommendationConflicts: ComparisonResult["recommendationConflicts"] = [];
  for (let i = 0; i < recommendations.length; i++) {
    for (let j = i + 1; j < recommendations.length; j++) {
      const left = recommendations[i];
      const right = recommendations[j];
      if (left.site === right.site) continue;
      if (left.entity.toLowerCase() === right.entity.toLowerCase()) continue;
      // Only compare recommendations about the same subject (shared content words).
      const shared = contentWords(left.sentence).filter((w) => contentWords(right.sentence).includes(w));
      if (shared.length < 2) continue;
      if (recommendationConflicts.length >= 12) break;
      recommendationConflicts.push({
        left,
        right,
        note: `Shared subject words: ${shared.slice(0, 4).join(", ")}`,
      });
    }
  }

  const agreements: string[] = [];
  const conflicts: string[] = [];
  for (const value of sharedNumbers.slice(0, 12)) {
    agreements.push(`${value.value} — stated by ${value.sites.join(", ")}`);
  }
  for (const value of divergentNumbers.slice(0, 12)) {
    conflicts.push(
      `${value.value} — only stated by ${value.sites.join(", ")} (other answers do not mention this value)`,
    );
  }
  for (const conflict of recommendationConflicts.slice(0, 8)) {
    conflicts.push(`${conflict.left.site} recommends “${conflict.left.entity}” while ${conflict.right.site} recommends “${conflict.right.entity}”`);
  }

  const hasNumbers = values.length > 0;
  const note =
    list.length < 2
      ? "Open the same question in at least two supported AI tabs to compare answers. AI Guard reads only tabs you already have open."
      : !hasNumbers && recommendations.length === 0
        ? "The collected answers share no explicit numbers or recommendations to compare."
        : "Comparison is literal: shared/unique numbers and recommendation phrases. Agreement is not evidence of correctness.";

  return {
    entries: list.map((e) => ({ site: e.site, url: e.url, at: e.at, length: e.text.length })),
    values,
    sharedNumbers,
    divergentNumbers,
    recommendations,
    recommendationConflicts,
    agreements,
    conflicts,
    note,
  };
}

/** Quick check that an answer mentions a required term (used by comparisons). */
export function mentions(text: string, term: string): boolean {
  return termRegex(term, "i").test(text);
}
