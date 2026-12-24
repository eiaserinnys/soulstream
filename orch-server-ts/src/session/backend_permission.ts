import {
  normalizeAccountScope,
  type AccountScope,
} from "@soulstream/wire-schema/account-scope";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export type Backend = "claude" | "codex" | "antigravity";
type Principal = { kind: "user" | "agent_profile"; id: string };
type Rule = {
  role_id: string;
  role_name: string;
  group_name: string | null;
  resource_kind: "backend_root" | "backend" | "backend_account";
  backend_id: Backend | null;
  account_key: string | null;
  account_label: string | null;
  level: "use" | "manage";
  effect: "allow" | "deny";
};
type Stored = Rule & { account_identity_hash: string | null };

export function accountKey(backend: Backend, accountUuidOrNode: string) {
  return backend === "claude"
    ? accountUuidOrNode.toLowerCase()
    : "node:" + accountUuidOrNode;
}

export function createBackendPermissionResolver(
  resolveSql: () => Promise<LivePostgresSql>,
  liveIdentity: (node: string) => Promise<string | null>,
) {
  return async (principal: Principal) => {
    const sql = await resolveSql();
    const { kind, id } = principal;
    const [status] = await sql<{ admin: boolean }[]>`
      SELECT is_admin AS admin FROM users WHERE ${kind}='user' AND id::text=${id} AND NOT disabled
      UNION ALL
      SELECT EXISTS (SELECT 1 FROM role_assignments a JOIN roles r ON r.id=a.role_id
        WHERE a.principal_kind='agent_profile' AND a.principal_id=p.principal_id AND r.system_key='admin')
      FROM agent_profiles p WHERE ${kind}='agent_profile' AND principal_id::text=${id}`;
    const admin = status?.admin === true;
    const sources = sql`WITH sources AS (
        SELECT role_id, NULL::text AS group_name FROM role_assignments
        WHERE principal_kind=${kind} AND principal_id=${id}
        UNION ALL
        SELECT a.role_id,g.name FROM role_assignments a JOIN group_members m ON m.group_id=a.principal_id
        JOIN groups g ON g.id=m.group_id
        WHERE ${kind}='user' AND a.principal_kind='group' AND m.user_id=${id}
      )`;
    const rows =
      !status || admin
        ? []
        : await sql<Stored[]>`
      ${sources}
      SELECT e.role_id,r.name AS role_name,s.group_name,e.resource_kind,e.backend_id,e.account_key,
        e.account_label,e.level,e.effect,e.account_identity_hash
      FROM sources s JOIN roles r ON r.id=s.role_id JOIN role_entries e ON e.role_id=r.id
      WHERE e.resource_kind IN ('backend_root','backend','backend_account')
        AND NOT (e.resource_kind='backend_root' AND e.effect='deny')
      ORDER BY e.account_key IS NULL,e.backend_id IS NULL,r.name,s.group_name NULLS FIRST`;
    const rules: Rule[] = [];
    const identities = new Map<string, string | null>();
    for (const { account_identity_hash: hash, ...rule } of rows) {
      if (
        rule.backend_id === "codex" &&
        rule.account_key !== null &&
        rule.effect === "allow"
      ) {
        if (!hash?.trim() || !rule.account_key.startsWith("node:")) continue;
        const node = rule.account_key.slice(5);
        if (!identities.has(node))
          identities.set(node, await liveIdentity(node));
        if (identities.get(node) !== hash) continue;
      }
      if (rule.account_key !== null) rule.account_key = rule.account_key.toLowerCase();
      rules.push(rule);
    }
    function matching(backend: Backend, level: Rule["level"]) {
      if (!["claude", "codex", "antigravity"].includes(backend))
        throw new RangeError("Unknown backend");
      return rules.filter(
        (r) =>
          r.level === level &&
          (r.backend_id === null || r.backend_id === backend),
      );
    }
    function explain(backend: Backend, level: Rule["level"], key?: string) {
      const target = key?.toLowerCase();
      const applicable = matching(backend, level).filter(
        (r) => r.account_key === null || r.account_key === target,
      );
      const nearest = new Map<string, Rule>();
      for (const r of applicable)
        if (!nearest.has(r.role_id)) nearest.set(r.role_id, r);
      const deciding =
        applicable.find((r) => r.effect === "deny") ?? applicable[0] ?? null;
      return {
        allowed: admin || deciding?.effect === "allow",
        admin,
        deciding,
        nearest: [...nearest.values()],
      };
    }
    async function describe(backend: Backend, level: Rule["level"], key?: string) {
      const result = explain(backend, level, key);
      const assignments = await sql<Pick<Rule, "role_id" | "role_name" | "group_name">[]>`${sources} SELECT s.role_id,r.name AS role_name,s.group_name FROM sources s JOIN roles r ON r.id=s.role_id ORDER BY r.name,s.group_name NULLS FIRST`;
      const roles = assignments.map(source => {
        const sameSource = (r: Rule) =>
          r.role_id === source.role_id && r.group_name === source.group_name;
        const rule = matching(backend, level).find(r => sameSource(r) &&
          (r.account_key === null || r.account_key === key?.toLowerCase())) ?? null;
        const decided = result.deciding !== null && sameSource(result.deciding);
        return {
          ...source, rule, decided,
          overridden: rule?.effect === "allow" && result.deciding?.effect === "deny",
        };
      });
      return { ...result, roles };
    }
    function useScope(backend: Backend): AccountScope {
      const entries = matching(backend, "use");
      const parent = explain(backend, "use");
      if (parent.deciding?.effect === "deny")
        return { kind: "accounts", accountIds: [] };
      const denied = new Set<string>(),
        allowed = new Set<string>();
      for (const r of entries)
        if (r.account_key !== null)
          (r.effect === "deny" ? denied : allowed).add(r.account_key);
      return normalizeAccountScope(
        parent.allowed
          ? { kind: "all_except", deniedAccountIds: [...denied] }
          : {
              kind: "accounts",
              accountIds: [...allowed].filter((key) => !denied.has(key)),
            },
      );
    }
    return {
      describe,
      useScope,
      explain,
      canSetUp: (backend: Backend, key?: string) =>
        explain(backend, "manage", key).allowed,
      canManageAny: (backend: Backend) => explain(backend, "manage").allowed ||
        matching(backend, "manage").some(r => r.account_key !== null && explain(backend, "manage", r.account_key).allowed),
      canUseCustomEndpoint: () => explain("claude", "use").allowed,
    };
  };
}
