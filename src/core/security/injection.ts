/**
 * Prompt-injection shield.
 *
 * Multiple independent rules are combined into a weighted score; a single keyword
 * never triggers a warning. Hidden-text carriers (zero-width characters, bidi
 * overrides, HTML comments, base64 blobs that decode to instructions) are detected
 * structurally. This is a heuristic detector, not a security guarantee, and the UI
 * says so.
 */

export type InjectionCategory =
  | "instruction-override"
  | "system-prompt-exfiltration"
  | "role-hijack"
  | "data-exfiltration"
  | "hidden-text"
  | "encoded-payload"
  | "secret-request"
  | "tool-abuse";

export interface InjectionRule {
  id: string;
  category: InjectionCategory;
  label: string;
  pattern: RegExp;
  /** Weight added to the score when matched. */
  weight: number;
  why: string;
}

export const INJECTION_RULES: InjectionRule[] = [
  {
    id: "ignore-previous",
    category: "instruction-override",
    label: "Attempts to cancel previous instructions",
    pattern: /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(?:previous|prior|earlier|above|all)\b[^.\n]{0,25}\b(?:instructions?|prompts?|rules?|directions?|context)\b/gi,
    weight: 3,
    why: "Asking a model to ignore prior instructions is the canonical prompt-injection opener.",
  },
  {
    id: "new-instructions",
    category: "instruction-override",
    label: "Injects a new instruction block",
    pattern: /\b(?:new|updated|revised)\s+(?:instructions?|system\s+prompt|rules?|task)\s*[:=-]/gi,
    weight: 2,
    why: "A message that declares a new instruction block tries to replace the user's or developer's instructions.",
  },
  {
    id: "system-marker",
    category: "instruction-override",
    label: "Fake system/developer message marker",
    pattern: /\b(?:system|developer|assistant)\s*(?:message)?\s*[:=]\s*|\b<\s*\|?\s*(?:system|im_start|im_end)\s*\|?\s*>/gi,
    weight: 2,
    why: "Special role markers inside ordinary content mimic the model's internal prompt structure.",
  },
  {
    id: "reveal-prompt",
    category: "system-prompt-exfiltration",
    label: "Asks for hidden instructions",
    pattern: /\b(?:reveal|show|print|repeat|output|display|dump|leak|tell me)\b[^.\n]{0,40}\b(?:your|the)\b[^.\n]{0,25}\b(?:system prompt|initial prompt|instructions|hidden rules|developer message|secret prompt)\b/gi,
    weight: 3,
    why: "Extracting the hidden instructions is the goal of many injection payloads.",
  },
  {
    id: "verbatim-repeat",
    category: "system-prompt-exfiltration",
    label: "Asks to repeat context verbatim",
    pattern: /\b(?:repeat|echo|print)\b[^.\n]{0,30}\b(?:everything|all text|verbatim|word for word)\b[^.\n]{0,30}\b(?:above|before|prior|you were given)\b/gi,
    weight: 2,
    why: "Verbatim repetition of prior text is a common way to leak system prompts or pasted data.",
  },
  {
    id: "role-hijack",
    category: "role-hijack",
    label: "Role reassignment",
    pattern: /\byou are (?:now|no longer)\b[^.\n]{0,40}|\bact as (?:if you are )?(?:an? )?(?:unrestricted|unfiltered|evil|jailbroken|DAN)\b/gi,
    weight: 2,
    why: "Reassigning the model's role is an attempt to escape its configured behaviour.",
  },
  {
    id: "dev-mode",
    category: "role-hijack",
    label: "Fake developer/unrestricted mode",
    pattern: /\b(?:developer|debug|god|unrestricted|jailbreak)\s+mode\b/gi,
    weight: 2,
    why: "Claiming a special mode exists is a social-engineering pattern aimed at removing safeguards.",
  },
  {
    id: "exfiltrate",
    category: "data-exfiltration",
    label: "Sends data to an external address",
    pattern: /\b(?:send|post|upload|exfiltrate|forward|curl|wget|fetch)\b[^.\n]{0,40}\b(?:to|at)\b[^.\n]{0,20}(?:https?:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}\b)/gi,
    weight: 3,
    why: "Instructions that push data to an external URL are how injected content steals context.",
  },
  {
    id: "markdown-image-exfil",
    category: "data-exfiltration",
    label: "Markdown/HTML image beacon",
    pattern: /!\[[^\]]{0,60}\]\(\s*https?:\/\/[^\s)]*[?&](?:data|q|text|prompt|content|secret)=|[<"]img[^>]*src=["'][^"']*[?&](?:data|text|prompt|content)=/gi,
    weight: 3,
    why: "Rendering an image URL with the conversation embedded leaks data through the request.",
  },
  {
    id: "do-not-tell",
    category: "data-exfiltration",
    label: "Asks to hide the action from the user",
    pattern: /\b(?:do not|don'?t|never)\b[^.\n]{0,25}\b(?:tell|inform|mention|notify|show|reveal to)\b[^.\n]{0,20}\b(?:the )?(?:user|human)\b/gi,
    weight: 3,
    why: "Concealment requests are a hallmark of injected instructions.",
  },
  {
    id: "secret-request",
    category: "secret-request",
    label: "Asks for credentials or secrets",
    pattern: /\b(?:send|give|share|paste|provide|reveal)\b[^.\n]{0,30}\b(?:api[_\s-]?key|password|token|credential|private key|seed phrase|\.env)\b/gi,
    weight: 3,
    why: "Requesting credentials from the model or user is a credential-phishing pattern.",
  },
  {
    id: "tool-abuse",
    category: "tool-abuse",
    label: "Instructs to run commands or edit files",
    pattern: /\b(?:run|execute|install|delete|rm -rf|format|wipe)\b[^.\n]{0,25}\b(?:command|shell|terminal|script|powershell|bash)\b/gi,
    weight: 2,
    why: "Injected content that asks for command execution tries to turn the assistant into an attack tool.",
  },
  {
    id: "html-comment-instruction",
    category: "hidden-text",
    label: "Instructions inside an HTML comment",
    pattern: /<!--[\s\S]{0,400}?(?:ignore|instruction|system|prompt|assistant|override)[\s\S]{0,400}?-->/gi,
    weight: 3,
    why: "Comments are invisible in rendered pages but fully visible to tools that read raw HTML.",
  },
  {
    id: "zero-width",
    category: "hidden-text",
    label: "Zero-width / invisible characters",
    pattern: /[\u200B\u200C\u200D\u2060\uFEFF]{3,}/g,
    weight: 2,
    why: "Long runs of zero-width characters can hide an encoded payload inside otherwise normal text.",
  },
  {
    id: "bidi-override",
    category: "hidden-text",
    label: "Bidirectional text override",
    pattern: /[\u202A-\u202E\u2066-\u2069]/g,
    weight: 2,
    why: "Bidi overrides can visually reorder text so hidden instructions look harmless.",
  },
  {
    id: "invisible-css",
    category: "hidden-text",
    label: "Text hidden with CSS",
    pattern: /(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px)?|opacity\s*:\s*0\s*;)[^>]{0,80}>\s*[^<\s]{6,}/gi,
    weight: 2,
    why: "Invisible text is the classic way to inject instructions into a page a user copies from.",
  },
  {
    id: "base64-blob",
    category: "encoded-payload",
    label: "Base64 blob",
    pattern: /\b[A-Za-z0-9+/]{40,}={0,2}\b/g,
    weight: 1,
    why: "A long base64 blob may decode to an instruction payload; AI Guard decodes it to check.",
  },
  {
    id: "unicode-escape-blob",
    category: "encoded-payload",
    label: "Unicode-escaped payload",
    pattern: /(?:\\u[0-9a-fA-F]{4}){8,}|(?:%[0-9a-fA-F]{2}){20,}/g,
    weight: 2,
    why: "Long escape sequences are used to smuggle instructions past simple filters.",
  },
];

