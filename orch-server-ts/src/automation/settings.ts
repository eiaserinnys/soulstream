import { automationSettingsSchema, type AutomationSettings, type Sql } from "./types.js";
export { folderAutomationBindingsSchema } from "./types.js";
export async function readSettings(sql: Sql) {
  const [row] = await sql`SELECT version,value FROM system_settings WHERE setting_key='automation'`;
  return row ? { version: Number(row.version), value: automationSettingsSchema.parse(row.value) } : null;
}
export async function updateSettings(sql: Sql, version: number, input: AutomationSettings, user: string) {
  const value = sql.json(automationSettingsSchema.parse(input));
  const [row] =
    version === 0
      ? await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('automation',${value},${user}) ON CONFLICT DO NOTHING RETURNING version`
      : await sql`UPDATE system_settings SET value=${value},updated_by=${user},updated_at=now(),version=version+1 WHERE setting_key='automation' AND version=${version} RETURNING version`;
  if (!row) throw Error("automation settings version conflict");
  return Number(row.version);
}
