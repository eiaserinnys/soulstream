import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { createAuditWriter, recordChange } from "./audit_writer.js";

export function createAuthAudit(db: LiveDbSqlResolver, notifyAdmin?: () => Promise<void>) {
  let writer: Promise<ReturnType<typeof createAuditWriter>> | undefined;
  async function failure(error: unknown): Promise<void> {
    console.error("Could not write authentication audit events", error);
    try {
      await notifyAdmin?.();
    } catch (noticeError) {
      console.error("Could not notify Admin of the audit write failure", noticeError);
    }
  }
  return {
    async success(action: string, email: string): Promise<void> {
      const sql = await db.resolveSql();
      if (!sql.begin) throw new Error("Database transactions are required");
      await sql.begin(async tx => {
        const [user] = await tx`SELECT id FROM users WHERE email = ${email}`;
        if (!user) throw new Error("Audit actor is unavailable");
        if (action === "auth.sign_in.password") {
          const [setting] = await tx`SELECT updated_by FROM system_settings WHERE setting_key = 'password_login_enabled'`;
          if (setting?.updated_by === "system:password-recovery") action = "auth.sign_in.emergency_password";
        }
        await recordChange(tx, { action, channel: "web", userId: String(user.id) },
          action === "auth.sign_out" ? "change" : "sign_in");
      });
    },
    refusal(action: string, attemptedIdentity?: string): void {
      writer ??= db.resolveSql().then(sql => createAuditWriter(sql, failure)).catch(error => {
        writer = undefined;
        throw error;
      });
      void writer.then(buffer => buffer.recordRefusal({
        action, channel: "web", attemptedIdentity,
      })).catch(failure);
    },
    async close(): Promise<void> {
      const buffer = await writer?.catch(() => undefined);
      await buffer?.close();
    },
  };
}
