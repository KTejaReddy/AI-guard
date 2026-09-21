/**
 * Background router.
 *
 * Single entry point for every message. Handlers are looked up by type, errors are
 * caught and converted into `{ ok: false, error }` so the UI can report failures
 * instead of hanging.
 */

import type { ApiMap, ApiType } from "../utils/messaging";
import { auditHandlers } from "./handlers.audit";
import { memoryHandlers } from "./handlers.memory";
import type { Handler } from "./handlers.memory";
import { log } from "../utils/log";

type AnyHandler = (payload: unknown, sender: chrome.runtime.MessageSender) => Promise<unknown>;

const handlers: Record<string, AnyHandler> = {
  ...(memoryHandlers as Record<string, AnyHandler>),
  ...(auditHandlers as Record<string, AnyHandler>),
};

export interface BackgroundResponse {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export function knownTypes(): string[] {
  return Object.keys(handlers);
}

/** Route one request. Never throws. */
export async function route(
  type: string,
  payload: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<BackgroundResponse> {
  const handler = handlers[type];
  if (!handler) return { ok: false, error: `Unknown request type: ${type}` };
  try {
    const data = await handler(payload, sender);
    return { ok: true, data };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error(`handler ${type} failed:`, message);
    return { ok: false, error: message };
  }
}

export function isApiType(type: string): type is ApiType {
  return type in handlers;
}

export type { Handler, ApiMap };
