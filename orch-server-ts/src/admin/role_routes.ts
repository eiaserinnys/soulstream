import { usableCodexIdentity } from "../session/backend_permission.js";
import { AgentOwnerCapConflict, checkAgentRoleCap, readAgentRoleGrants } from "./agent_role_policy.js";
import { readContradictions, type NamedConflict } from "./contradictions.js";
import { recordChange } from "../audit/audit_writer.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { levels } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { settingsPages } from "./settings_grants.js";
import { requireAdmin, requireSettingsPage } from "./admin_access.js";
import type { AdminUsersRouteProvider } from "./admin_users_routes.js";

export class ContradictionsFound extends Error {
  constructor(readonly contradictions: NamedConflict[]) {
    super("Permission contradictions require confirmation");
  }
}

class CategoryNotEmpty extends Error {}

const uuid = z.string().uuid();
export const userRoleEdit = z.object({
  roleIds: z.array(uuid).optional(),
  confirmContradictions: z.boolean().optional(),
});
const named = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(1).max(120),
});
const agentProfileRoot = z.object({ kind: z.literal("agent_profile_root") });
const agentResource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent_category"), categoryId: uuid }),
  z.object({ kind: z.literal("agent_profile"), agentProfileId: z.string().min(1) }),
]);
const agentEntry = z.union([
  z.union([agentProfileRoot, agentResource]).and(z.object({
    effect: z.literal("allow").default("allow"), level: z.enum(levels),
  })),
  agentResource.and(z.object({ effect: z.literal("deny"), level: z.never().optional() })),
]);
class CodexUnavailable extends Error {
  constructor(readonly accountKey: string) {
    super("Sign in to Codex on " + accountKey.slice(5) + " first.");
  }
}
const backendId = z.enum(["claude","codex","antigravity"]);
const action = { level: z.enum(["use","manage"]), effect: z.enum(["allow","deny"]) };
const backendEntry = z.union([
  z.object({ kind: z.literal("backend_root"), level: action.level, effect: z.literal("allow") }).strict(),
  z.object({ kind: z.literal("backend"), backendId, ...action }).strict(),
  z.object({ kind: z.literal("backend_account"), backendId, ...action,
    identityState: z.enum(["current", "different", "unknown"]).optional(), updateIdentity: z.boolean().optional(),
    accountKey: z.string().trim().min(1), accountLabel: z.string().optional(),
  }).strict().refine(e => e.backendId === "claude" || /^node:[^:\s]+$/.test(e.accountKey))
    .transform(e => ({...e, accountKey: e.backendId === "claude" ? e.accountKey.toLowerCase() : e.accountKey})),
]);
const role = named.extend({
  agentPrincipalIds: z.array(uuid).optional(),
  replaceTeamEntries: z.boolean().optional(),
  teamEntries: z.array(z.object({
    agentTeamId: uuid, effect: z.literal("allow"), level: z.enum(["view","use","edit","manage"]),
  })).optional(),
  replaceSettingsEntries: z.boolean().optional(),
  replaceBackendEntries: z.boolean().optional(),
  replaceAgentEntries: z.boolean().optional(),
  entries: z.array(
    z.union([
      z.object({
        kind: z.literal("settings_tab"), settingsId: z.enum(settingsPages),
        level: z.literal("view"), effect: z.literal("allow"),
      }).strict(),
      backendEntry,
      agentEntry,
      z.object({
        kind: z.never().optional(),
        folderId: z.string().min(1).nullable(),
        effect: z.literal("allow").default("allow"),
        level: z.enum(levels),
      }),
      z.object({
        kind: z.never().optional(),
        folderId: z.string().min(1),
        effect: z.literal("deny"),
        level: z.never().optional(),
      }),
    ]),
  ),
}).refine(b => !b.replaceTeamEntries || b.id, {
  path: ["id"], message: "Role id is required to replace team entries",
});
const group = named.extend({ memberIds: z.array(uuid), roleIds: z.array(uuid).optional() });
const assignment = z.union([
  z.object({
    principalKind: z.enum(["user", "group", "agent_profile"]),
    principalId: uuid,
    roleIds: z.array(uuid),
    removeBuiltInAdmin: z.never().optional(),
  }),
  z.object({
    principalKind: z.literal("agent_profile"),
    principalId: uuid,
    removeBuiltInAdmin: z.literal(true),
    roleIds: z.never().optional(),
  }),
]);
export const roleRequirements = {
  "GET /api/admin/contradictions": true,
  "GET /api/admin/contradictions/audit/:id": true,
  "GET /api/admin/roles": true,
  "GET /api/admin/agent-categories": true,
  "POST /api/admin/agent-categories": true,
  "POST /api/admin/agent-profile-category": true,
  "POST /api/admin/roles": true,
  "GET /api/admin/groups": true,
  "POST /api/admin/groups": true,
  "GET /api/admin/role-assignments": true,
  "PUT /api/admin/role-assignments": true,
};

