import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordRead } from "../audit/audit_writer.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import { requireAdmin } from "./admin_access.js";
import type { AdminUsersRouteProvider } from "./admin_users_routes.js";

export const accessExplainRequirements = {
  "GET /api/admin/access/explain": true,
  "GET /api/admin/access/reach": true,
} as const;

const userId = z.string().uuid();
const folderId = z.string().min(1);
const explainQuery = z.object({ userId, folderId: folderId.optional(), itemId: folderId.optional() })
  .refine(query => Boolean(query.folderId) !== Boolean(query.itemId));
const reachQuery = z.object({ userId: userId.optional(), folderId: folderId.optional() })
  .refine(query => Boolean(query.userId) !== Boolean(query.folderId));

type Person = { id: string; isAdmin: boolean; disabled: boolean };
type Folder = { id: string; name: string };

export function registerAccessExplainRoutes(app: FastifyInstance, provider: Pick<AdminUsersRouteProvider, "roleSql" | "agentActor" | "currentEmail" | "isAdminEmail">) {
  for (const action of ["explain", "reach"] as const) {
    app.get("/api/admin/access/" + action, async (request, reply) => {
      const actor = await requireAdmin(request, reply, provider);
      if (!actor) return reply;
      if (!provider.roleSql) return reply.code(503).send();
      const query = (action === "explain" ? explainQuery : reachQuery).safeParse(request.query);
      if (!query.success) return reply.code(400).send({ detail: "Invalid access query" });

      const sql = await provider.roleSql();
      const { userId: subjectId } = query.data;
      let targetFolder = query.data.folderId;
      const itemId = "itemId" in query.data ? query.data.itemId : undefined;
      if (itemId) {
        const [item] = await sql<{ folder_id: string | null }[]>`
          SELECT folder_id FROM cards WHERE id = ${itemId}
          UNION ALL
          SELECT folder_id FROM markdown_documents WHERE id = ${itemId}
          UNION ALL
          SELECT folder_id FROM sessions WHERE session_id = ${itemId}
          LIMIT 1`;
        if (!item?.folder_id) return reply.code(404).send({ detail: "Item folder not found" });
        targetFolder = item.folder_id;
      }

      const folders = await sql<Folder[]>`
        SELECT id, name FROM folders
        WHERE ${targetFolder ?? null}::text IS NULL OR id = ${targetFolder ?? null}
        ORDER BY name, id`;
      if (targetFolder && !folders.length) return reply.code(404).send({ detail: "Folder not found" });

      const people = await sql<Person[]>`
        SELECT id, is_admin AS "isAdmin", disabled FROM users
        WHERE ${subjectId ?? null}::uuid IS NULL OR id = ${subjectId ?? null}
        ORDER BY email`;
      const person = people[0];
      if (subjectId && !person) return reply.code(404).send({ detail: "Person not found" });

      const [actorRow] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${actor}`;
      await recordRead(sql, {
        action: "access." + action,
        channel: "web",
        userId: actorRow?.id,
        subjectUserId: subjectId,
        itemKind: targetFolder ? "folder" : undefined,
        itemId: targetFolder,
      });

      if (action === "explain" && person && targetFolder) {
        if (person.disabled || person.isAdmin) return {
          folderId: targetFolder,
          level: person.disabled ? "none" : "manage",
          adminSkipsEvaluation: person.isAdmin && !person.disabled,
          disabled: person.disabled,
          decidingEntry: null,
          roles: [],
        };
        const policy = await readFolderPolicy(sql, person.id);
        const result = policy.explain(targetFolder);
        const entryFolderIds = result.nearestEntries.flatMap(entry =>
          entry.resource_id === null ? [] : [entry.resource_id]);
        const decidingFolderId = result.decidingEntry?.resource_id;
        if (decidingFolderId != null) entryFolderIds.push(decidingFolderId);
        const entryFolders = entryFolderIds.length ? await sql<Folder[]>`
          SELECT id, name FROM folders WHERE id = ANY(${entryFolderIds}::text[])` : [];
        const roles = await sql<{ id: string; name: string }[]>`
          SELECT id, name FROM roles WHERE id IN (
            SELECT role_id FROM role_assignments WHERE principal_kind = 'user' AND principal_id = ${person.id}
            UNION
            SELECT role_id FROM role_assignments a JOIN group_members g ON g.group_id = a.principal_id
            WHERE principal_kind = 'group' AND g.user_id = ${person.id}
          ) ORDER BY name, id`;
        return {
          ...result,
          folderId: targetFolder,
          entryFolders,
          roles: roles.map(role => ({
            ...role,
            nearestEntry: result.nearestEntries.find(entry => entry.role_id === role.id) ?? null,
          })),
        };
      }

      if (subjectId && person) {
        const policy = person.disabled || person.isAdmin ? null : await readFolderPolicy(sql, person.id);
        return {
          folders: folders.flatMap(folder => {
            const level = person.disabled ? "none" : policy?.explain(folder.id).level ?? "manage";
            return level === "none" ? [] : [{ ...folder, level }];
          }),
        };
      }

      const users = [];
      for (const candidate of people) {
        if (candidate.disabled) continue;
        const level = candidate.isAdmin ? "manage"
          : (await readFolderPolicy(sql, candidate.id)).explain(targetFolder!).level;
        if (level !== "none") users.push({ id: candidate.id, level });
      }
      return { users };
    });
  }
}
