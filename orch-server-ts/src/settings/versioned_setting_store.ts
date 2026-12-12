import type { SqlClient } from "../control_plane/control_plane_types.js";

const REFRESH_INTERVAL_MS = 30_000;

export type SettingRow = {
  value: unknown;
  version: number | string;
  updated_at: Date | string | null;
  updated_by: string | null;
};

/**
 * The shared row access of the `system_settings` caches: read one key, refresh on a timer
 * without overwriting a newer local write, and write with optimistic versioning
 * (expectedVersion 0 inserts, a positive one updates only the matching version).
 */
export class VersionedSettingStore {
  private revision = 0;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly sql: () => Promise<SqlClient>,
    private readonly warn: (message: string) => void,
  ) {}

  schedule(refresh: () => Promise<void>): void {
    this.timer = setInterval(() => { void refresh(); }, REFRESH_INTERVAL_MS);
    this.timer.unref();
  }

  close(): void { if (this.timer) clearInterval(this.timer); }

  /** `apply` runs even after a newer local write (`current` false); a failure keeps the last cached value. */
  async refresh<T>(
    failure: string,
    load: (read: (key: string) => Promise<SettingRow | null>) => Promise<T>,
    apply: (loaded: T, current: boolean) => void,
  ): Promise<void> {
    const revision = this.revision;
    try {
      const sql = await this.sql();
      const loaded = await load(async (key) => {
        const rows = await sql<SettingRow[]>`SELECT value, version, updated_at, updated_by FROM system_settings WHERE setting_key=${key}`;
        return rows[0] ?? null;
      });
      apply(loaded, revision === this.revision);
    } catch (error) {
      this.warn(`${failure}: ${String(error)}`);
    }
  }

  /** Returns the stored row, or null when the version no longer matches. */
  async write(key: string, value: unknown, expectedVersion: number, updatedBy: string): Promise<SettingRow | null> {
    const sql = await this.sql();
    const json = sql.json(value as never);
    const actor = updatedBy.trim().toLowerCase();
    const rows = expectedVersion === 0
      ? await sql<SettingRow[]>`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
          VALUES (${key}, ${json}, 1, NOW(), ${actor}) ON CONFLICT (setting_key) DO NOTHING RETURNING value, version, updated_at, updated_by`
      : await sql<SettingRow[]>`UPDATE system_settings SET value=${json}, version=version+1, updated_at=NOW(), updated_by=${actor}
          WHERE setting_key=${key} AND version=${expectedVersion} RETURNING value, version, updated_at, updated_by`;
    const row = rows[0] ?? null;
    if (row) this.revision++;
    return row;
  }
}
