import { readContradictions, type NamedConflict } from "./contradictions.js";
import { recordChange } from "../audit/audit_writer.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { levels } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { requireAdmin } from "./admin_access.js";
import type { AdminUsersRouteProvider } from "./admin_users_routes.js";

export class ContradictionsFound extends Error {
  constructor(readonly contradictions: NamedConflict[]) {
    super("Permission contradictions require confirmation");
  }
}

const uuid = z.string().uuid();
export const userRoleEdit = z.object({
  roleIds: z.array(uuid).optional(),
  confirmContradictions: z.boolean().optional(),
});
const named = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(1).max(120),
});
const role = named.extend({
  entries: z.array(
    z.union([
      z.object({
        folderId: z.string().min(1).nullable(),
        effect: z.literal("allow").default("allow"),
        level: z.enum(levels),
      }),
      z.object({
        folderId: z.string().min(1),
        effect: z.literal("deny"),
        level: z.never().optional(),
      }),
    ]),
  ),
});
const group = named.extend({ memberIds: z.array(uuid), roleIds: z.array(uuid).optional() });
const assignment = z.object({
  principalKind: z.enum(["user", "group"]),
  principalId: uuid,
  roleIds: z.array(uuid),
});
export const roleRequirements = {
  "GET /api/admin/contradictions": true,
  "GET /api/admin/contradictions/audit/:id": true,
  "GET /api/admin/roles": true,
  "POST /api/admin/roles": true,
  "GET /api/admin/groups": true,
  "POST /api/admin/groups": true,
  "GET /api/admin/role-assignments": true,
  "PUT /api/admin/role-assignments": true,
};

export async function roleCatalog(sql: LivePostgresSql) {
  const roles =
    await sql`SELECT r.id,r.name,r.system_key AS "systemKey",coalesce(
    (SELECT jsonb_agg(jsonb_build_object('folderId',resource_id,'effect',effect)
      || jsonb_strip_nulls(jsonb_build_object('level',level)) ORDER BY resource_id NULLS FIRST)
      FROM role_entries e WHERE e.role_id=r.id AND e.resource_kind IN ('folder', 'folder_root')),'[]') AS entries
    FROM roles r WHERE system_key IS DISTINCT FROM 'admin' ORDER BY r.name`;
  const groups =
    await sql`SELECT g.id,g.name,ARRAY(SELECT user_id FROM group_members WHERE group_id=g.id AND source='manual') AS "memberIds"
    FROM groups g ORDER BY g.name`;
  const assignments =
    await sql`SELECT principal_kind AS "principalKind", principal_id AS "principalId",role_id AS "roleId"
    FROM role_assignments JOIN roles ON roles.id=role_id WHERE system_key IS DISTINCT FROM 'admin'
      AND principal_kind IN ('user', 'group')`;
  return { roles, groups, assignments };
}

export async function replaceAssignments(tx: LivePostgresSql, principalKind: "group" | "user", principalId: string, roleIds: string[]) {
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
  provider: AdminUsersRouteProvider,
) {
  for (const [path, key] of [
    ["roles", "roles"],
    ["groups", "groups"],
    ["role-assignments", "assignments"],
  ] as const) {
    app.get("/api/admin/" + path, async (request, reply) => {
      if (!(await requireAdmin(request, reply, provider))) return reply;
      if (!provider.roleSql) return reply.code(503).send();
      return { [key]: (await roleCatalog(await provider.roleSql()))[key] };
    });
  }
  app.get("/api/admin/contradictions", async (request, reply) => {
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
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
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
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
          if (error instanceof ContradictionsFound)
            return reply.code(409).send({ detail: error.message, contradictions: error.contradictions });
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
    const [row] = b.id
      ? await tx`UPDATE roles SET name=${b.name} WHERE id=${b.id} AND system_key IS DISTINCT FROM 'admin' RETURNING id`
      : await tx`INSERT INTO roles(name) VALUES(${b.name}) RETURNING id`;
    if (!row) throw new RangeError("Role unavailable");
    await tx`DELETE FROM role_entries WHERE role_id=${row.id} AND resource_kind IN ('folder', 'folder_root')`;
    for (const e of b.entries)
      await tx`INSERT INTO role_entries(role_id,resource_kind,resource_id,effect,level)
      VALUES(${row.id},${e.folderId === null ? "folder_root" : "folder"},${e.folderId},${e.effect},${e.level ?? null})`;
    await recordChange(tx, { action: b.id ? "role.edit" : "role.create", channel: "web", userId, itemKind: "role", itemId: String(row.id) });
    return row;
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
        : await tx`SELECT id FROM groups WHERE id=${b.principalId} FOR UPDATE`;
    if (!principal) throw new RangeError("Unknown user or group");
    await replaceAssignments(tx, b.principalKind, b.principalId, b.roleIds);
    await recordChange(tx, { action: "role.assign", channel: "web", userId, itemKind: b.principalKind, itemId: b.principalId });
    return { success: true };
  });
}
