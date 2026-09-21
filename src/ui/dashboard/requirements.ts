/**
 * Requirements tab (AI contract / requirement lock) and Goals tab (goal lock).
 *
 * Requirements are explicit, machine-checkable rules: forbidden terms for "must not",
 * required terms for "must". A deterministic rule table suggests terms from the
 * sentence you type; you can edit them freely.
 */

import type { Goal, Requirement } from "../../core/types";
import { call, tryCall } from "../../utils/messaging";
import { button, chip, confirmDialog, field, formatDate, h, select, textInput, toast } from "../shared/ui";
import type { DashboardContext } from "./dashboard";

export async function renderRequirementsTab(host: HTMLElement, context: DashboardContext): Promise<void> {
  const requirements = await tryCall("requirements.list", undefined, [] as Requirement[]);

  host.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "Requirements (AI contract)" }),
      h("p", {
        text:
          "Define what an answer must and must not contain. AI Guard checks these with literal keyword and regex matching — it never interprets meaning. " +
          "A forbidden term found in an answer is reported as a possible requirement conflict for you to judge.",
      }),
      h("div", { class: "row wrap", style: { gap: "8px" } }, [
        chip(`${requirements.filter((r) => r.active).length} active`, "muted"),
        chip(`${requirements.reduce((sum, r) => sum + r.violations, 0)} violations detected`, "warn"),
        chip(`${requirements.reduce((sum, r) => sum + r.checks, 0)} checks run`, "muted"),
      ]),
    ]),
  );

  /* ------------------------------ create form ------------------------------ */
  const sentence = textInput("e.g. Must be free, no API key, offline only, use Python");
  const kind = select(
    [
      { value: "forbid", label: "Must NOT contain (forbidden terms)" },
      { value: "require", label: "Must contain (required terms)" },
    ],
    "forbid",
  );
  const terms = textInput("comma separated terms");
  const pattern = textInput("optional regex (validated before saving)");
  const rationale = textInput("why this requirement exists (optional)");

  const applySuggestion = button("Suggest terms from the sentence", async () => {
    if (sentence.value.trim().length < 3) {
      toast("Type the requirement first", "fail");
      return;
    }
    const suggestion = await call("requirements.suggest", { label: sentence.value.trim() });
    terms.value = suggestion.terms.join(", ");
    kind.value = suggestion.kind;
    rationale.value = suggestion.rationale;
    toast(`Suggested ${suggestion.terms.length} terms (rule table, no AI involved)`, "ok");
  });

  const save = button(
    "Add requirement",
    async () => {
      if (sentence.value.trim().length < 3) {
        toast("Describe the requirement first", "fail");
        return;
      }
      const termList = terms.value
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      if (termList.length === 0 && !pattern.value.trim()) {
        toast("Add at least one term or a regex", "fail");
        return;
      }
      if (pattern.value.trim()) {
        try {
          new RegExp(pattern.value.trim());
        } catch (err) {
          toast(`Invalid regex: ${err instanceof Error ? err.message : "unknown"}`, "fail");
          return;
        }
      }
      await call("requirements.create", {
        label: sentence.value.trim(),
        kind: kind.value as Requirement["kind"],
        terms: termList,
        pattern: pattern.value.trim() || null,
        rationale: rationale.value.trim(),
      });
      toast("Requirement added — it is now checked on every audit", "ok");
      await context.refresh();
    },
    { variant: "primary" },
  );

  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Add a requirement" }),
      field("Requirement", sentence, "Write it the way you would tell the AI."),
      h("div", { class: "grid cols-2" }, [field("Type", kind), field("Terms", terms, "Case-insensitive, word-boundary matched. Commas separate terms.")]),
      h("div", { class: "grid cols-2" }, [field("Regex (optional)", pattern, "Advanced: used in addition to the terms."), field("Reason", rationale)]),
      h("div", { class: "actions" }, [applySuggestion, save]),
    ]),
  );

  /* --------------------------------- list ---------------------------------- */
  const listHost = h("div", { class: "list" });
  if (requirements.length === 0) {
    listHost.appendChild(h("div", { class: "empty", text: "No requirements yet. Add one above — for example “Must be free, no paid APIs”." }));
  }
  for (const requirement of requirements) listHost.appendChild(renderRequirementRow(requirement, context));
  host.appendChild(h("div", { class: "card" }, [h("h3", { text: "Defined requirements" }), listHost]));
}

