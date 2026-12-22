import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { expireAuditPartitions } from "./audit_writer.js";

export const minimumAuditRetentionDays = 30;
const defaultAuditRetentionDays = 365;
const key = "audit_retention_days";

export async function readAuditRetentionDays(sql: (strings: TemplateStringsArray, key: string) => readonly { days?: unknown }[] | Promise<readonly { days?: unknown }[]>): Promise<number> {
  const [setting] = await sql`SELECT value->>'days' AS days FROM system_settings WHERE setting_key = ${key}`;
  return Number(setting?.days ?? defaultAuditRetentionDays);
}

export function createAuditRetention(db: LiveDbSqlResolver) {
  return {
    async set(days: number, email: string): Promise<void> {
      const sql = await db.resolveSql();
      if (!sql.begin) throw new Error("Database transactions are required");
      await sql.begin(async (tx) => {
        await tx`INSERT INTO system_settings (setting_key, value, updated_by)
          VALUES (${key}, ${tx.json({ days })}, ${email})
          ON CONFLICT (setting_key) DO UPDATE SET value = excluded.value,
            updated_by = excluded.updated_by, updated_at = now(), version = system_settings.version + 1`;
      });
    },
    async expire(): Promise<void> {
      const sql = await db.resolveSql();
      await expireAuditPartitions(sql, await readAuditRetentionDays(sql));
    },
  };
}
