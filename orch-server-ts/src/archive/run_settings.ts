import { z } from "zod";

import type { SqlClient } from "../control_plane/control_plane_types.js";
import { VersionedSettingStore } from "../settings/versioned_setting_store.js";

const schema = z.object({
  mode: z.enum(["off", "internal", "external"]),
  retentionDays: z.number().int().min(1).max(3650),
  runAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected a 24-hour HH:MM time"),
}).strict();

export type ArchiveRunSettings = z.infer<typeof schema>;
export type ArchiveRunSettingsView = { value: ArchiveRunSettings; version: number };
export const DEFAULT_ARCHIVE_RUN_SETTINGS: ArchiveRunSettings = { mode: "off", retentionDays: 14, runAt: "03:00" };

export class ArchiveRunSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

export function createArchiveRunSettings(resolveSql: () => Promise<SqlClient>) {
  const versions = new VersionedSettingStore(resolveSql, () => {});
  async function getSettings(): Promise<ArchiveRunSettingsView> {
    const sql = await resolveSql();
    const rows = await sql`SELECT value, version FROM system_settings WHERE setting_key = 'archive_run'`;
    if (!rows[0]) return { value: { ...DEFAULT_ARCHIVE_RUN_SETTINGS }, version: 0 };
    const parsed = schema.safeParse(rows[0].value);
    if (!parsed.success) throw new ArchiveRunSettingsError(503, "archive_run_unavailable", "Stored archive run settings are invalid");
    return { value: parsed.data, version: Number(rows[0].version) };
  }
  async function updateSettings(value: unknown, expectedVersion: number, actor: string): Promise<ArchiveRunSettingsView> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
      throw new ArchiveRunSettingsError(400, "archive_run_invalid", "Invalid expectedVersion");
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new ArchiveRunSettingsError(400, "archive_run_invalid", "Invalid archive run settings");
    const current = await getSettings();
    if (current.version !== expectedVersion) {
      throw new ArchiveRunSettingsError(409, "archive_run_conflict", "Settings changed. Reload before saving.");
    }
    const row = await versions.write("archive_run", parsed.data, expectedVersion, actor);
    if (!row) throw new ArchiveRunSettingsError(409, "archive_run_conflict", "Settings changed. Reload before saving.");
    return { value: parsed.data, version: Number(row.version) };
  }
  return { getSettings, updateSettings };
}

/** Reads the installation timezone for trigger paths that run outside the orchestrator process. */
export async function readSystemTimezone(sql: SqlClient): Promise<string> {
  const rows = await sql`SELECT value FROM system_settings WHERE setting_key = 'system_timezone'`;
  const timezone = (rows[0]?.value as { timezone?: unknown } | undefined)?.timezone;
  if (typeof timezone !== "string" || !timezone.trim()) return "UTC";
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); return timezone; } catch { return "UTC"; }
}
