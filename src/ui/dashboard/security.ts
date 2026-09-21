/**
 * Security tab.
 *
 * Policy controls for the privacy guard, injection shield and dangerous-action guard,
 * a live self-test (run deterministic engines against text you paste — useful to verify
 * the rules actually fire), the dismissed-warning list and the code sandbox.
 */

import { scanForSecrets, summarizeSecrets } from "../../core/privacy/secrets";
import { scanForInjection } from "../../core/security/injection";
import { RISK_BADGE, scanForDangerousActions } from "../../core/security/dangerous";
import { extractCodeBlocks } from "../../core/code/detect";
import { checkAllCodeBlocks } from "../../core/code/staticCheck";
import { call, tryCall } from "../../utils/messaging";
import type { GuardPolicy } from "../../core/types";
import { button, chip, clear, field, h, select, textarea, toast } from "../shared/ui";
import type { DashboardContext } from "./dashboard";
import { verifyInSandbox } from "./sandboxClient";

export async function renderSecurityTab(host: HTMLElement, context: DashboardContext): Promise<void> {
  const settings = context.settings;
  const dismissals = await tryCall("dismiss.list", undefined, []);

  /* ------------------------------- policies -------------------------------- */
  const policyOptions = [
    { value: "block", label: "Block (stop the send)" },
    { value: "warn", label: "Warn (default)" },
    { value: "allow", label: "Allow (detect only)" },
  ];
  const makePolicyRow = (key: "privacyGuard" | "injectionShield" | "dangerousActionGuard", label: string, description: string) => {
    const selectEl = select(policyOptions, settings[key] as string);
    selectEl.addEventListener("change", async () => {
      await call("settings.set", { [key]: selectEl.value as GuardPolicy });
      toast(`${label} policy set to ${selectEl.value}`, "ok");
      await context.refresh();
    });
    return h("div", { class: "item" }, [
      h("div", { class: "item-body" }, [h("p", { text: label }), h("small", { text: description })]),
      h("div", { style: { minWidth: "210px" } }, [selectEl]),
    ]);
  };

  const securityLevel = select(
    [
      { value: "off", label: "Off — warnings only, nothing blocks" },
      { value: "standard", label: "Standard (recommended)" },
      { value: "strict", label: "Strict — sensitive data also drives the verdict" },
    ],
    settings.securityLevel,
  );
  securityLevel.addEventListener("change", async () => {
    await call("settings.set", { securityLevel: securityLevel.value as typeof settings.securityLevel });
    toast(`Security level: ${securityLevel.value}`, "ok");
    await context.refresh();
  });

  host.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "Security & privacy policies" }),
      h("p", { text: "Detection always runs. Policies only decide whether AI Guard warns you or also stops a send." }),
      field("Security level", securityLevel, "Strict makes sensitive data and strong injection signals escalate the audit verdict."),
      h("div", { class: "list" }, [
        makePolicyRow("privacyGuard", "Sensitive data before sending", "Scans outgoing text for keys, tokens, passwords, private keys, card numbers (Luhn-checked), emails, phones and identifiers."),
        makePolicyRow("injectionShield", "Prompt injection in pasted content", "Multi-signal scoring across instruction overrides, prompt-exfiltration, exfiltration URLs, hidden text and encoded payloads."),
        makePolicyRow("dangerousActionGuard", "Dangerous commands in answers", "Flags destructive shell/SQL/cloud operations with a low / review / high risk classification and a safer alternative."),
      ]),
    ]),
  );

  /* -------------------------------- self test ------------------------------ */
  const sample = textarea("Paste any text here to run the deterministic engines on it (nothing leaves this page).");
  sample.value = "";
  const output = h("div", { class: "stack" });
  const run = button(
    "Run local analysis",
    () => {
      const text = sample.value;
      if (text.trim().length < 5) {
        toast("Paste some text first", "fail");
        return;
      }
      clear(output);
      const secrets = scanForSecrets(text);
      const injection = scanForInjection(text);
      const danger = scanForDangerousActions(text);
      const blocks = extractCodeBlocks(text);
      const codeChecks = checkAllCodeBlocks(blocks);
      const secretSummary = summarizeSecrets(secrets);

      output.appendChild(
        h("div", { class: "card tight" }, [
          h("h3", { text: `Privacy: ${secretSummary.text}` }),
          secrets.length === 0
            ? h("p", { class: "hint", text: "No rule matched. Detection is pattern-based, so unusual formats can be missed." })
            : h("div", { class: "list" }, secrets.map((hit) => h("div", { class: "item" }, [h("div", { class: "item-body" }, [h("p", { text: `${hit.label} (${hit.confidence}) — ${hit.redacted}` }), h("div", { class: "evidence", text: hit.context }), h("small", { text: hit.why })])]))),
        ]),
      );
      output.appendChild(
        h("div", { class: "card tight" }, [
          h("h3", { text: `Injection shield: ${injection.level} (score ${injection.score})` }),
          injection.signals.length === 0
            ? h("p", { class: "hint", text: "No signals. This reduces risk but does not prove the content is safe." })
            : h("div", { class: "list" }, injection.signals.map((signal) => h("div", { class: "item" }, [h("div", { class: "item-body" }, [h("p", { text: `${signal.label} (weight ${signal.weight})` }), h("div", { class: "evidence", text: signal.matches.join("\n") }), h("small", { text: signal.why })])]))),
          injection.decoded.length > 0 ? h("details", {}, [h("summary", { style: { cursor: "pointer" }, text: `Decoded payloads (${injection.decoded.length})` }), ...injection.decoded.map((blob) => h("div", { class: "evidence", text: `${blob.encoding}: ${blob.preview}` }))]) : null,
        ]),
      );
      output.appendChild(
        h("div", { class: "card tight" }, [
          h("h3", { text: `Dangerous actions: ${danger.message}` }),
          danger.findings.length === 0
            ? h("p", { class: "hint", text: "No dangerous pattern matched." })
            : h("div", { class: "list" }, danger.findings.map((finding) => h("div", { class: "item" }, [h("div", { class: "item-body" }, [h("p", { text: `${RISK_BADGE[finding.level]} — ${finding.label}` }), h("div", { class: "evidence", text: finding.matched }), h("small", { text: `Impact: ${finding.impact}` }), h("small", { text: `Safer: ${finding.safer}` })])]))),
        ]),
      );
      output.appendChild(
        h("div", { class: "card tight" }, [
          h("h3", { text: `Code blocks: ${blocks.length}` }),
          blocks.length === 0
            ? h("p", { class: "hint", text: "No fenced code blocks found." })
            : h("div", { class: "list" }, codeChecks.map((check, index) => h("div", { class: "item" }, [h("div", { class: "item-body" }, [
                h("p", { text: `${check.language} — ${check.summary}` }),
                check.note ? h("small", { text: check.note }) : null,
                h("div", { class: "actions" }, [
                  button("Run in sandbox", async () => {
                    const result = await verifyInSandbox(blocks[index].code, "run");
                    toast(result.ok ? `Sandbox OK in ${result.durationMs}ms${result.value ? `: ${result.value}` : ""}` : `Sandbox error: ${result.error}`, result.ok ? "ok" : "fail");
                  }, { size: "sm" }),
                  button("Syntax check only", async () => {
                    const result = await verifyInSandbox(blocks[index].code, "parse");
                    toast(result.ok ? "Syntax accepted by the JavaScript parser" : `Parse error: ${result.error}`, result.ok ? "ok" : "fail");
                  }, { size: "sm" }),
                ]),
              ])]))),
        ]),
      );
    },
    { variant: "primary" },
  );

  host.appendChild(h("div", { class: "card" }, [h("h3", { text: "Run the engines on your own text" }), field("Text", sample), h("div", { class: "actions" }, [run]), h("small", { text: "Runs entirely inside this page. Nothing is logged, stored or transmitted." }), output]));

  /* ------------------------------- dismissals ------------------------------ */
  const dismissalList = h("div", { class: "list" });
  if (dismissals.length === 0) dismissalList.appendChild(h("div", { class: "empty", text: "No warnings have been dismissed." }));
  for (const dismissed of dismissals.slice(0, 30)) {
    dismissalList.appendChild(
      h("div", { class: "item" }, [
        h("div", { class: "item-body" }, [h("p", { text: dismissed.key }), h("small", { text: `${dismissed.url} · ${new Date(dismissed.at).toLocaleString()}` })]),
        button("Un-dismiss", async () => {
          await call("dismiss.remove", { key: dismissed.key });
          toast("Warning will show again", "ok");
          await context.refresh();
        }, { size: "sm" }),
      ]),
    );
  }
  host.appendChild(h("div", { class: "card" }, [h("h3", { text: `Dismissed warnings (${dismissals.length})` }), dismissalList]));
  void chip;
}
