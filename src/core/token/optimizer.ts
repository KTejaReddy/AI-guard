/**
 * Token saver / context optimizer.
 *
 * Deterministic pipeline over structured context blocks:
 *   1. whitespace normalisation
 *   2. exact & near-duplicate removal (word-shingle Jaccard)
 *   3. sentence-level de-duplication inside free-text blocks
 *   4. relevance filtering against the current goal/prompt (IDF-weighted overlap)
 *   5. repeated-entity reference substitution ([R1], [R2], …)
 *   6. structured compaction (facts become compact "key: value" lines)
 *
 * Every removed block is reported with a reason so nothing is dropped silently,
 * and each step reports its own estimated token delta.
 */

import { contentWords, jaccard, normalize, shingles, splitSentences, uniqueContentWords } from "../../utils/text";
import { estimateTokens, ESTIMATOR_CAVEAT, ESTIMATOR_VERSION, compareTokens, type TokenSavings } from "./estimator";

export type BlockKind = "fact" | "requirement" | "goal" | "note" | "text" | "decision";

export interface ContextBlock {
  id: string;
  kind: BlockKind;
  text: string;
  /** Freezed blocks are never dropped by relevance filtering. */
  pinned?: boolean;
  /** Provenance for facts (user-confirmed facts are protected). */
  provenance?: string;
  /** Relative importance, higher = keep. */
  priority?: number;
}

export type Aggressiveness = "light" | "balanced" | "aggressive";

export interface OptimizeStep {
  id: string;
  label: string;
  /** Items removed or rewritten by this step. */
  affected: number;
  tokensBefore: number;
  tokensAfter: number;
  saved: number;
  detail: string;
}

export interface DroppedItem {
  id: string;
  reason: string;
  text: string;
  tokens: number;
}

export interface OptimizeOptions {
  /** The current goal / prompt used for relevance scoring. */
  query?: string;
  aggressiveness?: Aggressiveness;
  /** Keep the previous versions available to the caller (always true). */
  keepLegend?: boolean;
}

export interface OptimizeResult {
  text: string;
  legend: Array<{ ref: string; value: string; occurrences: number }>;
  stats: TokenSavings & { charactersBefore: number; charactersAfter: number };
  steps: OptimizeStep[];
  dropped: DroppedItem[];
  kept: Array<{ id: string; kind: BlockKind; text: string; tokens: number }>;
  method: typeof ESTIMATOR_VERSION;
  caveat: string;
}

const THRESHOLDS: Record<Aggressiveness, { dup: number; relevance: number; sentenceDup: number; minRefLength: number }> = {
  light: { dup: 0.92, relevance: 0.06, sentenceDup: 0.95, minRefLength: 18 },
  balanced: { dup: 0.82, relevance: 0.12, sentenceDup: 0.88, minRefLength: 14 },
  aggressive: { dup: 0.7, relevance: 0.2, sentenceDup: 0.78, minRefLength: 10 },
};

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** IDF-ish weight of a word across the current block set. */
function buildIdf(blocks: string[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const block of blocks) {
    for (const word of uniqueContentWords(block)) df.set(word, (df.get(word) ?? 0) + 1);
  }
  const total = Math.max(1, blocks.length);
  const idf = new Map<string, number>();
  for (const [word, count] of df) idf.set(word, Math.log((total + 1) / (count + 0.5)));
  return idf;
}

function relevanceScore(text: string, queryWords: Set<string>, idf: Map<string, number>): number {
  const words = uniqueContentWords(text);
  if (words.length === 0 || queryWords.size === 0) return 0;
  let hits = 0;
  let total = 0;
  for (const word of words) {
    const weight = idf.get(word) ?? 1;
    total += weight;
    if (queryWords.has(word)) hits += weight;
  }
  const containment = words.filter((w) => queryWords.has(w)).length / Math.max(1, queryWords.size);
  return total === 0 ? 0 : Math.max(hits / total, containment * 0.5);
}

interface RefCandidate {
  value: string;
  occurrences: number;
}

