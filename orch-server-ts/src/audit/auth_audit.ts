import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { createAuditWriter, recordChange, type AuditEntry } from "./audit_writer.js";
import { isUuid } from "../http/uuid.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";

const adminNoticeCooldownMs = 10 * 60 * 1000;
const attemptedIdentityMaxLength = 320;

export function createAuthAudit(db: LiveDbSqlResolver, notifyAdmin?: () => Promise<void>) {
  let writer: Promise<ReturnType<typeof createAuditWriter>> | undefined;
  const queued = new Set<Promise<void>>();
  let nextAdminNoticeAt = 0;
  async function failure(error: unknown): Promise<void> {
    console.error("Could not write authentication audit events", error);
    const now = Date.now();
    if (!notifyAdmin || now < nextAdminNoticeAt) return;
    nextAdminNoticeAt = now + adminNoticeCooldownMs;
    try {
      await notifyAdmin();
    } catch (noticeError) {
      console.error("Could not notify Admin of the audit write failure", noticeError);
    }
  }
  function enqueue(type: "recordRefusal" | "recordItemRead" | "recordSearch", entry: AuditEntry, email?: string): void {
    writer ??= db.resolveSql().then(sql => createAuditWriter(sql, failure)).catch(error => {
      writer = undefined;
      throw error;
    });
    const pending = writer.then(async buffer => {
      if (entry.agentSessionId) {
        const sql = await db.resolveSql();
        const actor = entry.invokerChain ? entry : await resolveAgentEffectivePermission(sql, entry.agentSessionId);
        const invoker = actor.invokerChain?.at(-1)?.userId;
        entry = {
          ...entry,
          userId: invoker && isUuid(invoker) ? invoker : entry.userId,
          agentProfileId: actor.agentProfileId ?? entry.agentProfileId,
          agentOwnerUserId: actor.agentOwnerUserId ?? undefined,
          invokerChain: actor.invokerChain,
        };
      }
      if (entry.agentSessionId && !isUuid(entry.agentSessionId)) {
        entry = { ...entry, agentSessionId: undefined };
      }
      if (email && !entry.userId) {
        const sql = await db.resolveSql();
        const [user] = await sql`SELECT id FROM users WHERE email = ${email}`;
        if (user) entry = { ...entry, userId: String(user.id) };
      }
      buffer[type](entry);
    }).catch(failure);
    queued.add(pending);
    void pending.finally(() => queued.delete(pending));
  }
  return {
    recordRefusal: (entry: AuditEntry, email?: string) => enqueue("recordRefusal", entry, email),
    recordRead: (entry: AuditEntry, email?: string) => enqueue("recordItemRead", entry, email),
    recordSearch: (entry: AuditEntry, email?: string) => enqueue("recordSearch", entry, email),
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
      const identity = attemptedIdentity === undefined ? undefined
        : Array.from(attemptedIdentity.replace(/[\0\uD800-\uDFFF]/gu, "")).slice(0, attemptedIdentityMaxLength).join("");
      enqueue("recordRefusal", { action, channel: "web", attemptedIdentity: identity });
    },
    async close(): Promise<void> {
      await Promise.all(queued);
      const buffer = await writer?.catch(() => undefined);
      await buffer?.close();
    },
  };
}
