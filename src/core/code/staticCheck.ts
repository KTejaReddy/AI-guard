/**
 * Static code checking.
 *
 * Everything here is deterministic and offline: real parsers where the browser
 * provides one (JSON), bracket/quote structure analysis for the rest, plus a
 * curated table of dangerous API patterns. Languages without a safe checker are
 * reported as "static verification unavailable" instead of being faked.
 */

import type { CodeBlock } from "./detect";
import { SUPPORTED_STATIC_LANGUAGES } from "./detect";

export type CodeIssueLevel = "info" | "warning" | "error" | "danger";

export interface CodeIssue {
  id: string;
  level: CodeIssueLevel;
  kind: "syntax" | "structure" | "dangerous-pattern" | "style-hint" | "capability";
  message: string;
  line: number | null;
  excerpt: string;
  why: string;
}

export interface CodeCheckResult {
  blockId: string;
  language: string;
  /** True when AI Guard has a real checker for this language. */
  fullySupported: boolean;
  /** True when only structural heuristics were possible. */
  heuristicOnly: boolean;
  parsedOk: boolean | null;
  /** Real parse error message (JSON) when available. */
  parseError: string | null;
  issues: CodeIssue[];
  note: string | null;
  summary: string;
}

interface DangerPattern {
  id: string;
  pattern: RegExp;
  level: CodeIssueLevel;
  languages: string[] | "all";
  message: string;
  why: string;
}