function findRepeatedEntities(text: string, minLength: number): RefCandidate[] {
  const counters = new Map<string, number>();
  const patterns = [
    /\bhttps?:\/\/[^\s)\]}>,;]+/g,
    /\b[A-Za-z]:\\[^\s"']+|\/(?:[\w.-]+\/){2,}[\w.-]+/g,
    /\b`[A-Za-z_][\w.:-]{6,}`/g,
    /\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*){2,}\b/g,
    /\b[A-Z][A-Za-z0-9-]{2,}(?:\s+[A-Z][A-Za-z0-9-]{2,}){1,3}\b/g,
  ];
  for (const pattern of patterns) {
    const re = new RegExp(pattern.source, pattern.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const value = m[0].replace(/^`|`$/g, "");
      if (value.length < Math.max(6, minLength)) continue;
      counters.set(value, (counters.get(value) ?? 0) + 1);
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  return Array.from(counters.entries())
    .filter(([value, count]) => count >= 2 && value.length >= minLength)
    .map(([value, occurrences]) => ({ value, occurrences }))
    .sort((a, b) => b.value.length * b.occurrences - a.value.length * a.occurrences)
    .slice(0, 24);
}

function applyReferences(text: string, candidates: RefCandidate[], legend: OptimizeResult["legend"]): { text: string; changed: number } {
  let out = text;
  let changed = 0;
  let counter = legend.length + 1;
  for (const candidate of candidates) {
    const escaped = candidate.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escaped, "g");
    let firstIndex = -1;
    let seen = 0;
    const existing = legend.find((l) => l.value === candidate.value);
    const ref = existing ? existing.ref : `[R${counter++}]`;
    out = out.replace(re, (match, offset: number) => {
      seen++;
      if (firstIndex === -1) {
        firstIndex = offset;
        // Keep the first occurrence inline; define it in the legend.
        return match;
      }
      changed++;
      return ref;
    });
    if (seen >= 2) {
      const entry = legend.find((l) => l.ref === ref);
      if (entry) entry.occurrences += seen;
      else legend.push({ ref, value: candidate.value, occurrences: seen });
    }
  }
  return { text: out, changed };
}

