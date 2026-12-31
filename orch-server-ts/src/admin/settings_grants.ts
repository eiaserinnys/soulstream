import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export const settingsPages = [
  "audit_log", "contradictions", "access_explain", "session_review",
  "card_dispatch", "summaries", "node_placement", "usage_view_all",
] as const;

export type SettingsPage = typeof settingsPages[number];

export async function settingsGrants(sql: LivePostgresSql, email: string) {
  return sql<{ settingsId: SettingsPage; roleId: string; roleName: string; groupName: string | null }[]>`
    SELECT DISTINCT e.settings_id AS "settingsId", r.id AS "roleId", r.name AS "roleName", g.name AS "groupName"
    FROM users u
    JOIN role_assignments a ON (a.principal_kind='user' AND a.principal_id=u.id)
      OR (a.principal_kind='group' AND a.principal_id IN (SELECT group_id FROM group_members WHERE user_id=u.id))
    LEFT JOIN groups g ON a.principal_kind='group' AND g.id=a.principal_id
    JOIN roles r ON r.id=a.role_id
    JOIN role_entries e ON e.role_id=r.id
    WHERE u.email=${email} AND NOT u.disabled AND e.resource_kind='settings_tab'
      AND e.effect='allow' AND e.level='view' AND e.settings_id=ANY(${[...settingsPages]}::text[])
    ORDER BY "roleName", "groupName"`;
}
