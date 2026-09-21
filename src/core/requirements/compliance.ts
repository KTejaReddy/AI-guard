/**
 * Instruction compliance checker.
 *
 * Only *explicit* constraints are checked: counts, formats, length caps, language
 * and enumerated sections. Free semantic judgement is intentionally not attempted.
 */

import { wordCount } from "../../utils/text";

export type ConstraintKind =
  | "count"
  | "table"
  | "max-words"
  | "min-words"
  | "language"
  | "json"
  | "numbered-list"
  | "bullet-list"
  | "code-block"
  | "no-code"
  | "sections";

export interface Constraint {
  id: string;
  kind: ConstraintKind;
  /** Human readable description of what the user asked for. */
  label: string;
  /** Numeric payload (count / word limit). */
  value?: number;
  /** String payload (language, item noun). */
  subject?: string;
  /** Extracted source phrase from the user prompt. */
  source: string;
}

export interface ConstraintResult {
  constraint: Constraint;
  status: "passed" | "violated" | "unverified";
  observed: string;
  message: string;
  why: string;
  severity: "low" | "medium" | "high";
}

const COUNTED_NOUNS =
  "points?|items?|bullets?|examples?|steps?|reasons?|ideas?|options?|paragraphs?|sentences?|lines?|sections?|features?|benefits?|tips?|questions?|rows?|columns?|headings?|recommendations?";

const LANGUAGES = [
  "python",
  "javascript",
  "typescript",
  "java",
  "go",
  "golang",
  "rust",
  "c++",
  "c#",
  "php",
  "ruby",
  "kotlin",
  "swift",
  "sql",
  "bash",
  "shell",
  "powershell",
  "html",
  "css",
  "json",
  "yaml",
];

