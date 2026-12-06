import type { SqlClient } from "../control_plane/control_plane_types.js";
import { VersionedSettingStore, type SettingRow } from "./versioned_setting_store.js";

export const ANTIGRAVITY_ACKNOWLEDGEMENTS = {
  ko: "인지했습니다",
  en: "I acknowledge",
  ja: "了承しました",
  "zh-Hans": "我已知悉",
} as const;
const ACKNOWLEDGEMENT_PHRASES = new Set<string>(Object.values(ANTIGRAVITY_ACKNOWLEDGEMENTS));
const SETTING_KEY = "antigravity_backend";
const SEED_ACTOR = "system:antigravity-seed";

export type AntigravityBackendValue = { enabled: boolean; acknowledged_at?: string };
export type AntigravityBackendResult = {
  value: AntigravityBackendValue;
  version: number;
  source: "default" | "settings";
};
export type AntigravityBackendUpdate = { value: unknown; expectedVersion: number; updatedBy: string };

export class AntigravityBackendError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

/**
 * Seeds the install-wide switch once: an install that already runs Antigravity
 * (sessions or agent profiles pointing at one of its presets) keeps it on, a fresh one starts off.
 */
export async function seedAntigravityBackend(
  sql: SqlClient,
  antigravityPresetIds: readonly string[],
  info: (message: string) => void,
): Promise<void> {
  const ids = [...antigravityPresetIds];
  const rows = await sql<Array<{ value: AntigravityBackendValue }>>`
    INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
    SELECT ${SETTING_KEY}, jsonb_build_object('enabled',
        EXISTS (SELECT 1 FROM sessions WHERE model_preset = ANY(${ids}::text[]))
        OR EXISTS (SELECT 1 FROM agent_profiles WHERE default_preset = ANY(${ids}::text[]))),
      1, NOW(), ${SEED_ACTOR}
    ON CONFLICT (setting_key) DO NOTHING
    RETURNING value`;
  const seeded = rows[0];
  if (seeded) info(`Antigravity backend setting seeded: enabled=${String(seeded.value.enabled)}`);
}

/** Process-local cache of the install-wide Antigravity switch; a missing row means off. */
export class AntigravityBackendSettings {
  private cached: SettingRow | null = null;
  private readonly store: VersionedSettingStore;

  constructor(sql: () => Promise<SqlClient>, warn: (message: string) => void) {
    this.store = new VersionedSettingStore(sql, warn);
  }

  async start(): Promise<void> {
    await this.refresh();
    this.store.schedule(() => this.refresh());
  }
  close(): void { this.store.close(); }

  enabled(): boolean {
    const value = this.cached?.value as AntigravityBackendValue | undefined;
    return value?.enabled === true;
  }

  refresh(): Promise<void> {
    return this.store.refresh("Failed to refresh Antigravity backend setting", read => read(SETTING_KEY), (row, current) => {
      if (current) this.cached = row;
    });
  }

  async get(): Promise<AntigravityBackendResult> {
    if (!this.cached) return { value: { enabled: false }, version: 0, source: "default" };
    return { value: this.cached.value as AntigravityBackendValue, version: Number(this.cached.version), source: "settings" };
  }

  async put(input: AntigravityBackendUpdate): Promise<AntigravityBackendResult> {
    const messages: string[] = [];
    const raw = input.value as { enabled?: unknown; acknowledgement?: unknown } | null;
    const enabled = raw && typeof raw === "object" ? raw.enabled : undefined;
    if (typeof enabled !== "boolean") messages.push("value.enabled: must be a boolean");
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
      messages.push("expectedVersion: must be a non-negative safe integer");
    }
    if (typeof input.updatedBy !== "string" || !input.updatedBy.trim()) {
      messages.push("updatedBy: must be a non-empty string");
    }
    if (messages.length) throw new AntigravityBackendError(422, "ANTIGRAVITY_BACKEND_INVALID", messages.join("; "));
    if (enabled === true && (typeof raw?.acknowledgement !== "string" || !ACKNOWLEDGEMENT_PHRASES.has(raw.acknowledgement))) {
      throw new AntigravityBackendError(422, "ANTIGRAVITY_ACKNOWLEDGEMENT_REQUIRED",
        "value.acknowledgement: must exactly match a supported acknowledgement phrase to enable");
    }
    const stored: AntigravityBackendValue = enabled === true
      ? { enabled: true, acknowledged_at: new Date().toISOString() }
      : { enabled: false };
    const row = await this.store.write(SETTING_KEY, stored, input.expectedVersion, input.updatedBy);
    if (!row) {
      await this.refresh();
      throw new AntigravityBackendError(409, "ANTIGRAVITY_BACKEND_CONFLICT", "Antigravity setting changed; reload before saving");
    }
    this.cached = row;
    return { value: stored, version: Number(row.version), source: "settings" };
  }
}
