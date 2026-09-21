/**
 * First-run experience.
 *
 * Four short steps: what AI Guard is, the privacy model, which AI sites to watch,
 * and initial security/optimizer preferences. Finishing stores real settings and can
 * seed the knowledge vault.
 */

import type { FactCategory, Settings } from "../../core/types";
import { SUPPORTED_SITES } from "../../database/settings";
import { call, tryCall } from "../../utils/messaging";
import { applyTheme, button, chip, field, h, loadSettings, select, textInput, toast, toggle } from "../shared/ui";

const root = document.getElementById("root")!;
let step = 0;
const TOTAL = 4;
let settings: Settings | null = null;
let enabledSites: string[] = [];
let pendingFacts: Array<{ label: string; value: string; category: FactCategory }> = [];

async function main(): Promise<void> {
  settings = await loadSettings();
  if (settings) {
    applyTheme(settings.theme, settings.reduceMotion);
    enabledSites = [...settings.enabledSites];
  } else {
    enabledSites = SUPPORTED_SITES.map((s) => s.host);
  }
  render();
}

function next(): void {
  step = Math.min(TOTAL - 1, step + 1);
  render();
}

function back(): void {
  step = Math.max(0, step - 1);
  render();
}

async function finish(): Promise<void> {
  const securitySelect = document.querySelector<HTMLSelectElement>("#security-level");
  const autoAudit = document.querySelector<HTMLInputElement>("#auto-audit");
  const optimizer = document.querySelector<HTMLInputElement>("#optimizer");
  await call("settings.set", {
    onboarded: true,
    enabledSites,
    securityLevel: (securitySelect?.value as Settings["securityLevel"]) ?? "standard",
    autoAudit: autoAudit?.checked ?? true,
    tokenOptimizerEnabled: optimizer?.checked ?? true,
  });
  let created = 0;
  for (const fact of pendingFacts) {
    if (!fact.label.trim() || !fact.value.trim()) continue;
    const result = await call("facts.add", { ...fact, provenance: "USER_CONFIRMED", source: "first-run setup" });
    if (result.fact) created++;
  }
  toast(`Setup complete${created > 0 ? ` · ${created} facts stored` : ""}`, "ok");
  await call("ui.open", { page: "dashboard" });
  window.close();
}

