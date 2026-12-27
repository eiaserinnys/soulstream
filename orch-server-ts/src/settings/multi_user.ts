import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { recordChange } from "../audit/audit_writer.js";
import { VersionedSettingStore } from "./versioned_setting_store.js";

const key = "multi_user";

export async function multiUserState(sql: LivePostgresSql, lock = false) {
  const [row] = lock
    ? await sql`SELECT value, version FROM system_settings WHERE setting_key=${key} FOR SHARE`
    : await sql`SELECT value, version FROM system_settings WHERE setting_key=${key}`;
  return {
    enabled: (row?.value as { enabled?: boolean } | undefined)?.enabled === true,
    version: Number(row?.version ?? 0),
  };
}

export async function saveMultiUser(sql: SqlClient, email: string, enabled: boolean, version: number) {
  return sql.begin(async (tx) => {
    const [actor] = await tx`SELECT id FROM users WHERE email=${email} AND is_admin AND NOT disabled`;
    if (!actor) throw new Error("Admin unavailable");
    const store = new VersionedSettingStore(async () => tx as unknown as SqlClient, console.warn);
    const row = await store.write(key, { enabled }, version, email);
    if (!row) return false;
    await recordChange(tx, {
      action: enabled ? "multi_user.enable" : "multi_user.disable",
      channel: "web",
      userId: String(actor.id),
      itemKind: "setting",
      itemId: key,
    });
    return true;
  });
}
