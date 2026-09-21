/**
 * Pre-send guards.
 *
 * Watches paste events and send attempts on an AI composer:
 *  - Privacy guard: rule-based secret detection before the text reaches the AI.
 *  - Injection shield: multi-signal detection of instruction-injection text that is
 *    about to be pasted (from a webpage, document or clipboard).
 *
 * Nothing is transmitted anywhere; detection happens in the page and the text stays
 * in memory only while the user decides.
 */

import { scanForSecrets, stripSecrets, summarizeSecrets, type SecretHit } from "../core/privacy/secrets";
import { scanForInjection, type InjectionReport } from "../core/security/injection";
import { GuardPolicy } from "../core/types";

export interface GuardVerdict<T> {
  blocked: boolean;
  hits: T;
  summary: string;
  why: string;
}

export interface PrivacyVerdict {
  hits: SecretHit[];
  level: "none" | "low" | "medium" | "high";
  text: string;
}

export function checkPrivacy(text: string, policy: GuardPolicy): GuardVerdict<PrivacyVerdict> {
  const hits = scanForSecrets(text, { includeLowConfidence: true });
  const summary = summarizeSecrets(hits);
  return {
    blocked: policy === "block" && summary.level === "high",
    hits: { hits, level: summary.level, text: summary.text },
    summary: summary.text,
    why:
      "AI Guard matches explicit patterns (key prefixes, PEM blocks, Luhn-validated card numbers, credential assignments) in the text before it is sent. " +
      "Detected values are never stored, logged or transmitted — they are only masked in the UI.",
  };
}

export interface InjectionVerdict {
  report: InjectionReport;
}

export function checkInjection(text: string, policy: GuardPolicy): GuardVerdict<InjectionVerdict> {
  const report = scanForInjection(text);
  return {
    blocked: policy === "block" && (report.level === "strong" || report.level === "moderate"),
    hits: { report },
    summary: report.message,
    why: report.why,
  };
}

/** Text to insert after the user chooses "Remove" in the privacy warning. */
export function redactText(text: string, hits: SecretHit[]): { text: string; removed: number } {
  return { text: stripSecrets(text, hits), removed: hits.length };
}

/** Should we intercept this paste at all? (policy driven, never silent) */
export function shouldIntercept(policy: GuardPolicy | undefined): boolean {
  return policy === "warn" || policy === "block";
}

export function severityForPrivacy(level: PrivacyVerdict["level"]): "low" | "medium" | "high" {
  if (level === "high") return "high";
  if (level === "medium" || level === "low") return "medium";
  return "low";
}

export function severityForInjection(report: InjectionReport): "low" | "medium" | "high" {
  if (report.level === "strong") return "high";
  if (report.level === "moderate") return "medium";
  return "low";
}
