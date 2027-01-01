import type { UsageFilters, UsageStatsOptions } from "@soulstream/wire-schema/session-statistics";
import type { EventIngressSqlFragment } from "../node/event_ingress_repository.js";
import type { FolderContentQuerySql } from "../board/folder_content_sql.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { settingsGrants } from "../admin/settings_grants.js";
import { multiUserState } from "../settings/multi_user.js";

export type UsageViewer = { id: string; all: boolean };

export async function usageViewer(sql: LivePostgresSql, email: string): Promise<UsageViewer | undefined> {
  if (!(await multiUserState(sql)).enabled) return;
  const [user] = await sql<{ id: string; is_admin: boolean }[]>`
    SELECT id, is_admin FROM users WHERE email=${email} AND NOT disabled`;
  if (!user) throw new Error("Unknown usage viewer");
  return {
    id: user.id,
    all: user.is_admin || (await settingsGrants(sql, email)).some((grant) => grant.settingsId === "usage_view_all"),
  };
}

export function scopedUsage(query: UsageFilters, viewer?: UsageViewer) {
  return !!((viewer && !viewer.all) || query.payer || query.group || query.account);
}

// Both statistics and MCP alias the event's attribution as f. Never accept
// another person's private identifier as a filter, even as a guessed value.
export function usagePredicate(sql: EventIngressSqlFragment, query: UsageFilters, viewer?: UsageViewer) {
  return sql`
    (${viewer?.all ?? true} OR f.payer_id = ${viewer?.id ?? null})
    AND ${query.payer ? sql`COALESCE(f.payer_id, f.payer_kind, 'before multi-user') = ${query.payer}` : sql`true`}
    AND ${
      query.account
        ? sql`CASE WHEN f.account_kind='personal' AND f.payer_id IS DISTINCT FROM ${viewer?.id ?? null}::text
      THEN 'personal account' ELSE f.account_id END = ${query.account}`
        : sql`true`
    }
    AND ${
      query.group
        ? sql`EXISTS (SELECT 1 FROM group_members gm WHERE gm.user_id::text=f.payer_id
      AND gm.group_id::text=${query.group})`
        : sql`true`
    }`;
}

export async function usageOptions(sql: FolderContentQuerySql, viewer: UsageViewer, from: string, before: string, summaryViewerId?: string) {
  const rows = await sql<
    {
      payer: string;
      name: string | null;
      account: string | null;
      account_label: string | null;
      gid: string | null;
      group_name: string | null;
    }[]
  >`
    WITH payers AS (
      SELECT DISTINCT f.account_kind, COALESCE(f.payer_id,f.payer_kind,'before multi-user') AS payer,
        CASE WHEN f.account_kind='personal' AND f.payer_id IS DISTINCT FROM ${viewer.id}::text
          THEN 'personal account' ELSE f.account_id END AS account
      FROM session_statistics_facts f
      WHERE f.fact_kind='usage' AND f.recorded_at >= ${from} AND f.recorded_at < ${before}
        ${summaryViewerId === undefined ? sql`` : sql`AND NOT EXISTS (
          SELECT 1 FROM sessions s WHERE s.session_id = f.session_id AND s.summary_run
            AND s.agent_owner_user_id::text IS DISTINCT FROM ${summaryViewerId}
        )`}
        ${viewer.all ? sql`` : sql`AND f.payer_kind='user' AND f.payer_id=${viewer.id}`}
    )
    SELECT p.*, a.email AS account_label, COALESCE(NULLIF(u.display_name,''),u.email) AS name, g.id AS gid, g.name AS group_name
    FROM payers p LEFT JOIN users u ON u.id::text=p.payer
    LEFT JOIN claude_central_accounts a ON p.account_kind='team' AND a.id::text=p.account
    LEFT JOIN group_members gm ON gm.user_id=u.id LEFT JOIN groups g ON g.id=gm.group_id
    ORDER BY payer, account, gid`;
  const lists = {
    payer: new Map<string, string>(),
    group: new Map<string, string>(),
    account: new Map<string, string>(),
  };
  for (const row of rows) {
    lists.payer.set(row.payer, row.name ?? row.payer);
    if (row.gid && row.group_name) lists.group.set(row.gid, row.group_name);
    if (row.account) lists.account.set(row.account, row.account_label ?? row.account);
  }
  const entries = (map: Map<string, string>) => Array.from(map, ([value, label]) => ({ value, label }));
  return {
    payer: entries(lists.payer),
    group: entries(lists.group),
    account: entries(lists.account),
  } satisfies UsageStatsOptions["attribution"];
}