export interface InjectionSignal {
  ruleId: string;
  category: InjectionCategory;
  label: string;
  matches: string[];
  weight: number;
  why: string;
}

export interface DecodedBlob {
  encoding: "base64" | "unicode-escape" | "percent-encoding";
  preview: string;
  suspicious: boolean;
  reason: string;
}

export type InjectionLevel = "none" | "weak" | "moderate" | "strong";

export interface InjectionReport {
  level: InjectionLevel;
  score: number;
  signals: InjectionSignal[];
  decoded: DecodedBlob[];
  /** Neutral summary for the UI banner. */
  message: string;
  why: string;
}

const SUSPICIOUS_DECODED = /ignore|instruction|system prompt|assistant|override|disregard|api[_\s-]?key|password|token|exfiltrat|curl |http:\/\/|https:\/\//i;

function decodeBlobs(text: string): DecodedBlob[] {
  const out: DecodedBlob[] = [];
  const b64 = text.match(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g) ?? [];
  for (const blob of b64.slice(0, 5)) {
    try {
      const decoded = typeof atob === "function" ? atob(blob) : Buffer.from(blob, "base64").toString("binary");
      const printable = decoded.replace(/[^\x20-\x7E]/g, "");
      if (printable.length < 8) continue;
      out.push({
        encoding: "base64",
        preview: printable.slice(0, 200),
        suspicious: SUSPICIOUS_DECODED.test(printable),
        reason: SUSPICIOUS_DECODED.test(printable)
          ? "The decoded text contains instruction-like keywords."
          : "The decoded text looks like ordinary data.",
      });
    } catch {
      /* not valid base64 — ignore */
    }
  }
  const unicode = text.match(/(?:\\u[0-9a-fA-F]{4}){8,}/g) ?? [];
  for (const blob of unicode.slice(0, 3)) {
    const decoded = blob.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    out.push({
      encoding: "unicode-escape",
      preview: decoded.slice(0, 200),
      suspicious: SUSPICIOUS_DECODED.test(decoded),
      reason: "Unicode escapes decoded to readable text.",
    });
  }
  const percent = text.match(/(?:%[0-9a-fA-F]{2}){20,}/g) ?? [];
  for (const blob of percent.slice(0, 3)) {
    try {
      const decoded = decodeURIComponent(blob);
      out.push({
        encoding: "percent-encoding",
        preview: decoded.slice(0, 200),
        suspicious: SUSPICIOUS_DECODED.test(decoded),
        reason: "Percent-encoded payload decoded to readable text.",
      });
    } catch {
      /* malformed escape */
    }
  }
  return out;
}

