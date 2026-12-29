import type { CatalogState } from "../shared/catalog-types";

export interface BootstrapAuth {
  config: {
    authEnabled: boolean;
    devModeEnabled?: boolean;
    passwordLoginEnabled?: boolean;
    ldapLoginEnabled?: boolean;
    oidcProviders?: Array<{ id: string; name: string }>;
    tailscaleAuthEnabled?: boolean;
  };
  status: { authenticated: boolean; user?: { email?: string; canUsePlanner?: boolean; isAdmin?: boolean } | null };
}

export interface BootstrapPayload {
  auth: BootstrapAuth;
  minCacheSchemaVersion: number;
  preferences?: unknown;
  folders?: Pick<CatalogState, "homeFolderId" | "folders" | "folderLevels" | "folderRootLevel"> | null;
  starredFolders?: unknown;
  persistentSessions?: unknown;
}

export type BootstrapSection = "auth" | "preferences" | "folders" | "starredFolders" | "persistentSessions";

/** A screen opened later than this reads its own current data instead of the boot snapshot. */
const SECTION_FRESH_MS = 30_000;

let request: Promise<BootstrapPayload | null> | null = null;
let cached: BootstrapPayload | null = null;
let receivedAt = 0;
let generation = 0;
const consumed = new Set<BootstrapSection>();

export function fetchBootstrap(): Promise<BootstrapPayload | null> {
  request ??= load(generation);
  return request;
}

export function getCachedBootstrap(): BootstrapPayload | null {
  return cached;
}

export function peekBootstrapSection<K extends BootstrapSection>(
  section: K,
): NonNullable<BootstrapPayload[K]> | null {
  if (!cached || consumed.has(section) || Date.now() - receivedAt > SECTION_FRESH_MS) return null;
  return cached[section] ?? null;
}

export function consumeBootstrapSection<K extends BootstrapSection>(
  section: K,
): NonNullable<BootstrapPayload[K]> | null {
  const value = peekBootstrapSection(section);
  if (value !== null) consumed.add(section);
  return value;
}

/** Drops the boot snapshot when the signed-in identity ends. */
export function clearBootstrapCache(): void {
  generation += 1;
  cached = null;
  request = Promise.resolve(null);
}

export function resetBootstrapCacheForTests(): void {
  generation += 1;
  cached = null;
  request = null;
  consumed.clear();
}

async function load(startedGeneration: number): Promise<BootstrapPayload | null> {
  try {
    const response = await fetch("/api/bootstrap", { credentials: "same-origin" });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (startedGeneration !== generation || !isBootstrapPayload(payload)) return null;
    cached = payload;
    receivedAt = Date.now();
    return payload;
  } catch {
    return null;
  }
}

function isBootstrapPayload(value: unknown): value is BootstrapPayload {
  const auth = (value as Partial<BootstrapPayload> | null)?.auth;
  return typeof auth?.config?.authEnabled === "boolean"
    && typeof auth.status?.authenticated === "boolean";
}