function renderRequirementRow(requirement: Requirement, context: DashboardContext): HTMLElement {
  const kindChip = requirement.kind === "forbid" ? chip("must not", "fail") : chip("must", "info");
  const actions = h("div", { class: "actions" });

  actions.appendChild(
    button(requirement.active ? "Deactivate" : "Activate", async () => {
      await call("requirements.update", { id: requirement.id, patch: { active: !requirement.active } });
      toast(requirement.active ? "Requirement deactivated" : "Requirement activated", "ok");
      await context.refresh();
    }),
  );
  actions.appendChild(
    button("Edit terms", async () => {
      const next = window.prompt("Terms (comma separated):", requirement.terms.join(", "));
      if (next === null) return;
      await call("requirements.update", {
        id: requirement.id,
        patch: { terms: next.split(",").map((t) => t.trim()).filter(Boolean) },
      });
      toast("Terms updated", "ok");
      await context.refresh();
    }),
  );
  actions.appendChild(
    button(
      "Delete",
      async () => {
        const ok = await confirmDialog("Delete requirement?", requirement.label, "Delete");
        if (!ok) return;
        await call("requirements.delete", { id: requirement.id });
        toast("Requirement deleted", "ok");
        await context.refresh();
      },
      { variant: "danger" },
    ),
  );

  return h("div", { class: "item" }, [
    h("div", { class: "item-body" }, [
      h("div", { class: "row wrap", style: { gap: "6px" } }, [kindChip, requirement.active ? chip("active", "ok") : chip("inactive", "muted"), chip(`${requirement.checks} checks`, "muted"), requirement.violations > 0 ? chip(`${requirement.violations} violations`, "warn") : null]),
      h("p", { text: requirement.label }),
      h("small", { text: `Terms: ${requirement.terms.join(", ") || "(none)"}${requirement.pattern ? ` · regex: ${requirement.pattern}` : ""}` }),
      requirement.rationale ? h("small", { text: requirement.rationale }) : null,
    ]),
    actions,
  ]);
}

/* ---------------------------------- goals --------------------------------- */

export async function renderGoalsTab(host: HTMLElement, context: DashboardContext): Promise<void> {
  const goals = await tryCall("goals.list", undefined, [] as Goal[]);
  const active = goals.find((g) => g.active) ?? null;

  host.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "Goal lock" }),
      h("p", {
        text:
          "Set the objective you are working on. AI Guard then flags answers that clearly work against it using your own words plus a fixed contradiction table " +
          "(free vs paid, local vs cloud, open source vs proprietary, no-AI vs LLM, and more). It also reports how much of your goal's wording appears in an answer.",
      }),
      active ? h("div", { class: "notice ok" }, [`Current goal: ${active.text}`]) : h("div", { class: "notice warn" }, ["No active goal yet."]),
    ]),
  );

  const text = h("textarea", { attrs: { placeholder: "e.g. Build a completely free AI reliability browser extension with no paid APIs and no AI model inside." } });
  text.value = active?.text ?? "";
  const keywords = textInput("comma separated keywords (auto-derived when left empty)", active?.keywords.join(", ") ?? "");

  const save = button(
    "Save goal",
    async () => {
      if (text.value.trim().length < 5) {
        toast("Describe the goal first", "fail");
        return;
      }
      await call("goals.save", {
        ...(active ? { id: active.id } : {}),
        text: text.value.trim(),
        keywords: keywords.value
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean),
        active: true,
      });
      toast("Goal saved and activated", "ok");
      await context.refresh();
    },
    { variant: "primary" },
  );

  host.appendChild(h("div", { class: "card" }, [h("h3", { text: active ? "Update the goal" : "Set a goal" }), field("Goal", text), field("Keywords", keywords, "Used for the coverage indicator. Leave empty to derive them from the goal text."), h("div", { class: "actions" }, [save])]));

  const listHost = h("div", { class: "list" });
  if (goals.length === 0) listHost.appendChild(h("div", { class: "empty", text: "No goals stored yet." }));
  for (const goal of goals) {
    const actions = h("div", { class: "actions" });
    if (!goal.active) {
      actions.appendChild(
        button("Make active", async () => {
          await call("goals.save", { id: goal.id, text: goal.text, active: true });
          toast("Goal activated", "ok");
          await context.refresh();
        }),
      );
    }
    actions.appendChild(
      button(
        "Delete",
        async () => {
          const ok = await confirmDialog("Delete goal?", goal.text.slice(0, 160), "Delete");
          if (!ok) return;
          await call("goals.delete", { id: goal.id });
          toast("Goal deleted", "ok");
          await context.refresh();
        },
        { variant: "danger" },
      ),
    );
    listHost.appendChild(
      h("div", { class: "item" }, [
        h("div", { class: "item-body" }, [
          h("div", { class: "row wrap", style: { gap: "6px" } }, [goal.active ? chip("active", "ok") : chip("inactive", "muted"), chip(`${goal.keywords.length} keywords`, "muted"), h("small", { text: formatDate(goal.updatedAt) })]),
          h("p", { text: goal.text }),
        ]),
        actions,
      ]),
    );
  }
  host.appendChild(h("div", { class: "card" }, [h("h3", { text: "Stored goals" }), listHost]));
}