type SavedGrant = { account_key: string; level: string; account_identity_hash: string | null };
type CatalogRule = { backendId?: string; accountKey?: string; level: string; identityState?: string };

export async function roleCatalog(sql: LivePostgresSql, lookup?: AdminUsersRouteProvider["codexIdentity"]) {
  const roles =
    await sql<{ id: string; name: string; systemKey: string | null; entries: unknown[]; settingsEntries: unknown[]; backendEntries: CatalogRule[] }[]>`SELECT r.id,r.name,r.system_key AS "systemKey",coalesce(
    (SELECT jsonb_agg((CASE resource_kind
      WHEN 'agent_profile_root' THEN jsonb_build_object('kind',resource_kind)
      WHEN 'agent_category' THEN jsonb_build_object('kind',resource_kind,'categoryId',category_id)
      WHEN 'agent_profile' THEN jsonb_build_object('kind',resource_kind,'agentProfileId',agent_profile_id)
      ELSE jsonb_build_object('folderId',resource_id) END) || jsonb_build_object('effect',effect)
      || jsonb_strip_nulls(jsonb_build_object('level',level)) ORDER BY CASE WHEN resource_kind IN ('folder_root','agent_profile_root') THEN 0 ELSE 1 END,
      resource_kind, resource_id, category_id, agent_profile_id)
      FROM role_entries e WHERE e.role_id=r.id AND resource_kind IN ('folder','folder_root','agent_profile_root','agent_category','agent_profile')),'[]') AS entries,
    coalesce((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'kind',resource_kind,'backendId',backend_id,'accountKey',account_key,'accountLabel',account_label,
      'effect',effect,'level',level)) ORDER BY id)
      FROM role_entries WHERE role_id=r.id AND resource_kind IN ('backend_root','backend','backend_account')),
      '[]') AS "backendEntries",
    coalesce((SELECT jsonb_agg(jsonb_build_object(
      'kind',resource_kind,'settingsId',settings_id,'effect',effect,'level',level) ORDER BY settings_id)
      FROM role_entries WHERE role_id=r.id AND resource_kind='settings_tab'),'[]') AS "settingsEntries",
    coalesce((SELECT jsonb_agg(jsonb_build_object('agentTeamId',agent_team_id,'effect',effect,'level',level)
      ORDER BY agent_team_id) FROM role_entries WHERE role_id=r.id AND resource_kind='agent_team'),'[]') AS "teamEntries"
    FROM roles r WHERE system_key IS DISTINCT FROM 'admin' ORDER BY r.name`;
  const grants = await sql<(SavedGrant & {role_id: string})[]>`SELECT role_id,account_key,level,account_identity_hash FROM role_entries
    WHERE resource_kind='backend_account' AND backend_id='codex' AND effect='allow'`;
  for (const grant of grants) {
    const entry = roles.find(r => r.id === grant.role_id)?.backendEntries.find(
      e =>
        e.backendId === "codex" && e.accountKey === grant.account_key && e.level === grant.level);
    if (!entry) continue;
    const live = await lookup?.(grant.account_key.slice(5));
    entry.identityState = !usableCodexIdentity(live) ? "unknown" :
      live === grant.account_identity_hash ? "current" : "different";
  }
  const groups =
    await sql`SELECT g.id,g.name,ARRAY(SELECT user_id FROM group_members WHERE group_id=g.id AND source='manual') AS "memberIds"
    FROM groups g ORDER BY g.name`;
  const assignments =
    await sql`SELECT principal_kind AS "principalKind", principal_id AS "principalId",role_id AS "roleId"
    FROM role_assignments JOIN roles ON roles.id=role_id WHERE system_key IS DISTINCT FROM 'admin'
      AND principal_kind IN ('user', 'group', 'agent_profile')`;
  const agents = await sql`SELECT p.agent_id AS "agentId", p.principal_id AS id, p.name, p.category_id AS "categoryId",
    EXISTS (SELECT 1 FROM role_assignments a JOIN roles r ON r.id=a.role_id
      WHERE a.principal_kind='agent_profile' AND a.principal_id=p.principal_id AND r.system_key='admin') AS "builtInAdmin"
    FROM agent_profiles p ORDER BY p.name`;
  const categories = await sql`SELECT id,name,parent_id AS "parentId" FROM categories WHERE kind='agent_profile' ORDER BY name`;
  return { roles, groups, assignments, agents, categories, settingsPages };
}

