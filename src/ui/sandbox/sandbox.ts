/**
 * Sandboxed JavaScript checker.
 *
 * This page is declared in the manifest's `sandbox` section, so it has NO access to
 * any chrome.* API and cannot touch the extension's storage. Code is executed
 * inside a Blob-URL Web Worker (no DOM, no network access to extension APIs), with a
 * hard timeout enforced by terminating the worker.
 *
 * It is a best-effort isolation boundary for *syntax checking and small numeric
 * experiments* — not a security boundary against hostile native code. The UI says so.
 */

export interface SandboxRequest {
  type: "ai-guard:sandbox";
  id: string;
  code: string;
  timeoutMs?: number;
  /** "parse" only compiles the code; "run" also executes it. */
  mode: "parse" | "run";
}

export interface SandboxResponse {
  type: "ai-guard:sandbox-result";
  id: string;
  ok: boolean;
  logs: string[];
  value: string | null;
  error: string | null;
  durationMs: number;
  mode: "parse" | "run";
}

const WORKER_SOURCE = `
self.onmessage = function (event) {
  const payload = event.data || {};
  const logs = [];
  const format = (value) => {
    try {
      if (typeof value === "string") return value;
      if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
      if (typeof value === "undefined") return "undefined";
      if (typeof value === "function") return "[function " + (value.name || "anonymous") + "]";
      return JSON.stringify(value);
    } catch (error) {
      return "[unserialisable: " + String(error && error.message) + "]";
    }
  };
  const sandboxConsole = {};
  ["log", "info", "warn", "error", "debug"].forEach(function (level) {
    sandboxConsole[level] = function () {
      logs.push(Array.prototype.map.call(arguments, format).join(" "));
      if (logs.length > 500) logs.length = 500;
    };
  });
  let result;
  try {
    const factory = new Function(
      "console",
      "globalThis_proxy",
      '"use strict";\\n' + payload.code
    );
    if (payload.mode === "parse") {
      // Compiling with new Function already validates the syntax.
      self.postMessage({ ok: true, logs: logs, value: "syntax-ok", error: null });
      return;
    }
    result = factory(sandboxConsole, undefined);
    self.postMessage({ ok: true, logs: logs, value: format(result), error: null });
  } catch (error) {
    self.postMessage({
      ok: false,
      logs: logs,
      value: null,
      error: String((error && error.message) || error),
    });
  }
};
`;

export function createSandboxRunner(): (request: SandboxRequest) => Promise<SandboxResponse> {
  return (request: SandboxRequest) =>
    new Promise<SandboxResponse>((resolve) => {
      const started = performance.now();
      const timeoutMs = Math.min(Math.max(request.timeoutMs ?? 1500, 100), 5000);
      let worker: Worker | null = null;
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        worker?.terminate();
        worker = null;
      };

      const finish = (response: Omit<SandboxResponse, "type" | "id" | "durationMs" | "mode">) => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        cleanup();
        resolve({
          type: "ai-guard:sandbox-result",
          id: request.id,
          durationMs: Math.round(performance.now() - started),
          mode: request.mode,
          ...response,
        });
      };

      try {
        const blob = new Blob([WORKER_SOURCE], { type: "application/javascript" });
        const url = URL.createObjectURL(blob);
        worker = new Worker(url);
        URL.revokeObjectURL(url);
      } catch (err) {
        finish({ ok: false, logs: [], value: null, error: `Sandbox worker unavailable: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }

      worker.onmessage = (event: MessageEvent<{ ok: boolean; logs: string[]; value: string | null; error: string | null }>) => {
        finish({ ok: event.data.ok, logs: event.data.logs, value: event.data.value, error: event.data.error });
      };
      worker.onerror = (event: ErrorEvent) => {
        finish({ ok: false, logs: [], value: null, error: event.message || "worker error" });
      };

      timer = setTimeout(() => {
        finish({
          ok: false,
          logs: [],
          value: null,
          error: `Execution exceeded ${timeoutMs}ms and was terminated. Infinite loops cannot run away inside the sandbox.`,
        });
      }, timeoutMs);

      worker.postMessage({ code: request.code, mode: request.mode });
    });
}

const runner = createSandboxRunner();

window.addEventListener("message", (event: MessageEvent<SandboxRequest>) => {
  const request = event.data;
  if (!request || request.type !== "ai-guard:sandbox") return;
  void runner(request).then((response) => {
    (event.source as WindowProxy | null)?.postMessage?.(response, { targetOrigin: "*" });
  });
});

// Announce readiness to any parent frame.
try {
  window.parent?.postMessage({ type: "ai-guard:sandbox-ready" }, "*");
} catch {
  /* no parent */
}