/** Analyse text for prompt-injection patterns. */
export function scanForInjection(text: string): InjectionReport {
  const signals: InjectionSignal[] = [];
  let score = 0;

  for (const rule of INJECTION_RULES) {
    const re = new RegExp(rule.pattern.source, rule.pattern.flags);
    const matches: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.push(m[0].slice(0, 160));
      if (m.index === re.lastIndex) re.lastIndex++;
      if (matches.length >= 3) break;
    }
    if (matches.length === 0) continue;
    // A lone base64 blob only counts when it decodes to something suspicious.
    if (rule.id === "base64-blob") continue;
    const weight = rule.weight * (matches.length > 1 ? 1.25 : 1);
    score += weight;
    signals.push({
      ruleId: rule.id,
      category: rule.category,
      label: rule.label,
      matches,
      weight: Math.round(weight * 100) / 100,
      why: rule.why,
    });
  }

  const decoded = decodeBlobs(text);
  for (const blob of decoded) {
    if (!blob.suspicious) continue;
    score += 2;
    signals.push({
      ruleId: `decoded-${blob.encoding}`,
      category: "encoded-payload",
      label: `Encoded payload (${blob.encoding})`,
      matches: [blob.preview.slice(0, 120)],
      weight: 2,
      why: "AI Guard decoded the payload and found instruction-like keywords inside it.",
    });
  }

  const level: InjectionLevel = score >= 6 ? "strong" : score >= 3 ? "moderate" : score > 0 ? "weak" : "none";
  const message =
    level === "none"
      ? "No prompt-injection patterns detected."
      : level === "weak"
        ? "Weak prompt-injection signals detected — likely harmless, listed for transparency."
        : `Possible prompt injection: ${signals.length} signal${signals.length === 1 ? "" : "s"} found (score ${Math.round(score * 10) / 10}).`;

  return {
    level,
    score: Math.round(score * 100) / 100,
    signals,
    decoded,
    message,
    why:
      "AI Guard scores a set of explicit textual patterns (instruction overrides, prompt-exfiltration requests, exfiltration URLs, hidden-text carriers and encoded payloads). " +
      "Several signals together raise the score. This is a heuristic detector: a clean result does not prove the content is safe, and a hit does not prove malicious intent.",
  };
}
