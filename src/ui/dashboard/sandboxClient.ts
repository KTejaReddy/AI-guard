/**
 * Sandbox client.
 *
 * The dashboard embeds the manifest-declared sandbox page in an iframe and talks to
 * it with postMessage. The sandbox page has no extension privileges, so code it runs
 * cannot touch AI Guard's data.
 */

export interface SandboxResult {
  ok: boolean;
  logs: string[];
  value: string | null;
  error: string | null;
  durationMs: number;
  mode: "parse" | "run";
}

let frame: HTMLIFrameElement | null = null;
let ready: Promise<HTMLIFrameElement> | null = null;
const pending = new Map<string, (result: SandboxResult) => void>();

function ensureFrame(): Promise<HTMLIFrameElement> {
  if (ready) return ready;
  ready = new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.style.position = "fixed";
    iframe.style.width = "1px";
    iframe.style.height = "1px";
    iframe.style.opacity = "0";
    iframe.style.pointerEvents = "none";
    iframe.src = chrome.runtime.getURL("ui/sandbox/index.html");
    const timeout = setTimeout(() => reject(new Error("Sandbox did not become ready")), 5000);
    window.addEventListener("message", (event: MessageEvent) => {
      const data = event.data as { type?: string; id?: string } | null;
      if (!data?.type) return;
      if (data.type === "ai-guard:sandbox-ready") {
        clearTimeout(timeout);
        resolve(iframe);
        return;
      }
      if (data.type === "ai-guard:sandbox-result" && data.id) {
        const resolver = pending.get(data.id);
        if (resolver) {
          pending.delete(data.id);
          resolver(event.data as SandboxResult);
        }
      }
    });
    document.body.appendChild(iframe);
    frame = iframe;
  });
  return ready;
}

/** Run a snippet in the sandbox (never in the dashboard's own context). */
export async function verifyInSandbox(code: string, mode: "parse" | "run", timeoutMs = 1500): Promise<SandboxResult> {
  try {
    const iframe = await ensureFrame();
    const id = `sandbox_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    return await new Promise<SandboxResult>((resolve) => {
      pending.set(id, resolve);
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve({
            ok: false,
            logs: [],
            value: null,
            error: "Sandbox timed out (the worker was terminated).",
            durationMs: timeoutMs,
            mode,
          });
        }
      }, timeoutMs + 1500);
      iframe.contentWindow?.postMessage({ type: "ai-guard:sandbox", id, code, mode, timeoutMs }, "*");
    });
  } catch (err) {
    return {
      ok: false,
      logs: [],
      value: null,
      error: err instanceof Error ? err.message : "Sandbox unavailable",
      durationMs: 0,
      mode,
    };
  }
}

export function sandboxFrame(): HTMLIFrameElement | null {
  return frame;
}