function render(): void {
  root.replaceChildren();
  const shell = h("div", { class: "app" });
  shell.appendChild(
    h("div", { class: "head" }, [
      h("div", { class: "brand" }, [h("span", { class: "logo", text: "AG" }), h("span", { text: "AI Guard" })]),
      h("div", { class: "grow" }),
      chip(`step ${step + 1} of ${TOTAL}`, "muted"),
    ]),
  );

  const hero = h("div", { class: "wrap hero stack" });
  shell.appendChild(hero);

  if (step === 0) {
    hero.appendChild(
      h("div", { class: "card step", dataset: { active: "true" } }, [
        h("h1", { text: "Welcome to AI Guard" }),
        h("p", { text: "Your AI answers are drafts. AI Guard helps you verify and protect them — without being an AI itself." }),
        h("div", { class: "feature" }, [h("b", { text: "✓" }), h("div", {}, [h("strong", { text: "Local memory" }), h("p", { text: "Store the facts your projects depend on, with provenance and a change history." })])]),
        h("div", { class: "feature" }, [h("b", { text: "✓" }), h("div", {}, [h("strong", { text: "Context protection" }), h("p", { text: "Detect when an answer contradicts a fact you confirmed, and flag requirement and goal conflicts." })])]),
        h("div", { class: "feature" }, [h("b", { text: "✓" }), h("div", {}, [h("strong", { text: "Verification" }), h("p", { text: "Recompute arithmetic, conversions, dates and repeated numbers with deterministic code." })])]),
        h("div", { class: "feature" }, [h("b", { text: "✓" }), h("div", {}, [h("strong", { text: "Security" }), h("p", { text: "Catch secrets before they are sent, spot prompt-injection text and warn about destructive commands." })])]),
        h("div", { class: "feature" }, [h("b", { text: "✓" }), h("div", {}, [h("strong", { text: "Token optimization" }), h("p", { text: "Build compact context packages measured with AI Guard's own estimator." })])]),
        h("div", { class: "actions" }, [button("Get started", next, { variant: "primary" })]),
      ]),
    );
  }

  if (step === 1) {
    hero.appendChild(
      h("div", { class: "card step", dataset: { active: "true" } }, [
        h("h1", { text: "Privacy: your data stays on your device" }),
        h("p", { text: "AI Guard has no backend. It does not collect conversations, passwords, keys, browsing history or personal data, and it ships no analytics." }),
        h("dl", { class: "kv" }, [
          h("dt", { text: "Storage" }), h("dd", { text: "Facts, requirements, goals and audits live in your browser's IndexedDB. Optional AES-256-GCM encryption with a passphrase you choose." }),
          h("dt", { text: "Network" }), h("dd", { text: "Only when you enable it: cited pages are downloaded (without cookies or referrer) to check that they exist. Never an AI service." }),
          h("dt", { text: "Secrets" }), h("dd", { text: "Detected secrets are masked in the UI and never stored, logged or transmitted." }),
          h("dt", { text: "AI" }), h("dd", { text: "No model, no API, no prompt leaves your browser from AI Guard." }),
        ]),
        h("div", { class: "actions" }, [button("Back", back), button("I understand", next, { variant: "primary" })]),
      ]),
    );
  }

  if (step === 2) {
    const list = h("div", { class: "list" });
    for (const site of SUPPORTED_SITES) {
      const checkbox = h("input", { attrs: { type: "checkbox" } });
      checkbox.checked = enabledSites.some((s) => site.hosts.some((host) => s.includes(host)));
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          if (!enabledSites.includes(site.host)) enabledSites.push(site.host);
        } else {
          enabledSites = enabledSites.filter((s) => !site.hosts.some((host) => s.includes(host)));
        }
      });
      list.appendChild(
        h("div", { class: "item" }, [
          h("div", { class: "item-body" }, [h("p", { text: site.label }), h("small", { text: site.hosts.join(", ") })]),
          h("label", { class: "switch" }, [checkbox, h("span")]),
        ]),
      );
    }
    hero.appendChild(
      h("div", { class: "card step", dataset: { active: "true" } }, [
        h("h1", { text: "Which AI websites should AI Guard watch?" }),
        h("p", { text: "You can change this at any time. Other AI pages can be enabled later with the generic adapter." }),
        list,
        h("div", { class: "actions" }, [button("Back", back), button("Continue", next, { variant: "primary" })]),
      ]),
    );
  }

  if (step === 3) {
    const securitySelect = select(
      [
        { value: "standard", label: "Standard (recommended)" },
        { value: "strict", label: "Strict (sensitive data can escalate the verdict)" },
        { value: "off", label: "Off (warnings only)" },
      ],
      settings?.securityLevel ?? "standard",
    );
    securitySelect.id = "security-level";
    const autoAuditInput = h("input", { attrs: { type: "checkbox" } });
    autoAuditInput.id = "auto-audit";
    autoAuditInput.checked = settings?.autoAudit ?? true;
    const optimizerInput = h("input", { attrs: { type: "checkbox" } });
    optimizerInput.id = "optimizer";
    optimizerInput.checked = settings?.tokenOptimizerEnabled ?? true;

    const factLabel = textInput("Subject, e.g. Database");
    const factValue = textInput("Value, e.g. MySQL");
    const addFact = button("Add to the list", () => {
      if (!factLabel.value.trim() || !factValue.value.trim()) {
        toast("Both fields are needed", "fail");
        return;
      }
      pendingFacts.push({ label: factLabel.value.trim(), value: factValue.value.trim(), category: "project" });
      factList.appendChild(h("div", { class: "item" }, [h("div", { class: "item-body" }, [h("p", { text: `${factLabel.value.trim()} = ${factValue.value.trim()}` })])]));
      factLabel.value = "";
      factValue.value = "";
    });
    const factList = h("div", { class: "list" });

    hero.appendChild(
      h("div", { class: "card step", dataset: { active: "true" } }, [
        h("h1", { text: "Set your defaults" }),
        field("Security level", securitySelect),
        toggle("Automatic auditing", "Audit each new answer as it appears.", autoAuditInput.checked, (value) => {
          autoAuditInput.checked = value;
        }),
        toggle("Token optimizer", "Enable compact context packages.", optimizerInput.checked, (value) => {
          optimizerInput.checked = value;
        }),
        h("h3", { text: "Seed the knowledge vault (optional)" }),
        h("p", { class: "hint", text: "Add one or two facts now — AI Guard will flag answers that contradict them." }),
        h("div", { class: "grid cols-2" }, [field("Subject", factLabel), field("Value", factValue)]),
        h("div", { class: "actions" }, [addFact]),
        factList,
        h("div", { class: "actions" }, [button("Back", back), button("Finish setup", () => void finish(), { variant: "primary" })]),
        button("Skip and open the dashboard", () => void finish()),
      ]),
    );
  }

  const dots = h("div", { class: "dots" });
  for (let i = 0; i < TOTAL; i++) dots.appendChild(h("i", { dataset: { on: String(i === step) } }));
  hero.appendChild(dots);
  root.appendChild(shell);
  void tryCall;
}

void main();