export async function replaceAssignments(tx: LivePostgresSql, principalKind: "group" | "user" | "agent_profile", principalId: string, roleIds: string[]) {
  await tx`DELETE FROM role_assignments a USING roles r WHERE r.id=a.role_id AND r.system_key IS DISTINCT FROM 'admin'
    AND a.principal_id=${principalId} AND a.principal_kind=${principalKind}`;
  for (const id of new Set(roleIds)) {
    const rows =
      await tx`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,${principalKind},${principalId} FROM roles WHERE id=${id} AND system_key IS DISTINCT FROM 'admin' RETURNING id`;
    if (!rows.length)
      throw new RangeError(
        "Unknown role. Use the admin switch for administrator access.",
      );
  }
}

export async function saveWithContradictionCheck<T>(
  tx: LivePostgresSql, actorId: string, confirmed: boolean | undefined, save: () => Promise<T>,
): Promise<T> {
  await tx`SELECT pg_advisory_xact_lock(hashtext('soulstream.role_edits'))`;
  const before = new Set((await readContradictions(tx)).map(conflict => conflict.key));
  const saved = await save();
  const introduced = (await readContradictions(tx)).filter(conflict =>
    conflict.kind !== "no-effect" && !before.has(conflict.key));
  if (introduced.length) {
    if (!confirmed) throw new ContradictionsFound(introduced);
    await recordChange(tx, {
      action: "permissions.contradictions.confirm", channel: "web", userId: actorId,
      reason: JSON.stringify(introduced),
    });
  }
  return saved;
}

