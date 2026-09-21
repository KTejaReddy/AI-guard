/**
 * Manifest V3 definition.
 *
 * Written in TypeScript so the build can keep paths in sync with the output tree.
 * Chrome and Edge share this file; the content script matches list is generated from
 * the adapter host list so adding an adapter cannot desynchronise the manifest.
 *
 * `extraHosts` exists ONLY for the adversarial-test build (`npm run build -- --test-hosts`):
 * it adds a permitted origin whose page matches no site adapter, so the generic adapter
 * and the real `sites.enable` registration path can be exercised end-to-end in a browser
 * where permission dialogs cannot be approved (headless). The shipped build passes no
 * extra hosts and is byte-identical to the manifest users get.
 */

import { hostNames } from "./adapters/registry";

export const VERSION = "1.1.0";

export interface GeneratedManifest extends Record<string, unknown> {
  manifest_version: 3;
  name: string;
  version: string;
}

export function buildManifest(extraHosts: string[] = []): GeneratedManifest {
  const matches = [...new Set([...hostNames(), ...extraHosts])].map((host) => `https://${host}/*`);

  return {
    manifest_version: 3,
    name: "AI Guard — reliability, memory & security layer for AI answers",
    short_name: "AI Guard",
    version: VERSION,
    description:
      "Checks, protects and organises AI answers with deterministic local code: memory conflicts, requirement locks, math/unit/date verification, privacy and injection guards, token optimization. Contains no AI model and calls no AI API.",
    minimum_chrome_version: "116",
    author: "AI Guard",
    // No homepage_url: AI Guard has no website and must not point users at one.
    icons: {
      "16": "icons/icon16.png",
      "32": "icons/icon32.png",
      "48": "icons/icon48.png",
      "128": "icons/icon128.png",
    },
    action: {
      default_title: "AI Guard",
      default_popup: "ui/popup/index.html",
      default_icon: {
        "16": "icons/icon16.png",
        "32": "icons/icon32.png",
        "48": "icons/icon48.png",
        "128": "icons/icon128.png",
      },
    },
    options_ui: {
      page: "ui/settings/index.html",
      open_in_tab: true,
    },
    background: {
      service_worker: "background/background.js",
      type: "module",
    },
    content_scripts: [
      {
        matches,
        js: ["content/content.js"],
        css: ["content/content.css"],
        run_at: "document_idle",
        all_frames: false,
      },
    ],
    // Declared permissions are the minimum needed:
    //  storage / unlimitedStorage — local IndexedDB (facts can exceed the default quota)
    //  scripting                  — registering the content script on extra origins the user enables
    //  tabs                       — knowing which AI tab produced a response (comparison panel) and tab cleanup
    //  contextMenus               — "Audit selection"
    //  notifications              — optional desktop notification for audits
    permissions: ["storage", "unlimitedStorage", "scripting", "tabs", "contextMenus", "notifications"],
    host_permissions: matches,
    // Source checking is opt-in and requested at runtime, never granted silently.
    optional_host_permissions: ["https://*/*", "http://*/*"],
    sandbox: {
      pages: ["ui/sandbox/index.html"],
    },
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'",
      // The sandbox page needs to compile/run the user-provided snippet inside a worker.
      sandbox:
        "sandbox allow-scripts allow-forms; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; child-src blob:; connect-src 'none'",
    },
    web_accessible_resources: [
      {
        resources: ["icons/icon48.png", "icons/icon128.png"],
        matches,
      },
    ],
    // Firefox (future): keep the keys here so a small build flag can emit them.
    browser_specific_settings: undefined,
  };
}
