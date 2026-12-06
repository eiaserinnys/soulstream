import { z } from "zod";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { atomInstancesSchema, mergeAtomKeys, publicAtomSettings, type AtomInstances, type AtomInstallInput } from "./atom_instances.js";

const origin = z.string().refine(value => {
  if (!/^https?:\/\/[^\s/?#;"'*\\]+$/i.test(value)) return false;
  try { const url = new URL(value); return !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash; }
  catch { return false; }
}, "Expected an HTTP(S) origin without a path or wildcard");
const schemas = {
  atom_instances: atomInstancesSchema,
  publish_origins: z.object({ origins: z.array(origin).refine(values => new Set(values.map(value => { try { return new URL(value).origin.toLowerCase(); } catch { return value; } })).size === values.length, "Duplicate origin") }).strict(),
  skill_catalogs: z.object({ skillCatalogNodeId: z.string().uuid().nullable(), domainCatalogNodeId: z.string().uuid().nullable() }).strict(),
  system_timezone: z.object({ timezone: z.string().trim().min(1).refine(value => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "Expected an IANA timezone") }).strict(),
};
type Key = keyof typeof schemas;
type Row = { value: unknown; version: number | string };
type Catalogs = z.infer<typeof schemas.skill_catalogs>;
type Entry = { value: z.infer<(typeof schemas)[Key]>; version: number };
export class InstallationSettingsError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly issues: unknown[] = []) { super(message); }
}
export class InstallationSettings {
  private cache: Partial<Record<Key, Entry>> = {};
  private revision = 0;
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly sql: () => Promise<SqlClient>, private readonly warn: (message: string) => void,
    private readonly install: Catalogs = { skillCatalogNodeId: null, domainCatalogNodeId: null },
    private readonly installTimezone?: string | null, private readonly onTimezoneChange: () => Promise<void> = async () => {},
    private readonly installAtom?: AtomInstallInput) {}
  async start(): Promise<void> {
    if (this.installAtom?.enabled && this.installAtom.serverUrl.trim()) {
      try {
        const sql = await this.sql();
        const existing = await sql<Row[]>`SELECT value, version FROM system_settings WHERE setting_key=${"atom_instances"}`;
        if (!existing.length) {
          // Existing atom_ref blocks use this installation seed id.
          const seedId = "atom";
          const parsed = atomInstancesSchema.safeParse({ defaultId: seedId, instances: [{ id: seedId, label: seedId, serverUrl: this.installAtom.serverUrl, publicUrl: this.installAtom.publicUrl, rootNodeId: this.installAtom.rootNodeId, apiKey: this.installAtom.apiKey }] });
          if (parsed.success) await sql`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
            VALUES (${"atom_instances"}, ${sql.json(parsed.data)}, 1, NOW(), ${"system:install-input"}) ON CONFLICT (setting_key) DO NOTHING`;
          else this.warn("Invalid atom installation input");
        }
      } catch { this.warn("Failed to seed atom installation input"); }
    }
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
    this.timer = setInterval(() => { void this.refresh(); }, 30_000);
    this.timer.unref();
  }
  close(): void { if (this.timer) clearInterval(this.timer); }
  publishOrigins = (): string[] => (this.cache.publish_origins?.value as z.infer<typeof schemas.publish_origins> | undefined)?.origins ?? [];
  skillCatalogs = (): Catalogs => (this.cache.skill_catalogs?.value as Catalogs | undefined) ?? { skillCatalogNodeId: null, domainCatalogNodeId: null };
  systemTimezone = (): string => (this.cache.system_timezone?.value as z.infer<typeof schemas.system_timezone> | undefined)?.timezone ?? "UTC";
  atomInstances = (): AtomInstances | null => (this.cache.atom_instances?.value as AtomInstances | undefined) ?? null;
  runtimeAtomInstances = () => ({ version: this.cache.atom_instances?.version ?? 0, defaultId: this.atomInstances()?.defaultId ?? null, instances: this.atomInstances()?.instances ?? [] });
  async refresh(): Promise<void> {
    const revision = this.revision;
    try {
      const sql = await this.sql();
      const next: Partial<Record<Key, Entry>> = {};
      for (const key of Object.keys(schemas) as Key[]) {
        const rows = await sql<Row[]>`SELECT value, version FROM system_settings WHERE setting_key=${key}`;
        if (rows[0]) next[key] = { value: schemas[key].parse(rows[0].value), version: Number(rows[0].version) };
      }
      if (revision === this.revision) this.cache = next;
    } catch { this.warn("Failed to refresh installation settings"); }
  }
  async get(key: Key) { const entry = this.cache[key]; return entry ? { ...entry, value: key === "atom_instances" ? publicAtomSettings(entry.value as AtomInstances) : entry.value, source: "settings" as const } : { value: null, version: 0, source: "default" as const }; }
  async put(key: Key, input: { value: unknown; expectedVersion: number; updatedBy: string }) {
    const parsed = schemas[key].safeParse(key === "atom_instances" ? mergeAtomKeys(input.value, this.atomInstances()) : input.value);
    const issues = parsed.success ? [] : parsed.error.issues.map(issue => ({ path: issue.path.map(String), message: issue.message }));
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) issues.push({ path: ["expectedVersion"], message: "Expected a non-negative safe integer" });
    if (!input.updatedBy?.trim()) issues.push({ path: ["updatedBy"], message: "Expected a non-empty actor" });
    if (!parsed.success || issues.length) throw new InstallationSettingsError(422, "INSTALLATION_SETTINGS_INVALID", "Invalid installation settings", issues);
    const previousTimezone = this.systemTimezone();
    const sql = await this.sql();
    const json = sql.json(parsed.data);
    const actor = input.updatedBy.trim().toLowerCase();
    const rows = input.expectedVersion === 0
      ? await sql<Row[]>`INSERT INTO system_settings (setting_key, value, version, updated_at, updated_by)
          VALUES (${key}, ${json}, 1, NOW(), ${actor}) ON CONFLICT (setting_key) DO NOTHING RETURNING value, version`
      : await sql<Row[]>`UPDATE system_settings SET value=${json}, version=version+1, updated_at=NOW(), updated_by=${actor}
          WHERE setting_key=${key} AND version=${input.expectedVersion} RETURNING value, version`;
    if (!rows[0]) { await this.refresh(); throw new InstallationSettingsError(409, "INSTALLATION_SETTINGS_CONFLICT", "Settings changed; reload before saving"); }
    this.revision++;
    this.cache[key] = { value: parsed.data, version: Number(rows[0].version) };
    if (key === "system_timezone" && previousTimezone !== this.systemTimezone()) await this.onTimezoneChange();
    return this.get(key);
  }
}