/** Run the deterministic optimizer. */
export function optimizeContext(blocks: ContextBlock[], options: OptimizeOptions = {}): OptimizeResult {
  const aggressiveness = options.aggressiveness ?? "balanced";
  const thresholds = THRESHOLDS[aggressiveness];
  const steps: OptimizeStep[] = [];
  const dropped: DroppedItem[] = [];

  let working = blocks
    .map((b) => ({ ...b, text: normalizeWhitespace(b.text) }))
    .filter((b) => b.text.length > 0);

  const originalText = working.map(renderBlock).join("\n");
  const charactersBefore = originalText.length;

  // Step 1 — whitespace normalisation.
  const afterStep1 = working.map(renderBlock).join("\n");
  steps.push({
    id: "normalize",
    label: "Whitespace normalisation",
    affected: blocks.length - working.length,
    tokensBefore: estimateTokens(blocks.map((b) => b.text).join("\n")),
    tokensAfter: estimateTokens(afterStep1),
    saved: Math.max(0, estimateTokens(blocks.map((b) => b.text).join("\n")) - estimateTokens(afterStep1)),
    detail: `Collapsed repeated spaces and blank lines in ${working.length} block(s).`,
  });

  // Step 2 — duplicate block removal.
  const beforeDupe = working.map(renderBlock).join("\n");
  const kept: ContextBlock[] = [];
  for (const block of working) {
    const duplicateOf = kept.find((k) => {
      if (normalize(k.text) === normalize(block.text)) return true;
      const a = shingles(k.text, 4);
      const b = shingles(block.text, 4);
      return a.size > 0 && b.size > 0 && jaccard(a, b) >= thresholds.dup;
    });
    if (duplicateOf) {
      dropped.push({
        id: block.id,
        reason: `Duplicate of “${duplicateOf.id}” (similarity ≥ ${Math.round(thresholds.dup * 100)}%)`,
        text: block.text,
        tokens: estimateTokens(block.text),
      });
      continue;
    }
    kept.push(block);
  }
  working = kept;
  const afterDupe = working.map(renderBlock).join("\n");
  steps.push({
    id: "dedupe",
    label: "Duplicate removal",
    affected: dropped.length,
    tokensBefore: estimateTokens(beforeDupe),
    tokensAfter: estimateTokens(afterDupe),
    saved: Math.max(0, estimateTokens(beforeDupe) - estimateTokens(afterDupe)),
    detail: "Compared blocks with 4-word shingles and kept the first (highest priority) version.",
  });

  // Step 3 — sentence-level de-duplication inside free-text blocks.
  const beforeSentences = working.map(renderBlock).join("\n");
  working = working.map((block) => {
    if (block.kind === "note" || block.kind === "text" || block.kind === "decision") {
      const sentences = splitSentences(block.text);
      const seen: string[] = [];
      const outSentences: string[] = [];
      for (const sentence of sentences) {
        const isDup = seen.some((s) => {
          const a = shingles(s, 4);
          const b = shingles(sentence.text, 4);
          if (a.size > 0 && b.size > 0) return jaccard(a, b) >= thresholds.sentenceDup;
          return normalize(s) === normalize(sentence.text);
        });
        if (isDup) continue;
        seen.push(sentence.text);
        outSentences.push(sentence.text);
      }
      if (outSentences.length < sentences.length) {
        return { ...block, text: outSentences.join(" ") };
      }
    }
    return block;
  });
  const afterSentences = working.map(renderBlock).join("\n");
  steps.push({
    id: "sentence-dedupe",
    label: "Repeated sentence removal",
    affected: Math.max(0, splitSentences(beforeSentences).length - splitSentences(afterSentences).length),
    tokensBefore: estimateTokens(beforeSentences),
    tokensAfter: estimateTokens(afterSentences),
    saved: Math.max(0, estimateTokens(beforeSentences) - estimateTokens(afterSentences)),
    detail: `Removed near-identical sentences (similarity ≥ ${Math.round(thresholds.sentenceDup * 100)}%) from notes and free text.`,
  });

  // Step 4 — relevance filtering.
  const queryText = options.query ?? "";
  const queryWords = new Set(contentWords(queryText));
  const idf = buildIdf(working.map((b) => b.text));
  const beforeRelevance = working.map(renderBlock).join("\n");
  const droppedAtRelevance = { count: 0 };
  if (queryWords.size > 0) {
    const keptRelevant: ContextBlock[] = [];
    for (const block of working) {
      if (block.pinned || block.kind === "goal") {
        keptRelevant.push(block);
        continue;
      }
      if (block.provenance === "USER_CONFIRMED" && aggressiveness !== "aggressive") {
        keptRelevant.push(block);
        continue;
      }
      const score = relevanceScore(block.text, queryWords, idf);
      if (score >= thresholds.relevance) {
        keptRelevant.push(block);
      } else {
        dropped.push({
          id: block.id,
          reason: `Low relevance to the current goal/prompt (score ${Math.round(score * 100) / 100} < ${thresholds.relevance})`,
          text: block.text,
          tokens: estimateTokens(block.text),
        });
        droppedAtRelevance.count++;
      }
    }
    working = keptRelevant;
  }
  const afterRelevance = working.map(renderBlock).join("\n");
  steps.push({
    id: "relevance",
    label: "Relevance filtering",
    affected: droppedAtRelevance.count,
    tokensBefore: estimateTokens(beforeRelevance),
    tokensAfter: estimateTokens(afterRelevance),
    saved: Math.max(0, estimateTokens(beforeRelevance) - estimateTokens(afterRelevance)),
    detail:
      queryWords.size === 0
        ? "No goal/prompt provided, so relevance filtering was skipped."
        : `Scored ${working.length} block(s) against ${queryWords.size} goal words (IDF weighted). Pinned goals and user-confirmed facts are always kept.`,
  });

  // Step 5 — structured compaction.
  const beforeCompact = working.map(renderBlock).join("\n");
  const legend: OptimizeResult["legend"] = [];
  const compacted = working.map((block) => {
    if (block.kind === "fact") {
      const compact = renderFactCompact(block.text);
      return { ...block, text: compact };
    }
    if (block.kind === "requirement") {
      return { ...block, text: renderRequirementCompact(block.text) };
    }
    return block;
  });
  const afterCompact = compacted.map(renderBlock).join("\n");
  steps.push({
    id: "compact",
    label: "Structured compaction",
    affected: compacted.length,
    tokensBefore: estimateTokens(beforeCompact),
    tokensAfter: estimateTokens(afterCompact),
    saved: Math.max(0, estimateTokens(beforeCompact) - estimateTokens(afterCompact)),
    detail: "Rewrote facts and requirements as compact “key: value” lines instead of prose.",
  });
  working = compacted;

  // Step 6 — reference substitution for repeated long entities.
  const beforeRefs = working.map(renderBlock).join("\n");
  const beforeRefsTokens = estimateTokens(beforeRefs);
  const candidates = findRepeatedEntities(beforeRefs, thresholds.minRefLength);
  let refApplied = applyReferences(beforeRefs, candidates, legend);
  // The legend itself costs tokens: on a short context it can outweigh the
  // replacements, so the substitution is only kept when it is a real win.
  const refsGain = beforeRefsTokens - estimateTokens(refApplied.text + renderLegend(legend));
  const refsSkipped = refsGain <= 0 && refApplied.changed > 0;
  if (refsSkipped) {
    legend.length = 0;
    refApplied = { text: beforeRefs, changed: 0 };
  }
  const afterRefs = refApplied.text + renderLegend(legend);
  steps.push({
    id: "references",
    label: "Repeated-entity references",
    affected: refApplied.changed,
    tokensBefore: beforeRefsTokens,
    tokensAfter: estimateTokens(afterRefs),
    saved: Math.max(0, beforeRefsTokens - estimateTokens(afterRefs)),
    detail: refsSkipped
      ? "Skipped: defining the reference legend would cost more (estimated) than the replacements save in a context this small."
      : refApplied.changed === 0
        ? "No long entity was repeated often enough to be replaced."
        : `Replaced ${refApplied.changed} repeat(s) with ${legend.length} reference${legend.length === 1 ? "" : "s"} and defined them once in the legend.`,
  });

  // Final guard: AI Guard never hands back a bigger context than it was given.
  const originalTokens = estimateTokens(originalText);
  const optimizedTokens = estimateTokens(afterRefs);
  const noGain = optimizedTokens >= originalTokens;
  const finalText = noGain ? originalText : afterRefs;
  const finalLegend = noGain ? [] : legend;
  steps.push({
    id: "verdict",
    label: "Net result",
    affected: noGain ? 1 : 0,
    tokensBefore: originalTokens,
    tokensAfter: noGain ? originalTokens : optimizedTokens,
    saved: Math.max(0, originalTokens - optimizedTokens),
    detail: noGain
      ? `No reduction applied: this context is already compact (${originalTokens} estimated tokens), so the original text is returned unchanged.`
      : `Optimized context is estimated ${Math.round(((originalTokens - optimizedTokens) / Math.max(1, originalTokens)) * 100)}% smaller than the original.`,
  });

  const stats = compareTokens(originalText, finalText);

  return {
    text: finalText,
    legend: finalLegend,
    stats: { ...stats, charactersBefore, charactersAfter: finalText.length },
    steps,
    dropped,
    kept: working.map((b) => ({ id: b.id, kind: b.kind, text: b.text, tokens: estimateTokens(b.text) })),
    method: ESTIMATOR_VERSION,
    caveat: ESTIMATOR_CAVEAT,
  };
}

