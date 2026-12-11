import { z } from "zod";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { VersionedSettingStore, type SettingRow } from "./versioned_setting_store.js";

const origin = z.string().refine(value => {
  if (!/^https?:\/\/[^\s/?#;"'*\\]+$/i.test(value)) return false;
  try { const url = new URL(value); return !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash; }
  catch { return false; }
}, "Expected an HTTP(S) origin without a path or wildcard");
const schemas = {
  publish_origins: z.object({ origins: z.array(origin).refine(values => new Set(values.map(value => { try { return new URL(value).origin.toLowerCase(); } catch { return value; } })).size === values.length, "Duplicate origin") }).strict(),
  skill_catalogs: z.object({ skillCatalogNodeId: z.string().uuid().nullable(), domainCatalogNodeId: z.string().uuid().nullable() }).strict(),
  search_index_retention: z.object({ toolIndexRetentionDays: z.number().int().positive().max(3650).nullable() }).strict(),
  system_timezone: z.object({ timezone: z.string().trim().min(1).refine(value => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "Expected an IANA timezone") }).strict(),
};
type Key = keyof typeof schemas;
type Row = SettingRow;
type Catalogs = z.infer<typeof schemas.skill_catalogs>;
type Entry = { value: z.infer<(typeof schemas)[Key]>; version: number };
export class InstallationSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly issues: unknown[] = []) { super(message); }
}
export class InstallationSettings {
  private cache: Partial<Record<Key, Entry>> = {};
  private readonly store: VersionedSettingStore;
  constructor(private readonly sql: () => Promise<SqlClient>, private readonly warn: (message: string) => void,
    private readonly install: Catalogs = { skillCatalogNodeId: null, domainCatalogNodeId: null },
    private readonly installTimezone?: string | null, private readonly onTimezoneChange: () => Promise<void> = async () => {}) {
    this.store = new VersionedSettingStore(sql, warn);
  }
  async start(): Promise<void> {
    const parsed = schemas.skill_catalogs.safeParse(this.install);
    if (parsed.success && (parsed.data.skillCatalogNodeId || parsed.data.domainCatalogNodeId)) {
      try {
        const sql = await this.sql();
        await sql`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
          VALUES (${"skill_catalogs"}, ${sql.json(parsed.data)}, 1, NOW(), ${"system:install-input"}) ON CONFLICT (setting_key) DO NOTHING`;
      } catch (error) { this.warn(`Failed to seed skill catalogs: ${String(error)}`); }
    }
    if (this.installTimezone) {
      try {
        const sql = await this.sql();
        const existing = await sql<Row[]>`SELECT value, version FROM system_settings WHERE setting_key=${"system_timezone"}`;
        if (!existing.length) {
          const timezone = schemas.system_timezone.safeParse({ timezone: this.installTimezone });
          if (!timezone.success) this.warn("Invalid SYSTEM_TIMEZONE install input");
          else {
          const rows = await sql<Row[]>`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
            VALUES (${"system_timezone"}, ${sql.json(timezone.data)}, 1, NOW(), ${"system:install-input"}) ON CONFLICT (setting_key) DO NOTHING RETURNING value, version`;
          if (rows.length) await this.onTimezoneChange();
          }
        }
      } catch (error) { this.warn(`Failed to seed system timezone: ${String(error)}`); }
    }
    await this.refresh();
    this.store.schedule(() => this.refresh());
  }
  close(): void { this.store.close(); }
  publishOrigins = (): string[] => (this.cache.publish_origins?.value as z.infer<typeof schemas.publish_origins> | undefined)?.origins ?? [];
  skillCatalogs = (): Catalogs => (this.cache.skill_catalogs?.value as Catalogs | undefined) ?? { skillCatalogNodeId: null, domainCatalogNodeId: null };
  searchIndexRetentionDays = (): number | null => (this.cache.search_index_retention?.value as z.infer<typeof schemas.search_index_retention> | undefined)?.toolIndexRetentionDays ?? null;
  systemTimezone = (): string => (this.cache.system_timezone?.value as z.infer<typeof schemas.system_timezone> | undefined)?.timezone ?? "UTC";
  refresh(): Promise<void> {
    return this.store.refresh("Failed to refresh installation settings", async read => {
      const next: Partial<Record<Key, Entry>> = {};
      for (const key of Object.keys(schemas) as Key[]) {
        const row = await read(key);
        if (row) next[key] = { value: schemas[key].parse(row.value), version: Number(row.version) };
      }
      return next;
    }, (next, current) => {
      if (current) this.cache = next;
    });
  }
  async get(key: Key) { const entry = this.cache[key]; return entry ? { ...entry, source: "settings" as const } : { value: null, version: 0, source: "default" as const }; }
  async put(key: Key, input: { value: unknown; expectedVersion: number; updatedBy: string }) {
    const parsed = schemas[key].safeParse(input.value);
    const issues = parsed.success ? [] : parsed.error.issues.map(issue => ({ path: issue.path.map(String), message: issue.message }));
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) issues.push({ path: ["expectedVersion"], message: "Expected a non-negative safe integer" });
    if (!input.updatedBy?.trim()) issues.push({ path: ["updatedBy"], message: "Expected a non-empty actor" });
    if (!parsed.success || issues.length) throw new InstallationSettingsError(422, "INSTALLATION_SETTINGS_INVALID", "Invalid installation settings", issues);
    const previousTimezone = this.systemTimezone();
    const row = await this.store.write(key, parsed.data, input.expectedVersion, input.updatedBy);
    if (!row) { await this.refresh(); throw new InstallationSettingsError(409, "INSTALLATION_SETTINGS_CONFLICT", "Settings changed; reload before saving"); }
    this.cache[key] = { value: parsed.data, version: Number(row.version) };
    if (key === "system_timezone" && previousTimezone !== this.systemTimezone()) await this.onTimezoneChange();
    return this.get(key);
  }
}
