import {
  normalizeAccountScope,
  type AccountScope,
} from "@soulstream/wire-schema/account-scope";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export type Backend = "claude" | "codex" | "antigravity";
export type BackendTarget = {
  backendId: Backend;
  action: "use" | "manage";
  accountKey?: string;
  customEndpoint?: "1";
};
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
type StaleGrant = { node: string; level: Rule["level"]; state: "different" | "unknown" };
type Stored = Rule & { account_identity_hash: string | null };

export function accountKey(backend: Backend, accountUuidOrNode: string) {
  return backend === "claude"
    ? accountUuidOrNode.toLowerCase()
    : "node:" + accountUuidOrNode;
}

export function turnIdentity(lookup: LiveIdentity, nodeId: string, identity: string): LiveIdentity {
  return async node => node === nodeId ? identity : lookup(node);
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
    const stale: StaleGrant[] = [];
    const { matching, explain } = evaluator(await currentRules(rows, liveIdentity, stale), admin);
    async function describe(backend: Backend, level: Rule["level"], key?: string) {
      const result = explain(backend, level, key);
      const assignments = await sql<Pick<Rule, "role_id" | "role_name" | "group_name">[]>`
        ${sources}
        SELECT s.role_id,r.name AS role_name,s.group_name
        FROM sources s JOIN roles r ON r.id=s.role_id
        ORDER BY r.name,s.group_name NULLS FIRST`;
      const roles = assignments.map(source => {
        const sameSource = (r: Rule) =>
          r.role_id === source.role_id && r.group_name === source.group_name;
        const nearest = result.nearest.find(r => r.role_id === source.role_id);
        const rule = nearest ? { ...nearest, ...source } : null;
        const decided = result.deciding !== null && sameSource(result.deciding)
          && result.deciding.effect === rule?.effect;
        return {
          ...source, rule, decided,
          overridden: rule?.effect === "allow" && result.deciding?.effect === "deny",
        };
      });
      const ignored = !result.deciding && !result.allowed && backend === "codex" && stale.find(s =>
        s.level === level && (!key || key.toLowerCase() === "node:" + s.node.toLowerCase()));
      return { ...result, roles, ...(ignored ? { staleCodex: ignored } : {}) };
    }
    function scopeFor(backend: Backend, action: Rule["level"]): AccountScope {
      const entries = matching(backend, action);
      const parent = explain(backend, action);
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
    async function describeTarget({backendId, action, accountKey, customEndpoint}: BackendTarget) {
      const scope = scopeFor(backendId, action);
      const whole = !accountKey && !customEndpoint;
      const only = scope.kind === "accounts" && scope.accountIds.length > 0;
      const result = await describe(backendId, action, accountKey);
      if (!whole) return { ...result, scope, singleAccountOnly: Boolean(customEndpoint && only) };

      // A backend may have several independently deciding account rules.
      const keys = new Set(matching(backendId, action).flatMap(r => r.account_key ? [r.account_key] : []));
      const accountRules = [...keys].flatMap(key => {
        const rule = explain(backendId, action, key).deciding;
        return rule?.account_key ? [rule] : [];
      });
      const deciding = result.deciding ?? accountRules.find(rule => rule.effect === "allow") ?? accountRules[0] ?? null;
      const roles = result.roles.map(role => {
        const decisions = accountRules.filter(rule =>
          rule.role_id === role.role_id && rule.group_name === role.group_name);
        const rule = role.rule ?? decisions[0] ?? matching(backendId, action).find(entry =>
          entry.role_id === role.role_id && entry.group_name === role.group_name) ?? null;
        return { ...role, rule, decided: role.decided || (rule !== null && decisions.includes(rule)),
          overridden: role.overridden || (rule?.effect === "allow" && !!rule.account_key &&
            explain(backendId, action, rule.account_key).deciding?.effect === "deny") };
      });
      return { ...result, ...(only && result.staleCodex ? { staleCodex: undefined } : {}), roles, allowed: result.allowed || only, deciding, scope, accountRules };
    }
    return {
      describe,
      describeTarget,
      useScope: (backend: Backend) => scopeFor(backend, "use"),
      explain,
      canSetUp: (backend: Backend, key?: string) =>
        explain(backend, "manage", key).allowed,
      canManageAny: (backend: Backend) => explain(backend, "manage").allowed ||
        matching(backend, "manage").some(r => r.account_key !== null && explain(backend, "manage", r.account_key).allowed),
      canUseCustomEndpoint: () => explain("claude", "use").allowed,
    };
  };
}

