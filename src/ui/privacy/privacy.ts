/**
 * Privacy page.
 *
 * States exactly what the extension does, backed by live permission and storage
 * status (so the page cannot drift from the real behaviour), plus data controls.
 */

import { call, tryCall, type DataSnapshot } from "../../utils/messaging";
import { applyTheme, button, chip, confirmDialog, h, loadSettings, toast } from "../shared/ui";

const root = document.getElementById("root")!;

async function main(): Promise<void> {
  const settings = await loadSettings();
  if (settings) applyTheme(settings.theme, settings.reduceMotion);

  const [vault, originPermission, sources, snapshot] = await Promise.all([
    tryCall("vault.status", undefined, { enabled: false, unlocked: false, factCount: 0, encryptedCount: 0, saltConfigured: false }),
    (async () => {
      try {
        return Boolean(await globalThis.chrome?.permissions?.contains({ origins: ["https://*/*"] }));
      } catch {
        return false;
      }
    })(),
    tryCall("sources.list", undefined, []),
    tryCall("data.export", undefined, null as unknown as DataSnapshot),
  ]);

  const shell = h("div", { class: "app" });
  shell.appendChild(
    h("div", { class: "head" }, [
      h("div", { class: "brand" }, [h("span", { class: "logo", text: "AG" }), h("span", { text: "AI Guard Privacy" })]),
      h("div", { class: "grow" }),
      button("Dashboard", () => void call("ui.open", { page: "dashboard" }), { size: "sm" }),
      button("Settings", () => void call("ui.open", { page: "settings" }), { size: "sm" }),
    ]),
  );

  const body = h("div", { class: "wrap stack" });
  shell.appendChild(body);

  body.appendChild(
    h("div", { class: "card" }, [
      h("h1", { text: "Privacy model" }),
      h("p", {
        text:
          "AI Guard is local-first by construction. There is no backend service, no telemetry endpoint and no account system, so there is nowhere for your data to go.",
      }),
      h("div", { class: "row wrap", style: { gap: "8px" } }, [
        chip("no analytics", "ok"),
        chip("no accounts", "ok"),
        chip("no AI calls", "ok"),
        chip("no remote sync", "ok"),
        chip(originPermission ? "source checking: permission granted" : "source checking: no host permission", originPermission ? "warn" : "ok"),
      ]),
    ]),
  );

  body.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "What is stored on your device" }),
      h("dl", { class: "kv" }, [
        h("dt", { text: "Knowledge vault" }),
        h("dd", { text: `${vault.factCount} facts (subjects, values, provenance, sources, expiry dates) and their change history.` }),
        h("dt", { text: "Encryption" }),
        h("dd", {
          text: vault.enabled
            ? `Enabled — ${vault.encryptedCount} values stored as AES-256-GCM ciphertext, key derived from your passphrase with PBKDF2 (210k iterations). Vault is currently ${vault.unlocked ? "unlocked" : "locked"}.`
            : "Disabled. Values are stored as plain text in this browser's IndexedDB. You can enable encryption in the Knowledge Vault tab.",
        }),
        h("dt", { text: "Requirements & goals" }),
        h("dd", { text: "The rules you wrote, plus counters of how many times they were checked." }),
        h("dt", { text: "Audit records" }),
        h("dd", { text: `Stored locally with a truncated copy of the audited text (${snapshot ? snapshot.auditCount : 0} records) so the dashboard can show real statistics.` }),
        h("dt", { text: "Activity ledger" }),
        h("dd", { text: "Counters only (audits, warnings, estimated tokens). No conversation text and no secrets." }),
        h("dt", { text: "Collected AI answers" }),
        h("dd", { text: "Answers from AI tabs you had open, used only by the comparison panel, kept for a few hours and capped in number." }),
        h("dt", { text: "Checked sources" }),
        h("dd", { text: `${sources.length} URLs with their HTTP status, title and publication year — no page content.` }),
      ]),
    ]),
  );

  body.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "What never happens" }),
      h("ul", {}, [
        h("li", { text: "No conversation, prompt or answer is ever uploaded to AI Guard (there is no server)." }),
        h("li", { text: "No password, API key, token or card number is stored, logged or transmitted. Detected secrets are masked in the interface only." }),
        h("li", { text: "No browsing history, no page content of unrelated sites, no analytics or advertising identifiers." }),
        h("li", { text: "No AI model or AI API is used: every check is deterministic code running in your browser." }),
        h("li", { text: "No command is executed and no message is sent on your behalf." }),
      ]),
    ]),
  );

  body.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "Network access" }),
      h("p", {
        text:
          originPermission
            ? "You granted host permission, so audits can download cited pages. Requests are made without cookies and without a referrer, only for URLs an answer cites, capped per audit, and never to AI services."
            : "AI Guard currently has no host permission for source checking, so citation checks report “not checked” instead of guessing.",
      }),
      h("div", { class: "actions" }, [
        button(originPermission ? "Revoke source-checking permission" : "Grant permission for source checking", async () => {
          try {
            if (originPermission) await globalThis.chrome?.permissions?.remove({ origins: ["https://*/*", "http://*/*"] });
            else await globalThis.chrome?.permissions?.request({ origins: ["https://*/*"] });
            toast("Permission updated", "ok");
            window.location.reload();
          } catch (err) {
            toast(err instanceof Error ? err.message : "Permission change failed", "fail");
          }
        }),
      ]),
    ]),
  );

  body.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "Your data controls" }),
      h("div", { class: "actions" }, [
        button("Export everything (JSON)", async () => {
          const data = await call("data.export", undefined);
          const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = `ai-guard-export-${new Date().toISOString().slice(0, 10)}.json`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          toast("Export downloaded", "ok");
        }, { variant: "primary" }),
        button("Clear audit history", async () => {
          await call("audit.clear", undefined);
          toast("Audit history cleared", "ok");
        }),
        button("Forget collected AI answers", async () => {
          await call("responses.clear", undefined);
          toast("Collected answers cleared", "ok");
        }),
        button(
          "Delete all local data",
          async () => {
            const ok = await confirmDialog(
              "Delete all AI Guard data?",
              "Facts, versions, requirements, goals, audits, events, sources and collected answers are removed from this browser permanently.",
              "Delete everything",
            );
            if (!ok) return;
            await call("data.wipe", { keepSettings: true });
            toast("All local data deleted", "ok");
            window.location.reload();
          },
          { variant: "danger" },
        ),
      ]),
    ]),
  );

  root.appendChild(shell);
}

void main();
