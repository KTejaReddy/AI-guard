/**
 * Standalone settings page (opened from the popup, dashboard or the extension menu).
 * Reuses the dashboard's settings tab so there is exactly one implementation.
 */

import { call } from "../../utils/messaging";
import { applyTheme, button, h, loadSettings } from "../shared/ui";
import { renderSettingsTab } from "../dashboard/settingsTab";
import type { DashboardContext } from "../dashboard/dashboard";

const root = document.getElementById("root")!;

async function main(): Promise<void> {
  const settings = await loadSettings();
  if (!settings) {
    root.appendChild(h("div", { class: "wrap" }, [h("div", { class: "notice fail" }, ["AI Guard's background worker is not responding. Reload the extension and try again."])]));
    return;
  }
  applyTheme(settings.theme, settings.reduceMotion);

  const context: DashboardContext = {
    settings,
    async refresh() {
      const next = await loadSettings();
      if (next) {
        context.settings = next;
        applyTheme(next.theme, next.reduceMotion);
      }
      await render();
    },
  };

  const render = async (): Promise<void> => {
    root.replaceChildren();
    const shell = h("div", { class: "app" });
    shell.appendChild(
      h("div", { class: "head" }, [
        h("div", { class: "brand" }, [h("span", { class: "logo", text: "AG" }), h("span", { text: "AI Guard Settings" })]),
        h("div", { class: "grow" }),
        button("Dashboard", () => void call("ui.open", { page: "dashboard" }), { size: "sm" }),
        button("Privacy", () => void call("ui.open", { page: "privacy" }), { size: "sm" }),
      ]),
    );
    const body = h("div", { class: "wrap stack" });
    shell.appendChild(body);
    root.appendChild(shell);
    await renderSettingsTab(body, context);
  };

  await render();
}

void main();