export function usableCodexIdentity(value: unknown): value is string {
  return typeof value === "string" && /^(api-key|oauth:[0-9a-f]{64})$/.test(value);
}

export function reportedCodexIdentity(value: unknown): string {
  return usableCodexIdentity(value) || value === "signed_out" ? value : "unknown";
}

type LiveIdentity = (node: string) => Promise<string | null>;

async function currentRules(rows: Stored[], liveIdentity: LiveIdentity,
  stale?: StaleGrant[]) {
  const rules: Rule[] = [];
  const identities = new Map<string, string | null>();
  for (const { account_identity_hash: hash, ...rule } of rows) {
    if (
      rule.backend_id === "codex" &&
      rule.account_key !== null &&
      rule.effect === "allow"
    ) {
      if (!rule.account_key.startsWith("node:")) continue;
      const node = rule.account_key.slice(5);
      if (!identities.has(node))
        identities.set(node, await liveIdentity(node));
      const live = identities.get(node);
      if (!usableCodexIdentity(live) || live !== hash) {
        stale?.push({ node, level: rule.level, state: usableCodexIdentity(live) ? "different" : "unknown" });
        continue;
      }
    }
    if (rule.account_key !== null) rule.account_key = rule.account_key.toLowerCase();
    rules.push(rule);
  }
  return rules;
}

function evaluator(rules: Rule[], admin: boolean) {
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
  return { matching, explain };
}

export async function readBackendRoles(sql: LivePostgresSql, liveIdentity: LiveIdentity) {
  const rows = await sql<Stored[]>`
    SELECT e.role_id,r.name AS role_name,NULL AS group_name,e.resource_kind,e.backend_id,e.account_key,
      e.account_label,e.level,e.effect,e.account_identity_hash
    FROM roles r JOIN role_entries e ON e.role_id=r.id
    WHERE r.system_key IS DISTINCT FROM 'admin' AND (e.level='use' OR (e.backend_id='codex' AND e.resource_kind='backend_account' AND e.effect='allow'))
      AND e.resource_kind IN ('backend_root','backend','backend_account')
      AND NOT (e.resource_kind='backend_root' AND e.effect='deny')
    ORDER BY r.name,e.account_key IS NULL,e.backend_id IS NULL`;
  const byRole = new Map<string, Rule[]>();
  for (const rule of await currentRules(rows.filter(r => r.level === "use"), liveIdentity)) {
    const group = byRole.get(rule.role_id) ?? [];
    group.push(rule);
    byRole.set(rule.role_id, group);
  }
  const roles = [...byRole.values()].map(group => evaluator(group, false));
  return (backend: Backend, key?: string) => {
    const allowed: string[] = [], denied: string[] = [], allowedByBackend: string[] = [];
    for (const { explain } of roles) {
      const { deciding } = explain(backend, "use", key);
      if (!deciding) continue;
      if (deciding.effect === "deny") denied.push(deciding.role_name);
      else {
        allowed.push(deciding.role_name);
        if (explain(backend, "use").allowed) allowedByBackend.push(deciding.role_name);
      }
    }
    const savedCodexRoles = [...new Set(rows.filter(r => r.backend_id === "codex" && r.effect === "allow" &&
      r.account_key && r.account_key.toLowerCase() === key?.toLowerCase()).map(r => r.role_name))];
    return { allowed, denied, allowedByBackend, ...(backend === "codex" ? { savedCodexRoles } : {}) };
  };
}