/** Parse explicit constraints from the user's own prompt. */
export function extractConstraints(prompt: string): Constraint[] {
  const out: Constraint[] = [];
  const add = (c: Omit<Constraint, "id">) => {
    const id = `${c.kind}:${(c.subject ?? c.value ?? "").toString().toLowerCase()}`;
    if (out.some((x) => x.id === id)) return;
    out.push({ id, ...c });
  };

  // "give 5 points", "list 3 examples"
  const countRe = new RegExp(
    String.raw`\b(?:in|into|as|give|gives?|list|provide|write|include|use|with|exactly|about)?\s*(\d{1,3})\s+(?:short\s+|brief\s+|detailed\s+)?(${COUNTED_NOUNS})\b`,
    "gi",
  );
  let m: RegExpExecArray | null;
  while ((m = countRe.exec(prompt)) !== null) {
    const value = Number(m[1]);
    const noun = m[2];
    if (!Number.isFinite(value) || value <= 0 || value > 200) continue;
    // Skip "in 200 words" style length constraints (handled below).
    if (/^(sentences?|paragraphs?|lines?)$/i.test(noun) && /\b(in|under|within|max)\b/i.test(m[0])) continue;
    add({
      kind: "count",
      label: `${value} ${noun}`,
      value,
      subject: noun.toLowerCase().replace(/s$/, ""),
      source: m[0].trim(),
    });
  }

  const maxWords = /\b(?:under|less than|fewer than|within|max(?:imum)?(?: of)?|at most|no more than)\s*(\d{1,4})\s*words?\b/i.exec(prompt);
  if (maxWords) {
    add({ kind: "max-words", label: `at most ${maxWords[1]} words`, value: Number(maxWords[1]), source: maxWords[0] });
  } else {
    const plainMax = /\b(\d{1,4})\s*words?\s*(?:max|maximum|or less|or fewer)\b/i.exec(prompt);
    if (plainMax) add({ kind: "max-words", label: `at most ${plainMax[1]} words`, value: Number(plainMax[1]), source: plainMax[0] });
  }
  const minWords = /\b(?:at least|minimum(?: of)?|no less than|over|more than)\s*(\d{1,4})\s*words?\b/i.exec(prompt);
  if (minWords) add({ kind: "min-words", label: `at least ${minWords[1]} words`, value: Number(minWords[1]), source: minWords[0] });

  if (/\btable\b/i.test(prompt)) {
    add({ kind: "table", label: "present the answer as a table", source: "table" });
  }
  if (/\bnumbered list\b|\bnumbered\b/i.test(prompt)) {
    add({ kind: "numbered-list", label: "use a numbered list", source: "numbered list" });
  }
  if (/\bbullet(?:ed)? (?:list|points)\b|\bbullet points?\b|\bas bullets\b/i.test(prompt)) {
    add({ kind: "bullet-list", label: "use bullet points", source: "bullet points" });
  }
  if (/\bjson\b/i.test(prompt)) {
    add({ kind: "json", label: "respond in JSON", source: "json" });
  }
  const languageAlternation = LANGUAGES.map((lang) => lang.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const langRe = new RegExp(
    String.raw`\b(?:in|using|use|with|write|write it in|written in|code|code in|implement|implemented in|answer in|respond in|reply in)\s+(${languageAlternation})\b`,
    "i",
  );
  const lang = langRe.exec(prompt);
  if (lang) {
    add({ kind: "language", label: `use ${lang[1]}`, subject: lang[1].toLowerCase(), source: lang[0] });
  }
  if (/\b(include|provide|show|with)\s+(?:the\s+)?code\b|\bcode (?:snippet|example)\b/i.test(prompt)) {
    add({ kind: "code-block", label: "include a code block", source: "include code" });
  }
  if (/\bno code\b|\bwithout code\b|\bdon'?t (?:include|write) code\b/i.test(prompt)) {
    add({ kind: "no-code", label: "do not include code", source: "no code" });
  }

  const sections = /\b(?:include|cover|explain|add|with|containing)\s*:\s*([^.\n]+)/i.exec(prompt);
  if (sections) {
    const parts = sections[1]
      .split(/,|;|\band\b/i)
      .map((s) => s.trim().replace(/^[-•*]\s*/, ""))
      .filter((s) => s.length > 2 && s.length < 60);
    if (parts.length >= 2) {
      add({ kind: "sections", label: `include sections: ${parts.join(", ")}`, subject: parts.join("|"), source: sections[0].trim() });
    }
  }

  return out;
}

/**
 * Count list-like items in a response.
 *
 * Markdown/HTML table *body* rows count as items too: "give 3 points in a table"
 * is answered by three table rows, and reporting "found 0" there would be a false
 * compliance warning. Header rows and separator rows are excluded.
 */
function countListItems(text: string): { bullets: number; numbered: number; tableRows: number } {
  const lines = text.split(/\r?\n/);
  let bullets = 0;
  let numbered = 0;
  let tableRows = 0;
  // Markdown tables are: header row, separator row, then body rows. Only body rows
  // are items, so rows are counted once the separator of the current table block
  // has been seen; anything that is not a table row ends the block.
  let sawSeparator = false;
  for (const line of lines) {
    const trimmed = line.trim();
    const isTableRow = trimmed.startsWith("|") && trimmed.split("|").filter((c) => c.trim().length > 0).length >= 2;
    const isSeparator = isTableRow && /^[|\s:-]*-{3,}[|\s:-]*$/.test(trimmed);
    if (isSeparator) {
      sawSeparator = true;
      continue;
    }
    if (isTableRow) {
      if (sawSeparator) tableRows++;
      continue;
    }
    sawSeparator = false;
    if (/^\s*[-*•·]\s+\S/.test(line)) bullets++;
    else if (/^\s*\d{1,2}[.)]\s+\S/.test(line)) numbered++;
  }
  return { bullets, numbered, tableRows };
}

function fencedBlocks(text: string): Array<{ lang: string; code: string }> {
  const out: Array<{ lang: string; code: string }> = [];
  const re = /```([^\n`]*)\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push({ lang: (m[1] ?? "").trim().toLowerCase(), code: m[2] ?? "" });
  return out;
}

function hasMarkdownTable(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.includes("|"));
  if (lines.length < 2) return false;
  for (let i = 0; i + 1 < lines.length; i++) {
    const sep = lines[i + 1];
    if (/^\s*\|?[\s:|-]+\|[\s:|-]*\|?\s*$/.test(sep) && /\|/.test(lines[i])) return true;
  }
  return false;
}

