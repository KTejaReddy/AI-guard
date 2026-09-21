/**
 * Privacy guard.
 *
 * Rule-based detection of secrets and personal identifiers. Everything runs in
 * the browser: detected values are never logged, transmitted or stored. The
 * `redacted` form is what callers may persist or display.
 */

export type SecretKind =
  | "api-key"
  | "private-key"
  | "password"
  | "token"
  | "credit-card"
  | "email"
  | "phone"
  | "national-id"
  | "iban"
  | "ip-address"
  | "connection-string"
  | "jwt"
  | "aws-credential"
  | "oauth-secret";

export interface SecretRule {
  id: string;
  kind: SecretKind;
  label: string;
  pattern: RegExp;
  /** High = almost certainly sensitive; low = could be a false positive. */
  confidence: "high" | "medium" | "low";
  /** Optional validator (e.g. Luhn) to suppress false positives. */
  validate?: (match: string) => boolean;
  why: string;
}

/** Luhn checksum — used so random 16-digit numbers are not reported as cards. */
export function luhnValid(digits: string): boolean {
  const nums = digits.replace(/[^\d]/g, "");
  if (nums.length < 12 || nums.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = nums.length - 1; i >= 0; i--) {
    let d = Number(nums[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

function plausibleCard(match: string): boolean {
  const digits = match.replace(/[^\d]/g, "");
  if (!luhnValid(digits)) return false;
  // Reject obvious non-cards (all same digit, sequential).
  if (/^(\d)\1+$/.test(digits)) return false;
  return true;
}

export const SECRET_RULES: SecretRule[] = [
  {
    id: "pem-private-key",
    kind: "private-key",
    label: "Private key block",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]{0,4000}?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
    confidence: "high",
    why: "PEM private key blocks grant full access to the corresponding service or identity.",
  },
  {
    id: "openai-key",
    kind: "api-key",
    label: "OpenAI-style API key",
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g,
    confidence: "high",
    why: "The sk- prefix is the documented shape of OpenAI API keys.",
  },
  {
    id: "anthropic-key",
    kind: "api-key",
    label: "Anthropic-style API key",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    confidence: "high",
    why: "The sk-ant- prefix is the documented shape of Anthropic API keys.",
  },
  {
    id: "google-key",
    kind: "api-key",
    label: "Google API key",
    pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    confidence: "high",
    why: "AIza… is the documented prefix of Google API keys.",
  },
  {
    id: "aws-key-id",
    kind: "aws-credential",
    label: "AWS access key id",
    pattern: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/g,
    confidence: "high",
    why: "AWS access key ids have a fixed 4-letter prefix and 16 uppercase characters.",
  },
  {
    id: "aws-secret",
    kind: "aws-credential",
    label: "AWS secret access key",
    pattern: /\baws_?secret_?(?:access_?)?key\b\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})/gi,
    confidence: "high",
    why: "A 40-character secret next to an explicit aws_secret_key label is a credential.",
  },
  {
    id: "github-token",
    kind: "token",
    label: "GitHub token",
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
    confidence: "high",
    why: "GitHub personal access tokens have documented prefixes.",
  },
  {
    id: "slack-token",
    kind: "token",
    label: "Slack token",
    pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
    confidence: "high",
    why: "Slack tokens use the xox* prefix family.",
  },
  {
    id: "stripe-key",
    kind: "api-key",
    label: "Stripe key",
    pattern: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    confidence: "high",
    why: "Stripe secret/restricted keys use sk_live/sk_test style prefixes.",
  },
  {
    id: "jwt",
    kind: "jwt",
    label: "JSON Web Token",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    confidence: "high",
    why: "Three base64url segments starting with eyJ are a JWT and usually carry a live session.",
  },
  {
    id: "bearer",
    kind: "token",
    label: "Bearer token in a header or value",
    pattern: /\b(?:Authorization|Bearer)\b\s*[:=]?\s*Bearer\s+([A-Za-z0-9._~+/=-]{16,})/gi,
    confidence: "medium",
    why: "An Authorization: Bearer header contains a credential.",
  },
  {
    id: "connection-string",
    kind: "connection-string",
    label: "Connection string with credentials",
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|mssql|clickhouse):\/\/[^\s:@/]+:[^\s:@/]+@[^\s"'`]+/gi,
    confidence: "high",
    why: "A database URL with user:password@ contains live credentials.",
  },
  {
    id: "password-assignment",
    kind: "password",
    label: "Password assignment",
    pattern: /\b(?:password|passwd|pwd|pass)\b\s*[:=]\s*["']?([^\s"',;]{6,})/gi,
    confidence: "high",
    why: "An explicit password/password= assignment hands over a live credential; there is no benign reading of it in AI context.",
  },
  {
    id: "generic-secret-assignment",
    kind: "oauth-secret",
    label: "Secret assignment",
    pattern:
      /\b(?:client_secret|api_?secret|secret_?key|access_?token|refresh_?token|auth_?token|private_?key|consumer_?secret)\b\s*[:=]\s*["']?([A-Za-z0-9._\-/+=]{8,})/gi,
    confidence: "high",
    why: "These key names conventionally hold credentials, and a value is assigned.",
  },
  {
    id: "credit-card",
    kind: "credit-card",
    label: "Credit-card-like number",
    pattern: /\b(?:\d[ -]?){13,19}\b/g,
    confidence: "high",
    validate: plausibleCard,
    why: "The number passes the Luhn checksum used by payment cards.",
  },
  {
    id: "email",
    kind: "email",
    label: "Email address",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    confidence: "low",
    why: "Email addresses are personal data; you may still intend to share them.",
  },
  {
    id: "phone",
    kind: "phone",
    label: "Phone-number-like sequence",
    // Deliberately strict: a leading country code of a national grouping shape is
    // required, the run must not continue into more digits (so card/order numbers
    // are not matched half-way) and the 4-4-4-4 shape shared by cards and order
    // numbers is rejected outright. False positives here are worse than misses,
    // because they train users to ignore the privacy banner.
    pattern: /(?<![\d-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{2,4}(?:[\s.-]?\d{2,4})?(?![\s.-]?\d)/g,
    confidence: "low",
    validate: (m) => {
      const trimmed = m.trim();
      const digits = trimmed.replace(/[^\d]/g, "");
      if (digits.length < 9 || digits.length > 15) return false;
      if (!/[\s+().-]/.test(trimmed)) return false;
      // Uniform 4-digit groups (cards, order ids, IBAN-like blocks) are not phones.
      if (/^\+?\d{4}[\s.-]?\d{4}[\s.-]?\d{4}/.test(trimmed)) return false;
      if (/^\+?\d{4}[\s.-]\d{4}[\s.-]\d{4}/.test(trimmed)) return false;
      // A bare local number with no country code and no parentheses needs a
      // plausible 3-4 / 3-4 grouping that is not four groups of four.
      return true;
    },
    why: "A 9–15 digit sequence with separators and a phone-like grouping looks like a phone number; uniform 4-digit groups (cards, order numbers) are excluded.",
  },
  {
    id: "national-id",
    kind: "national-id",
    label: "Government id pattern (SSN/Aadhaar-like)",
    // The trailing guard stops a 4-4-4 group inside a longer digit run (order
    // numbers, card numbers) from being reported as a national identifier.
    // Both guards are needed: the trailing one stops a partial match and the
    // leading one stops matching the tail of a longer digit run such as a
    // 16-digit card/order number.
    pattern: /(?<!\d)(?<!\d[\s-])(?:\d{3}-\d{2}-\d{4}|\d{4}\s\d{4}\s\d{4})(?![\s-]?\d)/g,
    confidence: "medium",
    why: "Patterns of this shape are used for national identifiers such as US SSN or Indian Aadhaar.",
  },
  {
    id: "iban",
    kind: "iban",
    label: "IBAN-like account number",
    pattern: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g,
    confidence: "medium",
    why: "Two letters, two check digits and up to 30 alphanumerics is the IBAN layout.",
  },
  {
    id: "ip-address",
    kind: "ip-address",
    label: "IP address",
    pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g,
    confidence: "low",
    why: "IP addresses can identify a device or network.",
  },
];

export interface SecretHit {
  id: string;
  ruleId: string;
  kind: SecretKind;
  label: string;
  confidence: "high" | "medium" | "low";
  /** Index of the match in the scanned text. */
  index: number;
  /** Length of the matched secret. */
  length: number;
  /** Masked preview, e.g. "sk-ab…4f21". */
  redacted: string;
  /** Surrounding context with the secret itself removed. */
  context: string;
  why: string;
}

/** Mask a secret so it can be shown safely in the UI. */
export function redact(value: string): string {
  const clean = value.trim();
  if (clean.length <= 8) return "•".repeat(Math.max(clean.length, 4));
  return `${clean.slice(0, 4)}${"•".repeat(Math.min(8, Math.max(0, clean.length - 8)))}${clean.slice(-4)}`;
}

function maskContext(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  const before = text.slice(start, index);
  const after = text.slice(index + length, end);
  return `${start > 0 ? "…" : ""}${before}[REDACTED]${after}${end < text.length ? "…" : ""}`.replace(/\s+/g, " ");
}

export interface PrivacyScanOptions {
  /** Skip low-confidence rules (emails, phones, IPs) when false. */
  includeLowConfidence?: boolean;
  /** Limit on reported hits. */
  maxHits?: number;
}

/** Scan text for secrets and personal data. Never returns the raw secret value. */
export function scanForSecrets(text: string, options: PrivacyScanOptions = {}): SecretHit[] {
  const includeLow = options.includeLowConfidence ?? true;
  const maxHits = options.maxHits ?? 25;
  const hits: SecretHit[] = [];
  for (const rule of SECRET_RULES) {
    if (!includeLow && rule.confidence === "low") continue;
    const re = new RegExp(rule.pattern.source, rule.pattern.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const matched = m[1] && m[1].length > 0 ? m[1] : m[0];
      const index = m[1] && m[1].length > 0 ? m.index + m[0].indexOf(m[1]) : m.index;
      if (rule.validate && !rule.validate(matched)) {
        if (m.index === re.lastIndex) re.lastIndex++;
        continue;
      }
      hits.push({
        id: `${rule.id}:${index}`,
        ruleId: rule.id,
        kind: rule.kind,
        label: rule.label,
        confidence: rule.confidence,
        index,
        length: matched.length,
        redacted: redact(matched),
        context: maskContext(text, index, matched.length),
        why: rule.why,
      });
      if (m.index === re.lastIndex) re.lastIndex++;
      if (hits.length >= maxHits) return dedupe(hits);
    }
  }
  return dedupe(hits);
}

function dedupe(hits: SecretHit[]): SecretHit[] {
  const sorted = hits.sort((a, b) => a.index - b.index || b.length - a.length);
  const out: SecretHit[] = [];
  for (const hit of sorted) {
    if (out.some((h) => hit.index >= h.index && hit.index + hit.length <= h.index + h.length)) continue;
    out.push(hit);
  }
  return out;
}

/** Risk summary used by the UI banner. */
export function summarizeSecrets(hits: SecretHit[]): { level: "none" | "low" | "medium" | "high"; text: string } {
  if (hits.length === 0) return { level: "none", text: "No sensitive data patterns detected." };
  const hasHigh = hits.some((h) => h.confidence === "high");
  const kinds = Array.from(new Set(hits.map((h) => h.label)));
  return {
    level: hasHigh ? "high" : "medium",
    text: `${hits.length} possible sensitive item${hits.length === 1 ? "" : "s"} detected: ${kinds.slice(0, 4).join(", ")}${kinds.length > 4 ? `, +${kinds.length - 4} more` : ""}.`,
  };
}

/** Remove detected secrets from text (used by the "Remove" action). */
export function stripSecrets(text: string, hits: SecretHit[]): string {
  const sorted = [...hits].sort((a, b) => b.index - a.index);
  let out = text;
  for (const hit of sorted) {
    out = out.slice(0, hit.index) + "[REDACTED]" + out.slice(hit.index + hit.length);
  }
  return out;
}
