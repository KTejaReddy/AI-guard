/**
 * Tiny logger. AI Guard ships with verbose logging off; warnings always surface
 * so that adapter failures are visible without spamming normal pages.
 */

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

let currentLevel: LogLevel = "warn";
const PREFIX = "[AI Guard]";

export function setLogLevel(level: LogLevel): void {
  currentLevel = level;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

function enabled(level: Exclude<LogLevel, "silent">): boolean {
  return ORDER[level] >= ORDER[currentLevel];
}

export const log = {
  debug(...args: unknown[]): void {
    if (enabled("debug")) console.debug(PREFIX, ...args);
  },
  info(...args: unknown[]): void {
    if (enabled("info")) console.info(PREFIX, ...args);
  },
  warn(...args: unknown[]): void {
    if (enabled("warn")) console.warn(PREFIX, ...args);
  },
  error(...args: unknown[]): void {
    if (enabled("error")) console.error(PREFIX, ...args);
  },
};