function hasHtmlTable(text: string): boolean {
  return /<table[\s>]/i.test(text) && /<tr[\s>]/i.test(text);
}

function tryParseJson(text: string): { ok: boolean; error?: string } {
  const fences = fencedBlocks(text).filter((f) => f.lang === "json" || /^[\s]*[{[]/.test(f.code));
  const candidates = [...fences.map((f) => f.code), text.trim()];
  for (const candidate of candidates) {
    const trimmed = candidate.trim().replace(/^```json\s*/i, "").replace(/```$/, "").trim();
    if (!/^[{[]/.test(trimmed)) continue;
    try {
      JSON.parse(trimmed);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { ok: false, error: "no JSON object or array found" };
}

/** Evaluate the extracted constraints against the AI response. */
export function checkCompliance(responseText: string, constraints: Constraint[]): ConstraintResult[] {
  const results: ConstraintResult[] = [];
  const lists = countListItems(responseText);
  const blocks = fencedBlocks(responseText);

  for (const constraint of constraints) {
    switch (constraint.kind) {
      case "count": {
        const requested = constraint.value ?? 0;
        const items = lists.bullets + lists.numbered + lists.tableRows;
        const observedNoun =
          lists.tableRows > 0 && lists.bullets + lists.numbered === 0
            ? "table rows"
            : lists.bullets > 0 && lists.numbered > 0
              ? "bullet + numbered items"
              : lists.bullets > 0
                ? "bullets"
                : lists.numbered > 0
                  ? "numbered items"
                  : "list items";
        const passed = items === requested;
        results.push({
          constraint,
          status: passed ? "passed" : "violated",
          observed: `${items} ${observedNoun}`,
          message: passed
            ? `Requested ${requested} ${constraint.subject ?? "items"} — found ${items}.`
            : `Requested ${requested} ${constraint.subject ?? "items"} but found ${items} .`,
          severity: "medium",
          why:
            "AI Guard counts list items by looking for bullet/numbered lines and markdown table body rows. Items wrapped in prose are not counted, so treat a mismatch as “needs a look”.",
        });
        break;
      }
      case "table": {
        const md = hasMarkdownTable(responseText);
        const html = hasHtmlTable(responseText);
        results.push({
          constraint,
          status: md || html ? "passed" : "violated",
          observed: md ? "markdown table" : html ? "HTML table" : "no table structure found",
          message: md || html ? "A table was found." : "You asked for a table, but no table structure was detected.",
          severity: "medium",
          why: "Detection uses pipe-row + separator lines for Markdown tables and <table>/<tr> for HTML tables.",
        });
        break;
      }
      case "max-words": {
        const wc = wordCount(responseText);
        const limit = constraint.value ?? 0;
        results.push({
          constraint,
          status: wc <= limit ? "passed" : "violated",
          observed: `${wc} words`,
          message: wc <= limit ? `${wc} words (limit ${limit}).` : `${wc} words exceeds your ${limit}-word limit.`,
          severity: "low",
          why: "Word count uses unicode word tokens; code blocks are counted too, which can inflate long answers.",
        });
        break;
      }
      case "min-words": {
        const wc = wordCount(responseText);
        const limit = constraint.value ?? 0;
        results.push({
          constraint,
          status: wc >= limit ? "passed" : "violated",
          observed: `${wc} words`,
          message: wc >= limit ? `${wc} words (minimum ${limit}).` : `${wc} words is below your ${limit}-word minimum.`,
          severity: "low",
          why: "Word count uses unicode word tokens.",
        });
        break;
      }
      case "language": {
        const wanted = (constraint.subject ?? "").toLowerCase();
        const alias: Record<string, string[]> = {
          javascript: ["javascript", "js", "jsx"],
          typescript: ["typescript", "ts", "tsx"],
          golang: ["go", "golang"],
          bash: ["bash", "sh", "shell"],
          shell: ["bash", "sh", "shell"],
          "c++": ["cpp", "c++"],
          "c#": ["cs", "c#", "csharp"],
        };
        const names = alias[wanted] ?? [wanted];
        const hit = blocks.find((b) => names.some((n) => b.lang.includes(n) || n.includes(b.lang)));
        const inlineHit = new RegExp(`\\b(?:${names.join("|")})\\b`, "i").test(responseText);
        results.push({
          constraint,
          status: hit ? "passed" : inlineHit ? "unverified" : "violated",
          observed: hit ? `\`\`\`${hit.lang} code block` : inlineHit ? "language mentioned, no matching code block" : "no code in the requested language",
          message: hit
            ? `Code block in ${wanted} found.`
            : inlineHit
              ? `${wanted} is mentioned but no code block tagged ${wanted} was found.`
              : `You asked for ${wanted}, but no ${wanted} code block was detected.`,
          severity: "medium",
          why:
            "Language is read from the code-fence info string (```lang). Renamed or unlabelled fences therefore report a mismatch even when the syntax is correct.",
        });
        break;
      }
      case "json": {
        const parsed = tryParseJson(responseText);
        results.push({
          constraint,
          status: parsed.ok ? "passed" : "violated",
          observed: parsed.ok ? "valid JSON" : `invalid JSON (${parsed.error ?? "unknown"})`,
          message: parsed.ok ? "Response contains valid JSON." : `You asked for JSON, but parsing failed: ${parsed.error ?? "unknown"}`,
          severity: "medium",
          why: "JSON is validated with the browser's own JSON.parse — this is a real parse, not a heuristic.",
        });
        break;
      }
      case "numbered-list": {
        results.push({
          constraint,
          status: lists.numbered > 0 ? "passed" : "violated",
          observed: `${lists.numbered} numbered items`,
          message: lists.numbered > 0 ? `${lists.numbered} numbered list items found.` : "You asked for a numbered list, but none was detected.",
          severity: "low",
          why: "A numbered list item is a line starting with “1.”, “1)”, etc.",
        });
        break;
      }
      case "bullet-list": {
        results.push({
          constraint,
          status: lists.bullets > 0 ? "passed" : "violated",
          observed: `${lists.bullets} bullet items`,
          message: lists.bullets > 0 ? `${lists.bullets} bullet items found.` : "You asked for bullet points, but none was detected.",
          severity: "low",
          why: "A bullet item is a line starting with -, *, • or ·.",
        });
        break;
      }
      case "code-block": {
        results.push({
          constraint,
          status: blocks.length > 0 ? "passed" : "violated",
          observed: `${blocks.length} fenced code blocks`,
          message: blocks.length > 0 ? `${blocks.length} code block(s) found.` : "You asked for code, but no fenced code block was detected.",
          severity: "medium",
          why: "Detection counts triple-backtick fenced blocks. Indented-only code is not counted.",
        });
        break;
      }
      case "no-code": {
        results.push({
          constraint,
          status: blocks.length === 0 ? "passed" : "violated",
          observed: `${blocks.length} code blocks`,
          message: blocks.length === 0 ? "No code blocks, as requested." : `You asked for no code, but ${blocks.length} code block(s) are present.`,
          severity: "low",
          why: "Counts triple-backtick fenced blocks and inline `code` spans.",
        });
        break;
      }
      case "sections": {
        const wanted = (constraint.subject ?? "").split("|").map((s) => s.trim().toLowerCase()).filter(Boolean);
        const missing = wanted.filter((w) => !responseText.toLowerCase().includes(w));
        results.push({
          constraint,
          status: missing.length === 0 ? "passed" : "violated",
          observed: missing.length === 0 ? "all sections present" : `missing: ${missing.join(", ")}`,
          message:
            missing.length === 0
              ? `All requested sections are present (${wanted.join(", ")}).`
              : `These requested sections were not found: ${missing.join(", ")}.`,
          severity: "medium",
          why: "Presence is checked by literal (case-insensitive) substring match for each requested section name.",
        });
        break;
      }
      default:
        break;
    }
  }
  return results;
}
