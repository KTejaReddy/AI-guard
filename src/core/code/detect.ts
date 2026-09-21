/**
 * Code detection.
 *
 * Finds fenced and inline code in AI responses, identifies the language from the
 * fence info string or (when absent) from deterministic lexical fingerprints.
 */

export interface CodeBlock {
  id: string;
  /** Language id from the fence, lowercased, or "unknown". */
  language: string;
  /** How the language was determined. */
  languageSource: "fence" | "heuristic" | "unknown";
  code: string;
  /** Character offset in the source text. */
  index: number;
  /** Number of lines. */
  lines: number;
  /** Fence info string as written. */
  info: string;
}

export const SUPPORTED_STATIC_LANGUAGES = ["json", "javascript", "typescript", "jsx", "tsx", "html", "css", "yaml", "sql"] as const;

/**
 * Fenced code block matcher.
 *
 * Only spaces/tabs may separate the fence from its info string: using `\s*` there
 * would let the opening line swallow the first line of an *unlabelled* block
 * ("```\n{\"a\": 1}\n```" → info "{\"a\": 1}", body "```").
 */
const FENCE_RE = /(^|\n)(`{3,}|~{3,})[ \t]*([^\n`]*)[ \t]*\r?\n([\s\S]*?)(?:\r?\n[ \t]*\2|\r?\n?$)/g;

const LANGUAGE_ALIASES: Record<string, string> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  node: "javascript",
  ts: "typescript",
  py: "python",
  python3: "python",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ps1: "powershell",
  pwsh: "powershell",
  yml: "yaml",
  golang: "go",
  rs: "rust",
  "c++": "cpp",
  cxx: "cpp",
  cs: "csharp",
  "c#": "csharp",
  htm: "html",
  md: "markdown",
  dockerfile: "docker",
  postgres: "sql",
  postgresql: "sql",
  mysql: "sql",
  sqlite: "sql",
  jsx: "jsx",
  tsx: "tsx",
  text: "plaintext",
  txt: "plaintext",
};

const HEURISTIC_SIGNALS: Array<{ language: string; tests: RegExp[]; score: number }> = [
  { language: "json", tests: [/^\s*[{[]/, /"\s*:\s*("|\d|true|false|null|\[|\{)/], score: 2 },
  { language: "typescript", tests: [/\b(?:interface|type)\s+\w+\s*=|:\s*(?:string|number|boolean|void)\b/, /\bimport\s+type\b/, /<[A-Z]\w*>/], score: 2 },
  { language: "python", tests: [/^\s*(?:def|class)\s+\w+.*:\s*$/m, /^\s*(?:from\s+[\w.]+\s+)?import\s+\w+/m, /\bself\b|\bNone\b|\bTrue\b|\bFalse\b|\belif\b/], score: 2 },
  { language: "javascript", tests: [/\b(?:const|let|var)\s+\w+\s*=/, /=>/, /\brequire\(|module\.exports|export\s+(?:default|const)/, /\bconsole\.log\(/], score: 2 },
  { language: "sql", tests: [/\bSELECT\b[\s\S]{0,80}\bFROM\b/i, /\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|CREATE\s+TABLE)\b/i], score: 3 },
  { language: "html", tests: [/<!DOCTYPE html>/i, /<html[\s>]/i, /<\/(?:div|span|body|head)>/i], score: 3 },
  { language: "css", tests: [/[.#]?\w[\w-]*\s*\{[^}]*:[^}]*;/, /@media\s*\(/], score: 2 },
  { language: "yaml", tests: [/^\s*[\w-]+:\s+\S+/m, /^\s*-\s+\w+/m], score: 1 },
  { language: "shell", tests: [/^#!\/(?:bin|usr\/bin)\/(?:ba|z)?sh/m, /\b(?:sudo|apt-get|chmod|export\s+\w+=)/], score: 2 },
  { language: "powershell", tests: [/\b(?:Get|Set|New|Remove)-\w+/, /\$\w+\s*=/, /\bparam\s*\(/], score: 2 },
  { language: "go", tests: [/\bfunc\s+\w+\(/, /\bpackage\s+main\b/, /:=/], score: 2 },
  { language: "rust", tests: [/\bfn\s+\w+\(/, /\blet\s+mut\b/, /\buse\s+std::/], score: 2 },
  { language: "java", tests: [/\bpublic\s+class\s+\w+/, /\bSystem\.out\.println/, /\bpublic\s+static\s+void\s+main/], score: 3 },
  { language: "csharp", tests: [/\busing\s+System(?:\.\w+)*;/, /\bpublic\s+class\s+\w+\s*\{/, /\bConsole\.WriteLine/], score: 3 },
  { language: "cpp", tests: [/#include\s*</, /\bstd::/, /\bint\s+main\s*\(/], score: 3 },
  { language: "php", tests: [/<\?php/, /\$\w+\s*=\s*[^=]/], score: 3 },
  { language: "ruby", tests: [/\bdef\s+\w+[\s(]/, /\bend\s*$/m, /\bputs\b|\brequire\s+['"]/], score: 2 },
];

export function normalizeLanguage(info: string): string {
  const raw = info.trim().toLowerCase().split(/[\s{]/)[0] ?? "";
  if (!raw) return "unknown";
  return LANGUAGE_ALIASES[raw] ?? raw;
}

/** Guess a language from the code itself (deterministic scoring). */
export function detectLanguage(code: string): { language: string; source: "heuristic" | "unknown"; confidence: number } {
  if (code.trim().length < 8) return { language: "unknown", source: "unknown", confidence: 0 };
  let best: { language: string; score: number } | null = null;
  for (const signal of HEURISTIC_SIGNALS) {
    let hits = 0;
    for (const test of signal.tests) if (test.test(code)) hits++;
    if (hits === 0) continue;
    const score = hits * signal.score;
    if (!best || score > best.score) best = { language: signal.language, score };
  }
  if (!best) return { language: "unknown", source: "unknown", confidence: 0 };
  const confidence = Math.min(0.95, 0.4 + best.score * 0.12);
  return { language: best.language, source: "heuristic", confidence };
}

/** Extract fenced code blocks (plus unlabelled blocks) from a response. */
export function extractCodeBlocks(text: string): CodeBlock[] {
  const out: CodeBlock[] = [];
  const re = new RegExp(FENCE_RE.source, FENCE_RE.flags);
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    const info = (m[3] ?? "").trim();
    const code = m[4] ?? "";
    if (code.trim().length === 0) {
      if (m.index === re.lastIndex) re.lastIndex++;
      continue;
    }
    const fromFence = normalizeLanguage(info);
    const heuristic = fromFence === "unknown" || fromFence === "" ? detectLanguage(code) : null;
    const language = fromFence === "unknown" || fromFence === "" ? heuristic!.language : fromFence;
    out.push({
      id: `code_${i++}`,
      language,
      languageSource: fromFence !== "unknown" && fromFence !== "" ? "fence" : heuristic!.source,
      code,
      index: m.index,
      lines: code.split(/\r?\n/).length,
      info,
    });
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

/** Inline code spans (single backticks), useful for artifact extraction. */
export function extractInlineCode(text: string): string[] {
  const out: string[] = [];
  const re = /`([^`\n]{1,80})`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push(m[1]);
  }
  return out;
}