export function registerRoleRoutes(
  app: FastifyInstance,
  provider: Pick<AdminUsersRouteProvider, "agentActor" | "currentEmail" | "isAdminEmail" | "codexIdentity" | "roleSql" | "broadcastAccessChange" | "agentOwnerAccessChange">,
) {
  for (const [path, key] of [
    ["roles", "roles"],
    ["groups", "groups"],
    ["role-assignments", "assignments"],
  ] as const) {
    app.get("/api/admin/" + path, async (request, reply) => {
      if (!(await requireAdmin(request, reply, provider))) return reply;
      if (!provider.roleSql) return reply.code(503).send();
      return { [key]: (await roleCatalog(await provider.roleSql(), provider.codexIdentity))[key] };
    });
  }
  app.get("/api/admin/agent-categories", async (request, reply) => {
    if (!(await requireAdmin(request, reply, provider))) return reply;
    const sql = await provider.roleSql?.();
    if (!sql) return reply.code(503).send();
    const { categories, agents } = await roleCatalog(sql, provider.codexIdentity);
    return { categories, agents };
  });
  app.get("/api/admin/contradictions", async (request, reply) => {
    if (!await requireSettingsPage(request, reply, provider, "contradictions")) return reply;
    const sql = await provider.roleSql?.();
    if (!sql) return reply.code(503).send();
    const contradictions = await readContradictions(sql);
    const audit = await sql<Array<{ id: string; reason: string }>>`
      SELECT id::text, reason FROM audit_entries
      WHERE action='permissions.contradictions.confirm' ORDER BY occurred_at DESC`;
    const links = new Map<string, string[]>();
    for (const row of audit) {
      for (const conflict of JSON.parse(row.reason) as NamedConflict[]) {
        const urls = links.get(conflict.key) ?? [];
        urls.push("/api/admin/contradictions/audit/" + row.id);
        links.set(conflict.key, urls);
      }
    }
    return { contradictions: contradictions.map(conflict => ({
      ...conflict, auditLinks: links.get(conflict.key) ?? [],
    })) };
  });

  app.get<{ Params: { id: string } }>("/api/admin/contradictions/audit/:id", async (request, reply) => {
    if (!await requireSettingsPage(request, reply, provider, "contradictions")) return reply;
    const sql = await provider.roleSql?.();
    if (!sql) return reply.code(503).send();
    const [entry] = await sql`
      SELECT id::text, occurred_at, user_id, action, reason FROM audit_entries
      WHERE id::text=${request.params.id} AND action='permissions.contradictions.confirm'`;
    if (!entry) return reply.code(404).send();
    return { ...entry, reason: JSON.parse(String(entry.reason)) };
  });

  function write<T>(
    path: string,
    schema: z.ZodType<T>,
    save: (tx: LivePostgresSql, body: T, userId: string) => Promise<unknown>,
  ) {
    app.route({
      method: path === "role-assignments" ? "PUT" : "POST",
      url: "/api/admin/" + path,
      handler: async (request, reply) => {
        const email = await requireAdmin(request, reply, provider);
        if (email === undefined) return reply;
        const parsed = schema.safeParse(request.body);
        if (path === "roles" && request.headers["x-soulstream-agent-session-id"] !== undefined &&
            (request.body as { replaceTeamEntries?: boolean } | null)?.replaceTeamEntries) return reply.code(403).send();
        const confirmation = z.object({ confirmContradictions: z.boolean().optional() }).safeParse(request.body);
        if (!confirmation.success) return reply.code(400).send({ detail: confirmation.error.message });
        if (!parsed.success)
          return reply.code(400).send({ detail: parsed.error.message });
        const sql = await provider.roleSql?.();
        if (!sql?.begin) return reply.code(503).send();
        try {
          const { result, change } = await sql.begin(async (tx) => {
            const [actor] = await tx`SELECT id FROM users WHERE email = ${email}`;
            if (!actor) throw new Error("Audit actor is unavailable");
            const before = await provider.agentOwnerAccessChange?.snapshot(tx);
            const result = await saveWithContradictionCheck(tx, String(actor.id), confirmation.data.confirmContradictions,
              () => save(tx, parsed.data, String(actor.id)));
            const change = before && await provider.agentOwnerAccessChange?.compare(tx, before);
            return { result, change };
          });
          if (change) await provider.agentOwnerAccessChange?.apply(sql, change);
          await provider.broadcastAccessChange();
          return result;
        } catch (error) {
          if (error instanceof CodexUnavailable)
            return reply.code(409).send({ code:"codex_identity_unavailable", detail:error.message, accountKey:error.accountKey });
          if (error instanceof ContradictionsFound)
            return reply.code(409).send({ detail: error.message, contradictions: error.contradictions });
          if (error instanceof AgentOwnerCapConflict || error instanceof CategoryNotEmpty)
            return reply.code(409).send({ detail: error.message });
          if (error instanceof RangeError)
            return reply.code(400).send({ detail: error.message });
          if (
            ["23503", "23505"].includes(
              String((error as { code?: string }).code),
            )
          )
            return reply
              .code(409)
              .send({ detail: "Duplicate entry or missing reference" });
          throw error;
        }
      },
    });
  }
  write("roles", role, async (tx, b, userId) => {
    const [row] = b.id && b.replaceTeamEntries
      ? await tx`SELECT id FROM roles WHERE id=${b.id} AND system_key IS DISTINCT FROM 'admin' FOR UPDATE`
      : b.id ? await tx`UPDATE roles SET name=${b.name} WHERE id=${b.id} AND system_key IS DISTINCT FROM 'admin' RETURNING id`
      : await tx`INSERT INTO roles(name) VALUES(${b.name}) RETURNING id`;
    if (!row) throw new RangeError("Role unavailable");
    const roleId = String(row.id);
    if (b.replaceTeamEntries) {
      await tx`DELETE FROM role_entries WHERE role_id=${roleId} AND resource_kind='agent_team'`;
      for (const entry of b.teamEntries ?? []) {
        await tx`INSERT INTO role_entries(role_id,resource_kind,agent_team_id,effect,level)
          VALUES(${roleId},'agent_team',${entry.agentTeamId},'allow',${entry.level})`;
      }
      await recordChange(tx, { action: b.id ? "role.edit" : "role.create", channel: "web", userId, itemKind: "role", itemId: roleId });
      return (await roleCatalog(tx, provider.codexIdentity)).roles.find(saved => saved.id === roleId)!;
    }
    const targets = new Set<string>();
    const identities = new Map<typeof b.entries[number], string | null>();
    const saved = await tx<SavedGrant[]>`SELECT account_key,level,account_identity_hash FROM role_entries WHERE role_id=${roleId}
      AND resource_kind='backend_account' AND backend_id='codex' AND effect='allow'`;
    for (const e of b.entries) {
      if (!e.kind?.startsWith("backend")) continue;
      const key = JSON.stringify([e.kind, "backendId" in e && e.backendId, "accountKey" in e && e.accountKey.toLowerCase(), e.level]);
      if (targets.has(key)) throw new RangeError("Duplicate backend target and action");
      targets.add(key);
      if (e.kind === "backend_account" && e.backendId === "codex" && e.effect === "allow") {
        const previous = saved.find(r => r.account_key === e.accountKey && r.level === e.level);
        if (previous && !e.updateIdentity) identities.set(e, previous.account_identity_hash);
        else {
          const live = await provider.codexIdentity?.(e.accountKey.slice(5));
          if (!usableCodexIdentity(live)) throw new CodexUnavailable(e.accountKey);
          identities.set(e, live);
        }
      }
    }
    const replaceBackend = b.replaceBackendEntries || targets.size > 0;
    const replaceSettings = b.replaceSettingsEntries === true;
    const hasSettings = b.entries.some(e => e.kind === "settings_tab");
    // The full editor explicitly replaces agent rules even when its last folder grant was removed.
    const replaceFolders = b.replaceAgentEntries === true || (!replaceBackend && !replaceSettings && !hasSettings) || b.entries.some(e => "folderId" in e);
    if (!b.id && !replaceBackend && !hasSettings && !replaceSettings) await tx`INSERT INTO role_entries(role_id,resource_kind,backend_id,level)
      VALUES(${roleId},'backend','claude','use')`;
    const existing = new Set((await tx<{ principal_id: string }[]>`
      SELECT principal_id FROM role_assignments WHERE role_id=${roleId} AND principal_kind='agent_profile'`
    ).map(agent => agent.principal_id));
    const selected = b.agentPrincipalIds ? new Set(b.agentPrincipalIds) : existing;
    const previousGrants = [...selected].some(id => existing.has(id))
      ? await readAgentRoleGrants(tx, [roleId]) : undefined;
    const replaceAgentEntries = b.replaceAgentEntries || b.entries.some(e => e.kind === "agent_profile_root" || e.kind === "agent_profile" || e.kind === "agent_category");
    await tx`DELETE FROM role_entries WHERE role_id=${row.id}
      AND ((${replaceSettings} AND resource_kind='settings_tab') OR
        (${replaceFolders} AND resource_kind IN ('folder','folder_root')) OR
        (${replaceBackend} AND resource_kind IN ('backend_root','backend','backend_account')) OR (
        ${replaceAgentEntries === true} AND resource_kind IN ('agent_profile_root','agent_category','agent_profile')))`;
    for (const e of b.entries) {
      if (e.kind === "settings_tab" && b.id && !replaceSettings) continue;
      const kind = "kind" in e ? e.kind : e.folderId === null ? "folder_root" : "folder";
      await tx`INSERT INTO role_entries(role_id,resource_kind,resource_id,category_id,agent_profile_id,settings_id,effect,level,backend_id,account_key,account_label,account_identity_hash)
        VALUES(${row.id},${kind},${"folderId" in e ? e.folderId : null},
          ${"categoryId" in e ? e.categoryId : null},${"agentProfileId" in e ? e.agentProfileId : null},
          ${"settingsId" in e ? e.settingsId : null},${e.effect},${e.level ?? null},${"backendId" in e ? e.backendId : null},
          ${"accountKey" in e ? e.accountKey : null},${"accountLabel" in e ? e.accountLabel ?? null : null},${identities.get(e) ?? null})`;
    }
    if (b.agentPrincipalIds) {
      for (const id of new Set([...selected, ...existing])) {
        if (existing.has(id) === selected.has(id)) continue;
        if (selected.has(id)) {
          await tx`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
            VALUES(${row.id},'agent_profile',${id})`;
        } else {
          await tx`DELETE FROM role_assignments WHERE role_id=${row.id}
            AND principal_kind='agent_profile' AND principal_id=${id}`;
        }
        await recordChange(tx, { action: "role.assign", channel: "web", userId, itemKind: "agent_profile", itemId: id });
      }
    }
    for (const id of selected) {
      await checkAgentRoleCap(tx, id, [roleId], existing.has(id) ? previousGrants : undefined);
    }
    await recordChange(tx, { action: b.id ? "role.edit" : "role.create", channel: "web", userId, itemKind: "role", itemId: String(row.id) });
    const catalog = await roleCatalog(tx, provider.codexIdentity);
    return catalog.roles.find(saved => saved.id === row.id)!;
  });
  write("agent-categories", z.discriminatedUnion("action", [
    named.extend({ action: z.literal("save"), parentId: uuid.nullable() }),
    z.object({ action: z.literal("delete"), id: uuid }),
  ]), async (tx, body, userId) => {
    let id = body.id;
    if (body.action === "delete") {
      const [used] = await tx`SELECT EXISTS (SELECT 1 FROM categories WHERE parent_id=${id})
        OR EXISTS (SELECT 1 FROM agent_profiles WHERE category_id=${id}) AS occupied`;
      if (used?.occupied) throw new CategoryNotEmpty("Category still contains profiles or categories");
      const [row] = await tx`DELETE FROM categories WHERE id=${id} AND kind='agent_profile' RETURNING id`;
      if (!row) throw new RangeError("Unknown category");
    } else {
      if (id && body.parentId) {
        const [cycle] = await tx`WITH RECURSIVE ancestors AS (
          SELECT id,parent_id FROM categories WHERE id=${body.parentId}
          UNION SELECT c.id,c.parent_id FROM categories c JOIN ancestors a ON c.id=a.parent_id
        ) SELECT id FROM ancestors WHERE id=${id}`;
        if (cycle) throw new RangeError("A category cannot contain itself");
      }
      const [row] = id
        ? await tx`UPDATE categories SET name=${body.name},parent_id=${body.parentId}
          WHERE id=${id} AND kind='agent_profile' RETURNING id`
        : await tx`INSERT INTO categories(kind,name,parent_id)
          VALUES('agent_profile',${body.name},${body.parentId}) RETURNING id`;
      if (!row) throw new RangeError("Unknown category");
      id = String(row.id);
    }
    const action = body.action === "delete" ? "delete" : body.id ? "edit" : "create";
    await recordChange(tx, { action: "agent_category." + action, channel: "web", userId, itemKind: "agent_category", itemId: id });
    return { id };
  });
  write("agent-profile-category", z.object({
    agentId: z.string().min(1), categoryId: uuid.nullable(),
  }), async (tx, body, userId) => {
    const [row] = await tx`UPDATE agent_profiles SET category_id=${body.categoryId}
      WHERE agent_id=${body.agentId} RETURNING agent_id`;
    if (!row) throw new RangeError("Unknown agent profile");
    await recordChange(tx, { action: "agent_profile.category.change", channel: "web", userId,
      itemKind: "agent_profile", itemId: body.agentId });
    return { success: true };
  });
  write("groups", group, async (tx, b, userId) => {
    const [row] = b.id
      ? await tx`UPDATE groups SET name=${b.name} WHERE id=${b.id} RETURNING id`
      : await tx`INSERT INTO groups(name) VALUES(${b.name}) RETURNING id`;
    if (!row) throw new RangeError("Group unavailable");
    await tx`DELETE FROM group_members WHERE group_id=${row.id} AND source='manual'`;
    for (const id of new Set(b.memberIds))
      await tx`INSERT INTO group_members(group_id,user_id) VALUES(${row.id},${id}) ON CONFLICT DO NOTHING`;
    if (b.roleIds) {
      await replaceAssignments(tx, "group", String(row.id), b.roleIds);
      await recordChange(tx, { action: "role.assign", channel: "web", userId, itemKind: "group", itemId: String(row.id) });
    }
    await recordChange(tx, { action: "group.membership.change", channel: "web", userId, itemKind: "group", itemId: String(row.id) });
    return row;
  });
  write("role-assignments", assignment, async (tx, b, userId) => {
    const [principal] =
      b.principalKind === "user"
        ? await tx`SELECT id FROM users WHERE id=${b.principalId} FOR UPDATE`
        : b.principalKind === "agent_profile"
        ? await tx`SELECT principal_id FROM agent_profiles WHERE principal_id=${b.principalId} FOR UPDATE`
        : await tx`SELECT id FROM groups WHERE id=${b.principalId} FOR UPDATE`;
    if (!principal) throw new RangeError("Unknown role member");
    if (b.removeBuiltInAdmin) {
      const removed = await tx`DELETE FROM role_assignments a USING roles r
        WHERE a.role_id=r.id AND r.system_key='admin' AND a.principal_kind='agent_profile'
          AND a.principal_id=${b.principalId} RETURNING a.role_id`;
      if (removed.length) {
        await recordChange(tx, { action: "role.assign", channel: "web", userId,
          itemKind: b.principalKind, itemId: b.principalId, reason: "Removed built-in Admin role" });
      }
      return { success: true };
    }
    if (b.principalKind === "agent_profile") {
      const assigned = await tx<{ role_id: string }[]>`
        SELECT role_id FROM role_assignments
        WHERE principal_kind='agent_profile' AND principal_id=${b.principalId}`;
      const previous = await readAgentRoleGrants(tx, assigned.map(row => row.role_id));
      await checkAgentRoleCap(tx, b.principalId, b.roleIds, previous);
    }
    await replaceAssignments(tx, b.principalKind, b.principalId, b.roleIds);
    await recordChange(tx, { action: "role.assign", channel: "web", userId, itemKind: b.principalKind, itemId: b.principalId });
    return { success: true };
  });
}