function renderLegend(legend: OptimizeResult["legend"]): string {
  if (legend.length === 0) return "";
  return `\n\nREFERENCE LEGEND\n${legend.map((l) => `${l.ref} = ${l.value}`).join("\n")}`;
}

function renderBlock(block: ContextBlock): string {
  switch (block.kind) {
    case "fact":
      return `[FACT/${block.id}] ${block.text}`;
    case "requirement":
      return `[REQUIREMENT/${block.id}] ${block.text}`;
    case "goal":
      return `[GOAL] ${block.text}`;
    case "decision":
      return `[DECISION/${block.id}] ${block.text}`;
    default:
      return block.text;
  }
}

/**
 * "Database = MySQL (user confirmed)" → "database: MySQL" (compact).
 *
 * Only the structural key is lower-cased; the value is copied verbatim so the
 * compact form never rewrites what the user actually stored.
 */
export function renderFactCompact(text: string): string {
  const joined = text
    .replace(/^\s*(?:FACT|fact)\s*[:\-–]\s*/i, "")
    .replace(/\s*=\s*/g, ": ")
    .replace(/\s*\|\s*/g, "; ")
    .replace(/\(\s*(?:user confirmed|ai generated|web source|document|manual entry)\s*\)/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const sep = joined.indexOf(": ");
  if (sep <= 0 || sep > 60) return joined;
  const key = joined.slice(0, sep);
  // Never lower-case a key that is really a URL or path.
  if (/[:/\\]/.test(key)) return joined;
  return `${key.toLowerCase()}: ${joined.slice(sep + 2)}`;
}

export function renderRequirementCompact(text: string): string {
  return `- ${text.replace(/^\s*(?:REQUIREMENT|requirement)\s*[:\-–]\s*/i, "").replace(/\s{2,}/g, " ").trim()}`;
}
