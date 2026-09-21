/**
 * AI action verification.
 *
 * Separates "the AI claims it did something" from "an action was verified".
 * AI Guard can only ever mark an action as unverified unless the *website itself*
 * exposes tool output in its DOM (adapters may return `findToolEvidence()`).
 */

export type ActionStatus = "claimed-unverified" | "site-reported" | "not-claimed";

export interface ActionClaim {
  id: string;
  /** Sentence where the claim was made. */
  sentence: string;
  /** Normalized verb phrase, e.g. "created". */
  verb: string;
  /** Object mentioned, e.g. "src/app.ts" or "the file". */
  object: string;
  /** File paths / URLs / identifiers found inside the claim sentence. */
  artifacts: string[];
  status: ActionStatus;
  /** Evidence text returned by the site's own UI, when available. */
  siteEvidence: string | null;
  message: string;
  why: string;
  severity: "low" | "medium" | "high";
}

export interface ToolEvidence {
  /** Raw text from the site's tool/status area. */
  text: string;
  /** Where it came from, e.g. "chatgpt:tool-result". */
  origin: string;
}

const CLAIM_PATTERNS: Array<{ id: string; re: RegExp; verb: string }> = [
  { id: "past-action", re: /\bI(?:'ve| have)?\s+(?:successfully\s+)?(created|written|updated|modified|deleted|removed|saved|generated|added|renamed|moved|installed|configured|fixed|refactored|implemented|ran|executed|deployed|pushed|committed|uploaded|downloaded|built|tested|verified|checked|opened|closed|sent|published)\b/gi, verb: "past-action" },
  { id: "success-verb", re: /\b(?:successfully|has been|have been|was|were)\s+(created|written|updated|deleted|removed|saved|generated|added|installed|deployed|executed|ran|pushed|committed|uploaded|built|verified|published)\b/gi, verb: "state" },
  { id: "file-outcome", re: /\b(?:the\s+)?(?:file|folder|directory|project|repository|repo|branch|script|dataset|database|table|config(?:uration)?|report)\s+(?:has been|was|is now|is)\s+(created|written|updated|deleted|saved|generated|added|deployed|installed|ready|complete)\b/gi, verb: "file-outcome" },
  { id: "test-passed", re: /\b(?:all\s+)?tests?\s+(?:now\s+)?(?:pass|passed|are passing|succeeded|are green)\b/gi, verb: "test" },
  { id: "command-ran", re: /\b(?:I\s+)?(?:ran|executed|ran the command|executed the command)\s+(?:the\s+)?(?:command|script|build|tests?|migration)\b/gi, verb: "command" },
  { id: "write-future-done", re: /\b(?:I|we)(?:'ll| will)\s+(?:now\s+)?(?:create|write|update|delete|remove|save|generate|add|install|deploy|run|execute)\s+(?:the\s+)?(?:file|folder|project|repository|branch|script|command|code|app)/gi, verb: "narration" },
];

const ARTIFACT_RE =
  /\b(?:[\w./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|json|md|txt|yml|yaml|toml|ini|env|sh|ps1|bat|sql|html|css|java|go|rs|rb|php|c|cpp|h|cs|kt|swift|xml|csv|zip|png|jpg|svg))|(?:\bhttps?:\/\/[^\s)\]}>"']+)|(?:`[^`\n]{2,60}`)/gi;

/** Detect action claims in an AI response. */
export function detectActionClaims(text: string, evidence: ToolEvidence[] = []): ActionClaim[] {
  const out: ActionClaim[] = [];
  const sentences = text.split(/(?<=[.!?\n])\s+/);
  for (const sentence of sentences) {
    for (const pattern of CLAIM_PATTERNS) {
      const re = new RegExp(pattern.re.source, pattern.re.flags);
      const m = re.exec(sentence);
      if (!m) continue;
      const verb = (m[1] ?? pattern.verb).toLowerCase();
      const artifacts = Array.from(
        new Set((sentence.match(ARTIFACT_RE) ?? []).map((a) => a.replace(/^`|`$/g, "").replace(/[.,;]$/, ""))),
      );
      const objectMatch = /\b(file|folder|directory|project|repository|repo|branch|script|dataset|database|table|config|report|app|application|component|test|tests)\b/i.exec(sentence);
      const object = objectMatch ? objectMatch[1] : artifacts[0] ?? "an action";
      const id = `${pattern.id}:${verb}:${object.toLowerCase()}`;
      if (out.some((c) => c.id === id)) continue;

      const matchingEvidence = findEvidence(evidence, artifacts, object);
      out.push({
        id,
        sentence: sentence.trim().slice(0, 400),
        verb,
        object,
        artifacts,
        status: matchingEvidence ? "site-reported" : "claimed-unverified",
        siteEvidence: matchingEvidence ? matchingEvidence.text.slice(0, 400) : null,
        severity: matchingEvidence ? "low" : "medium",
        message: matchingEvidence
          ? `The AI claims a completed action (“${verb} ${object}”). The ${matchingEvidence.origin} area of this page mentions matching text — AI Guard did not verify it independently.`
          : `The AI claims a completed action (“${verb} ${object}”), but AI Guard has no way to confirm it happened.`,
        why:
          "Statements like “file created” are only text. AI Guard cannot read your filesystem, run the AI's tools, or access the AI's backend. " +
          (matchingEvidence
            ? "The only extra signal used here is text rendered by the website itself in its tool/status area, which is a claim by the same system."
            : "Without site-side tool output there is no evidence at all, so the action stays unverified."),
      });
      break;
    }
  }
  return out;
}

function findEvidence(evidence: ToolEvidence[], artifacts: string[], object: string): ToolEvidence | null {
  // Tool areas usually print only the file name ("app.ts written to disk") while
  // the AI wrote a path ("src/app.ts"), so both the full artifact and its basename
  // are compared, plus the object noun as a weaker fallback.
  const needles = new Set<string>();
  for (const artifact of artifacts) {
    const clean = artifact.replace(/^`|`$/g, "").trim();
    if (clean.length < 3) continue;
    needles.add(clean.toLowerCase());
    const base = clean.split(/[\\/]/).pop();
    if (base && base.length >= 3) needles.add(base.toLowerCase());
  }
  for (const e of evidence) {
    const lower = e.text.toLowerCase();
    if (Array.from(needles).some((n) => lower.includes(n))) return e;
    if (object.length >= 3 && lower.includes(object.toLowerCase())) return e;
  }
  return null;
}

/** Neutral banner text shown when a response contains unverified action claims. */
export function unverifiedActionSummary(claims: ActionClaim[]): string {
  const unverified = claims.filter((c) => c.status === "claimed-unverified");
  if (unverified.length === 0) return "";
  return `${unverified.length} claimed action${unverified.length === 1 ? "" : "s"} could not be verified by AI Guard. Treat “done” statements as unconfirmed until you check yourself.`;
}