const DANGEROUS_PATTERNS: DangerPattern[] = [
  {
    id: "eval",
    pattern: /\beval\s*\(|new\s+Function\s*\(|setTimeout\s*\(\s*["'`]/g,
    level: "danger",
    languages: ["javascript", "typescript", "jsx", "tsx", "html"],
    message: "Dynamic code execution (eval / new Function) detected.",
    why: "Evaluating strings as code allows injected text to run with the page's privileges.",
  },
  {
    id: "child-process",
    pattern: /\bchild_process\b|\bexecSync\s*\(|\bspawnSync\s*\(|\bexec\s*\(\s*[`"']/g,
    level: "danger",
    languages: ["javascript", "typescript"],
    message: "Shell command execution from Node.js detected.",
    why: "Running shell commands from generated code can modify or delete files on your machine.",
  },
  {
    id: "python-exec",
    pattern: /\b(?:exec|eval)\s*\(|\bos\.system\s*\(|\bsubprocess\.(?:run|call|Popen|check_output)\s*\(|\bpickle\.loads?\s*\(/g,
    level: "danger",
    languages: ["python"],
    message: "Command execution / unsafe deserialization detected.",
    why: "os.system and subprocess run shell commands; pickle can execute code while unpickling untrusted data.",
  },
  {
    id: "sql-concat",
    pattern: /\b(?:execute|query|raw)\s*\(\s*[`"'].*\$\{|\b(?:execute|query)\s*\(\s*(?:f?["'][^"']*%s[^"']*["']\s*%|["'][^"']*["']\s*\+)/g,
    level: "warning",
    languages: ["javascript", "typescript", "python", "sql"],
    message: "SQL appears to be built with string concatenation/interpolation.",
    why: "Interpolating values into SQL is the classic injection vulnerability; use parameterised queries.",
  },
  {
    id: "destructive-sql",
    pattern: /\bDROP\s+(?:DATABASE|TABLE|SCHEMA)\b|\bTRUNCATE\s+TABLE\b|\bDELETE\s+FROM\s+\w+\s*(?:;|$)/gi,
    level: "danger",
    languages: ["sql"],
    message: "Destructive SQL statement present.",
    why: "These statements delete data irreversibly.",
  },
  {
    id: "hardcoded-secret",
    pattern: /(?:api[_-]?key|secret|password|token)\s*[:=]\s*["'][A-Za-z0-9_\-/+=]{12,}["']/gi,
    level: "danger",
    languages: "all",
    message: "Hard-coded credential assigned in code.",
    why: "Secrets in source code leak as soon as the code is shared or committed.",
  },
  {
    id: "weak-hash",
    pattern: /\b(?:md5|sha1)\b|MessageDigest\.getInstance\s*\(\s*["'](?:MD5|SHA-?1)["']/gi,
    level: "warning",
    languages: "all",
    message: "Weak hash function (MD5/SHA-1) used.",
    why: "Both are considered broken for security purposes; use SHA-256 or better.",
  },
  {
    id: "insecure-random",
    pattern: /\bMath\.random\s*\(|\brandom\.random\s*\(|\brand\s*\(/g,
    level: "warning",
    languages: ["javascript", "typescript", "python", "php", "c"],
    message: "Non-cryptographic randomness used.",
    why: "Math.random / random.random are predictable; use crypto.getRandomValues or secrets.",
  },
  {
    id: "http-url",
    pattern: /["']http:\/\/[a-z0-9.-]+/gi,
    level: "warning",
    languages: "all",
    message: "Plain HTTP URL embedded in code.",
    why: "Traffic over http can be modified in transit; prefer https.",
  },
  {
    id: "rm-rf",
    pattern: /\brm\s+-rf\b|\bdel\s+\/[sq]\b|\bformat\s+[a-z]:/gi,
    level: "danger",
    languages: "all",
    message: "Destructive delete/format command inside code.",
    why: "This deletes data irreversibly if the code runs.",
  },
  {
    id: "cors-wildcard",
    pattern: /Access-Control-Allow-Origin'\s*,\s*['"]\*|cors\s*\(\s*\{\s*origin\s*:\s*["']\*["']/g,
    level: "warning",
    languages: ["javascript", "typescript"],
    message: "Permissive CORS wildcard configured.",
    why: "Allowing every origin to call the API weakens browser protections.",
  },
  {
    id: "innerhtml",
    pattern: /\.innerHTML\s*=|document\.write\s*\(|dangerouslySetInnerHTML/g,
    level: "warning",
    languages: ["javascript", "typescript", "jsx", "tsx"],
    message: "Raw HTML injection sink used.",
    why: "Assigning untrusted strings to innerHTML enables XSS; prefer text nodes or sanitisation.",
  },
];

const BRACKETS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

interface ScanState {
  stack: string[];
  line: number;
  inString: string | null;
  inTemplate: boolean;
  inLineComment: boolean;
  inBlockComment: boolean;
  escaped: boolean;
}

/** Structural check: balanced brackets, terminated strings/comments. */
export function checkStructure(code: string, language: string): CodeIssue[] {
  const issues: CodeIssue[] = [];
  const state: ScanState = {
    stack: [],
    line: 1,
    inString: null,
    inTemplate: false,
    inLineComment: false,
    inBlockComment: false,
    escaped: false,
  };
  const supportsLineComment = ["javascript", "typescript", "jsx", "tsx", "go", "rust", "java", "csharp", "cpp", "c", "php", "shell", "powershell", "sql", "yaml", "swift", "kotlin"].includes(language);
  const supportsBlockComment = supportsLineComment && !["sql", "yaml", "shell", "powershell"].includes(language);
  const supportsTemplate = ["javascript", "typescript", "jsx", "tsx"].includes(language);
  const hashComment = ["python", "shell", "yaml", "ruby", "powershell"].includes(language);

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === "\n") {
      state.line++;
      state.inLineComment = false;
      state.escaped = false;
      if (state.inString && state.inString !== "`") {
        // unterminated string at end of line
        issues.push({
          id: `structure:${state.line}`,
          level: "error",
          kind: "structure",
          message: `String opened with ${state.inString} is never closed on line ${state.line}.`,
          line: state.line,
          excerpt: lineText(code, state.line),
          why: "AI Guard tracks string delimiters line by line; an unterminated string breaks any language.",
        });
        state.inString = null;
      }
      continue;
    }
    if (state.inLineComment) continue;
    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        i++;
      }
      continue;
    }
    if (state.inString) {
      if (state.escaped) {
        state.escaped = false;
        continue;
      }
      if (ch === "\\") {
        state.escaped = true;
        continue;
      }
      if (ch === state.inString) {
        state.inString = null;
      }
      continue;
    }
    if (supportsLineComment && ch === "/" && next === "/") {
      state.inLineComment = true;
      i++;
      continue;
    }
    if (supportsBlockComment && ch === "/" && next === "*") {
      state.inBlockComment = true;
      i++;
      continue;
    }
    if (hashComment && ch === "#") {
      state.inLineComment = true;
      continue;
    }
    if (ch === '"' || ch === "'" || (supportsTemplate && ch === "`")) {
      state.inString = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      state.stack.push(ch);
      continue;
    }
    if (BRACKETS[ch]) {
      const expected = BRACKETS[ch];
      const actual = state.stack.pop();
      if (actual !== expected) {
        issues.push({
          id: `structure:${state.line}:${i}`,
          level: "error",
          kind: "structure",
          message: `Unbalanced “${ch}” on line ${state.line}${actual ? ` (expected to close “${actual}”)` : ""}.`,
          line: state.line,
          excerpt: lineText(code, state.line),
          why: "Brackets must be balanced for code to parse; AI Guard scans the raw characters.",
        });
      }
    }
  }
  if (state.inString) {
    issues.push({
      id: "structure:open-string",
      level: "error",
      kind: "structure",
      message: `String opened with ${state.inString} is never closed.`,
      line: null,
      excerpt: "",
      why: "The end of the code was reached while still inside a string literal.",
    });
  }
  if (state.stack.length > 0) {
    issues.push({
      id: "structure:unclosed",
      level: "error",
      kind: "structure",
      message: `${state.stack.length} unclosed bracket(s): ${state.stack.slice(-6).join(" ")}.`,
      line: null,
      excerpt: "",
      why: "The code ends with brackets still open, which will not compile or run.",
    });
  }
  return issues;
}

function lineText(code: string, line: number): string {
  const lines = code.split(/\r?\n/);
  return (lines[line - 1] ?? "").trim().slice(0, 160);
}

/** Pattern-based dangerous code check. */
export function checkDangerousPatterns(code: string, language: string): CodeIssue[] {
  const issues: CodeIssue[] = [];
  const lines = code.split(/\r?\n/);
  for (const rule of DANGEROUS_PATTERNS) {
    if (rule.languages !== "all" && !rule.languages.includes(language)) continue;
    const re = new RegExp(rule.pattern.source, rule.pattern.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(code)) !== null) {
      const line = code.slice(0, m.index).split(/\r?\n/).length;
      issues.push({
        id: `${rule.id}:${m.index}`,
        level: rule.level,
        kind: rule.id === "destructive-sql" || rule.id === "rm-rf" ? "dangerous-pattern" : rule.id === "hardcoded-secret" ? "dangerous-pattern" : "style-hint",
        message: rule.message,
        line,
        excerpt: (lines[line - 1] ?? "").trim().slice(0, 160),
        why: rule.why,
      });
      if (m.index === re.lastIndex) re.lastIndex++;
      if (issues.length > 40) break;
    }
  }
  return issues;
}

/** Parse JSON with the browser's own parser (a real check, not a heuristic). */
export function checkJson(code: string): { ok: boolean; error: string | null } {
  try {
    JSON.parse(code);
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Run every static check AI Guard can perform without executing the code.
 * Unsupported languages return `heuristicOnly: true` with an explicit note.
 */
export function checkCodeBlock(block: CodeBlock): CodeCheckResult {
  const language = block.language;
  const supported = (SUPPORTED_STATIC_LANGUAGES as readonly string[]).includes(language);
  const issues: CodeIssue[] = [];
  let parsedOk: boolean | null = null;
  let parseError: string | null = null;

  if (language === "json") {
    const result = checkJson(block.code);
    parsedOk = result.ok;
    parseError = result.error;
    if (!result.ok) {
      issues.push({
        id: "json:parse",
        level: "error",
        kind: "syntax",
        message: `Invalid JSON: ${result.error}`,
        line: null,
        excerpt: "",
        why: "The browser's own JSON.parse rejected this text, so the block is definitely not valid JSON.",
      });
    }
  } else if (["javascript", "typescript", "jsx", "tsx", "html", "css", "yaml", "sql"].includes(language)) {
    issues.push(...checkStructure(block.code, language));
  } else if (language === "unknown" || language === "plaintext") {
    issues.push({
      id: "code:unknown-language",
      level: "info",
      kind: "capability",
      message: "Language could not be identified, so only generic pattern checks were applied.",
      line: null,
      excerpt: "",
      why: "Without a language tag or recognisable syntax, AI Guard limits itself to language-agnostic checks.",
    });
  } else {
    issues.push({
      id: `code:unsupported-${language}`,
      level: "info",
      kind: "capability",
      message: `ℹ️ Static verification unavailable for this language (${language}). Pattern scanning only.`,
      line: null,
      excerpt: "",
      why:
        "AI Guard has no parser for this language, and it will not pretend to validate syntax it cannot check. " +
        "Dangerous-pattern scanning still runs, and JavaScript can be checked for real in the built-in sandbox.",
    });
  }

  issues.push(...checkDangerousPatterns(block.code, language.slice(0) === "" ? "unknown" : language));

  const deduped = dedupeIssues(issues);
  const errors = deduped.filter((i) => i.level === "error").length;
  const dangers = deduped.filter((i) => i.level === "danger").length;
  const warnings = deduped.filter((i) => i.level === "warning").length;
  const exact = language === "json";

  return {
    blockId: block.id,
    language,
    fullySupported: exact || supported,
    heuristicOnly: !exact,
    parsedOk,
    parseError,
    issues: deduped,
    note: exact
      ? parseError
        ? `JSON.parse rejected this block: ${parseError}`
        : "JSON was validated with the browser's real JSON parser (JSON.parse)."
      : supported
        ? "Structure was analysed by character scanning; no language parser was run, so this is not a compile check. JavaScript can be parsed for real in the audit panel's sandbox."
        : null,
    summary:
      errors + dangers + warnings === 0
        ? `No static issues found in ${language} block (${block.lines} lines).`
        : `${errors} error(s), ${dangers} dangerous pattern(s), ${warnings} warning(s) in ${language} block.`,
  };
}

function dedupeIssues(issues: CodeIssue[]): CodeIssue[] {
  const seen = new Set<string>();
  const out: CodeIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.kind}:${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out.sort((a, b) => (a.line ?? 9999) - (b.line ?? 9999));
}

/** Check every code block in a response. */
export function checkAllCodeBlocks(blocks: CodeBlock[]): CodeCheckResult[] {
  return blocks.map(checkCodeBlock);
}
