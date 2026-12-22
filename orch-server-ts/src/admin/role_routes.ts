import { recordChange } from "../audit/audit_writer.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { levels } from "../board/folder_policy.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { requireAdmin } from "./admin_access.js";
import type { AdminUsersRouteProvider } from "./admin_users_routes.js";

const uuid = z.string().uuid();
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
const group = named.extend({ memberIds: z.array(uuid) });
const assignment = z.object({
  principalKind: z.enum(["user", "group"]),
  principalId: uuid,
  roleIds: z.array(uuid),
});
export const roleRequirements = {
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
      FROM role_entries e WHERE e.role_id=r.id),'[]') AS entries
    FROM roles r WHERE system_key IS DISTINCT FROM 'admin' ORDER BY r.name`;
  const groups =
    await sql`SELECT g.id,g.name,ARRAY(SELECT user_id FROM group_members WHERE group_id=g.id AND source='manual') AS "memberIds"
    FROM groups g ORDER BY g.name`;
  const assignments =
    await sql`SELECT principal_kind AS "principalKind", principal_id AS "principalId",role_id AS "roleId"
    FROM role_assignments JOIN roles ON roles.id=role_id WHERE system_key IS DISTINCT FROM 'admin'`;
  return { roles, groups, assignments };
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
        if (!parsed.success)
          return reply.code(400).send({ detail: parsed.error.message });
        const sql = await provider.roleSql?.();
        if (!sql?.begin) return reply.code(503).send();
        try {
          const result = await sql.begin(async (tx) => {
            const [actor] = await tx`SELECT id FROM users WHERE email = ${email}`;
            if (!actor) throw new Error("Audit actor is unavailable");
            return save(tx, parsed.data, String(actor.id));
          });
          await provider.broadcastAccessChange();
          return result;
        } catch (error) {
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
    await tx`DELETE FROM role_entries WHERE role_id=${row.id}`;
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
    await recordChange(tx, { action: "group.membership.change", channel: "web", userId, itemKind: "group", itemId: String(row.id) });
    return row;
  });
  write("role-assignments", assignment, async (tx, b, userId) => {
    const [principal] =
      b.principalKind === "user"
        ? await tx`SELECT id FROM users WHERE id=${b.principalId} FOR UPDATE`
        : await tx`SELECT id FROM groups WHERE id=${b.principalId} FOR UPDATE`;
    if (!principal) throw new RangeError("Unknown user or group");
    await tx`DELETE FROM role_assignments a USING roles r WHERE r.id=a.role_id AND r.system_key IS DISTINCT FROM 'admin'
      AND a.principal_id=${b.principalId} AND a.principal_kind=${b.principalKind}`;
    for (const id of new Set(b.roleIds)) {
      const rows =
        await tx`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
        SELECT id,${b.principalKind},${b.principalId} FROM roles WHERE id=${id} AND system_key IS DISTINCT FROM 'admin' RETURNING id`;
      if (!rows.length)
        throw new RangeError(
          "Unknown role. Use the admin switch for administrator access.",
        );
    }
    await recordChange(tx, { action: "role.assign", channel: "web", userId, itemKind: b.principalKind, itemId: b.principalId });
    return { success: true };
  });
}
