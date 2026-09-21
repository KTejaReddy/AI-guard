/**
 * Adapter registry.
 *
 * Resolves the adapter for a URL, provides the generic fallback, and exposes the
 * host patterns used by the manifest and by the "enable on this site" flow.
 */

import { SUPPORTED_SITES } from "../database/settings";
import { genericAdapter } from "./shared/factory";
import { AI_ADAPTERS } from "./sites";
import type { SiteAdapter } from "./types";

export const ALL_ADAPTERS: SiteAdapter[] = [...AI_ADAPTERS, genericAdapter];

/** Adapter for a URL, or null when this is not an AI site we handle. */
export function adapterForUrl(url: string): SiteAdapter | null {
  for (const adapter of AI_ADAPTERS) {
    try {
      if (adapter.matches(url)) return adapter;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** Adapter for a URL, falling back to the generic adapter. */
export function adapterForUrlOrGeneric(url: string): SiteAdapter {
  return adapterForUrl(url) ?? genericAdapter;
}

export function adapterById(id: string): SiteAdapter | null {
  return ALL_ADAPTERS.find((a) => a.id === id) ?? null;
}

/** Every host pattern we declare in the manifest / dynamic registration. */
export function hostPatterns(): string[] {
  const hosts = new Set<string>();
  for (const site of SUPPORTED_SITES) {
    for (const host of site.hosts) hosts.add(`https://${host}/*`);
  }
  return Array.from(hosts);
}

/** Hostnames only (for the manifest content_scripts matches list). */
export function hostNames(): string[] {
  const hosts = new Set<string>();
  for (const adapter of AI_ADAPTERS) for (const host of adapter.hosts) hosts.add(host);
  return Array.from(hosts);
}

export function siteLabelForUrl(url: string): string {
  const adapter = adapterForUrl(url);
  if (adapter) return adapter.name;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "unknown";
  }
}

export interface AdapterHealth {
  id: string;
  name: string;
  matched: boolean;
  capabilities: ReturnType<SiteAdapter["capabilities"]>;
  note: string;
  generic: boolean;
  packVersion: number;
  domVerified: string;
}

/** Used by the popup/dashboard to show detection status for the active tab. */
export function adapterHealth(url: string, doc: Document): AdapterHealth[] {
  const active = adapterForUrl(url);
  return ALL_ADAPTERS.filter((a) => a.generic || a === active).map((adapter) => ({
    id: adapter.id,
    name: adapter.name,
    matched: adapter === active,
    capabilities: adapter.capabilities(doc),
    note: adapter.note,
    generic: adapter.generic,
    packVersion: adapter.packVersion,
    domVerified: adapter.domVerified,
  }));
}

export { genericAdapter };
