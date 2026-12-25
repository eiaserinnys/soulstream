import { recordChange } from "../audit/audit_writer.js";
import type { createAuthAudit } from "../audit/auth_audit.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { createAccessChangeNotifier } from "../runtime/access_change_notifier.js";
import {
  createBackendPermissionResolver,
  readBackendRoles,
  type Backend,
} from "../session/backend_permission.js";

export type BackendSetup = ReturnType<typeof createBackendSetup>;
export type SetupPolicy = Awaited<ReturnType<BackendSetup["policy"]>>;
export function createBackendSetup(
  db: Pick<LiveDbSqlResolver, "resolveSql">,
  audit: Pick<ReturnType<typeof createAuthAudit>, "recordRefusal">,
  liveIdentity: (node: string) => Promise<string | null> = async () => null,
) {
  const resolve = createBackendPermissionResolver(() => db.resolveSql(), liveIdentity);
  const changes = createAccessChangeNotifier();
  return {
    ...changes,
    accountRoles: async () => readBackendRoles(await db.resolveSql(), liveIdentity),
    async policy(email: string) {
      const sql = await db.resolveSql();
      const [user] = await sql<
        { id: string; disabled: boolean }[]
      >`SELECT id, disabled FROM users WHERE email=${email}`;
      if (!user) return null;
      return { id: user.id, disabled: user.disabled, ...(await resolve({ kind: "user", id: user.id })) };
    },
    refusal(email: string, reason: string) {
      audit.recordRefusal({ action: "backend.setup", channel: "web", reason }, email);
    },
    async change(action: string, userId: string, itemId: string) {
      await recordChange(await db.resolveSql(), {
        action,
        userId,
        channel: "web",
        itemKind: "backend",
        itemId,
      });
    },
    async accountQuestion(key: string) {
      const sql = await db.resolveSql();
      const affected = await sql<
        { name: string }[]
      >`SELECT DISTINCT r.name FROM role_entries e JOIN roles r ON e.role_id=r.id
        WHERE r.system_key IS DISTINCT FROM 'admin' AND e.resource_kind='backend_account'
        AND e.backend_id='antigravity' AND lower(e.account_key)=lower(${key}) AND e.effect='allow'
        AND e.level IN ('use','manage') ORDER BY r.name`;
      if (!affected.length) return;
      const roles = await readBackendRoles(sql, liveIdentity);
      return { roles: affected.map((r) => r.name), retained: roles("antigravity").allowed };
    },
    async accountChoice(key: string, userId: string, choice: "same" | "different") {
      const sql = await db.resolveSql();
      if (!sql.begin) throw new Error("Account choice requires transactions");
      return sql.begin(async (tx) => {
        const removed =
          choice === "different"
            ? await tx`DELETE FROM role_entries e USING roles r
          WHERE r.id=e.role_id AND r.system_key IS DISTINCT FROM 'admin' AND e.resource_kind='backend_account'
          AND e.backend_id='antigravity' AND lower(e.account_key)=lower(${key}) AND e.effect='allow'
          AND e.level IN ('use','manage') RETURNING e.role_id`
            : [];
        await recordChange(tx, {
          action: "backend.antigravity." + choice,
          channel: "web",
          userId,
          itemKind: "backend_account",
          itemId: key,
        });
        return removed.length > 0;
      });
    },
    async removeAllows(key: string, userId: string) {
      const sql = await db.resolveSql();
      if (!sql.begin) throw new Error("Account cleanup requires transactions");
      const changed = await sql.begin(async (tx) => {
        const deleted = await tx`DELETE FROM role_entries WHERE resource_kind='backend_account'
          AND backend_id='claude' AND lower(account_key)=${key} AND effect='allow'
          AND NOT EXISTS (SELECT 1 FROM claude_central_accounts WHERE id=${key})
          RETURNING role_id`;
        if (deleted.length)
          await recordChange(tx, {
            action: "backend.account.allows_removed",
            channel: "web",
            userId,
            itemKind: "backend_account",
            itemId: key,
          });
        return deleted.length > 0;
      });
      if (changed) await changes.notify();
    },
  };
}

export function setupPayload(admin: boolean, policy: SetupPolicy) {
  const backends: Backend[] = ["claude", "codex", "antigravity"];
  return {
    manageableBackends: backends.filter((b) => admin || policy?.canSetUp(b)),
    canManageAccounts: admin || backends.some((b) => policy?.canManageAny(b)),
  };
}
