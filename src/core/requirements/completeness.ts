/**
 * Response completeness.
 *
 * Builds a checklist from the user's own explicit requests (imperative clauses such
 * as "explain X", "give Y architecture", "include setup instructions") and reports
 * which of them have visible coverage in the response. Coverage is a deterministic
 * keyword-overlap measure: "not detected" is not the same as "not answered".
 */

import { normalize, contentWords, splitSentences } from "../../utils/text";

export interface ChecklistEntry {
  id: string;
  /** The request clause from the user prompt. */
  request: string;
  /** Verbs that triggered the entry. */
  verbs: string[];
  /** Significant words used for coverage scoring. */
  keywords: string[];
  found: boolean;
  /** 0..1 keyword coverage in the response. */
  coverage: number;
  matchedKeywords: string[];
  evidence: string;
  status: "found" | "not-detected";
  message: string;
  why: string;
}

const REQUEST_VERBS =
  "explain|describe|give|provide|include|show|list|write|add|create|build|design|implement|compare|test|document|summarize|summarise|outline|cover|demonstrate|walk|mention|specify|detail|draw|calculate|verify|review|suggest|recommend|optimize|optimise|convert|translate|convert";

const VERB_RE = new RegExp(String.raw`\b(${REQUEST_VERBS})\b`, "gi");

/** Build the checklist from the user's prompt. */
export function buildChecklist(prompt: string): ChecklistEntry[] {
  const entries: ChecklistEntry[] = [];
  const sentences = splitSentences(prompt);

  for (const sentence of sentences) {
    const verbs: string[] = [];
    const re = new RegExp(VERB_RE.source, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(sentence.text)) !== null) {
      verbs.push(m[1].toLowerCase());
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    if (verbs.length === 0) continue;

    // Split a sentence like "explain X, give Y and include Z" into clauses.
    const clauses = sentence.text
      .split(/,\s*|\s+and\s+(?=(?:then\s+)?(?:explain|describe|give|provide|include|show|list|write|add|create|build|design|implement|compare|test|document|outline|cover|demonstrate|mention|specify|detail|draw|calculate|verify|review|suggest|recommend|optimize|convert))/i)
      .map((c) => c.trim())
      .filter((c) => c.length > 3);

    for (const clause of clauses) {
      const clauseVerbs: string[] = [];
      const vre = new RegExp(VERB_RE.source, "gi");
      let vm: RegExpExecArray | null;
      while ((vm = vre.exec(clause)) !== null) {
        clauseVerbs.push(vm[1].toLowerCase());
        if (vm.index === vre.lastIndex) vre.lastIndex++;
      }
      if (clauseVerbs.length === 0) continue;
      const keywords = dedupeKeywords(clause, clauseVerbs);
      if (keywords.length === 0) continue;
      const id = normalize(clause).slice(0, 90);
      if (entries.some((e) => e.id === id)) continue;
      entries.push({
        id,
        request: clause,
        verbs: clauseVerbs,
        keywords,
        found: false,
        coverage: 0,
        matchedKeywords: [],
        evidence: "",
        status: "not-detected",
        message: "",
        why: "",
      });
      if (entries.length >= 12) return entries;
    }
  }
  return entries;
}

function dedupeKeywords(clause: string, verbs: string[]): string[] {
  const words = contentWords(clause).filter((w) => !verbs.includes(w) && w.length > 2);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of words) {
    const key = w.replace(/(ies|es|s)$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(w);
  }
  return out.slice(0, 8);
}

function containsWord(haystackWords: Set<string>, needle: string): boolean {
  const n = needle.replace(/(ies|es|s)$/, "");
  for (const w of haystackWords) {
    if (w === needle) return true;
    if (w.replace(/(ies|es|s)$/, "") === n) return true;
  }
  return false;
}

/** Score the checklist against the AI response. */
export function checkCompleteness(
  responseText: string,
  checklist: ChecklistEntry[],
  options: { threshold?: number } = {},
): ChecklistEntry[] {
  const threshold = options.threshold ?? 0.5;
  const responseWords = new Set(contentWords(responseText));
  const lower = responseText.toLowerCase();

  const out: ChecklistEntry[] = [];
  for (const source of checklist) {
    // Copied rather than mutated: callers often render the same checklist twice
    // (once per response) and in-place edits would leak between renders.
    const entry: ChecklistEntry = { ...source };
    // Exact phrase wins immediately (plus common synonyms for the verb).
    const phrase = entry.keywords.slice(0, 3).join(" ");
    const matched: string[] = [];
    for (const keyword of entry.keywords) {
      if (containsWord(responseWords, keyword) || lower.includes(keyword)) matched.push(keyword);
    }
    const coverage = entry.keywords.length === 0 ? 1 : matched.length / entry.keywords.length;
    const found = coverage >= threshold || (phrase.length > 6 && lower.includes(phrase));
    entry.matchedKeywords = matched;
    entry.coverage = Math.round(coverage * 100) / 100;
    entry.found = found;
    entry.status = found ? "found" : "not-detected";
    const subject = entry.keywords.slice(0, 4).join(", ");
    entry.message = found
      ? `Covered: “${entry.request}” (matched ${matched.slice(0, 4).join(", ")}).`
      : `Not detected: “${entry.request}” — none of these terms appeared: ${subject}.`;
    entry.evidence = found ? evidenceFor(responseText, matched[0] ?? "") : "";
    entry.why =
      "AI Guard checks whether the significant words of your request appear in the response " +
      `(threshold ${Math.round(threshold * 100)}% coverage). A miss can be a rewording, so it is reported as “not detected”, never as “missing”.`;
    out.push(entry);
  }
  return out;
}

function evidenceFor(text: string, term: string): string {
  if (!term) return "";
  const idx = text.toLowerCase().indexOf(term.toLowerCase());
  if (idx < 0) return "";
  const start = Math.max(0, idx - 50);
  const end = Math.min(text.length, idx + term.length + 50);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}
