import { VERIFIED_SANDBOX_BACKENDS } from "@soulstream/wire-schema/sandbox-backends";
import { supportsExecutionTier } from "../session/session_command_router.js";
import { canUseProfile, readProfileUsePolicy, readProfileUseResources } from "../session/profile_use_policy.js";
import { resolveAgentEffectivePermission, resolveAgentProfilePermission } from "../session/agent_effective_permission.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordRead } from "../audit/audit_writer.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import { settingsGrants, settingsPages } from "./settings_grants.js";
import { requireSettingsPage } from "./admin_access.js";
import type { AdminUsersRouteProvider } from "./admin_users_routes.js";

export const accessExplainRequirements = {
  "GET /api/admin/access/explain": true,
  "GET /api/admin/access/subjects": true,
  "GET /api/admin/access/reach": true,
} as const;

const userId = z.string().uuid();
const folderId = z.string().min(1);
const subjectQuery = z.object({ userId: userId.optional(), agentProfileId: folderId.optional(), sessionId: folderId.optional(), folderId: folderId.optional(), itemId: folderId.optional(), profileItemId: folderId.optional() });
const targets = subjectQuery.extend({
  settingsId: z.enum(settingsPages).optional(),
  backendId: z.enum(["claude", "codex", "antigravity"]).optional(),
  accountKey: z.string().trim().min(1).optional(),
  customEndpoint: z.literal("1").optional(),
  action: z.enum(["use", "manage"]).optional(),
});
const explainQuery = targets
  .refine(q => !q.settingsId || !!q.userId)
  .refine(q => q.backendId
    ? Boolean(q.action && (!q.customEndpoint || (q.backendId === "claude" && q.action === "use" && !q.accountKey)))
    : !q.accountKey && !q.customEndpoint && !q.action)
  .refine(query => [query.userId, query.agentProfileId, query.sessionId].filter(Boolean).length === 1)
  .refine(query => [query.folderId, query.itemId, query.profileItemId, query.backendId, query.settingsId].filter(Boolean).length === 1);
const reachQuery = subjectQuery.pick({ userId: true, folderId: true })
  .refine(query => Boolean(query.userId) !== Boolean(query.folderId));

type Person = { id: string; email: string; isAdmin: boolean; disabled: boolean };
type Folder = { id: string; name: string };
type AgentFolderExplanation = ReturnType<NonNullable<Awaited<ReturnType<typeof resolveAgentProfilePermission>>>["explain"]>;

async function describeAgentEntries(
  sql: Parameters<typeof resolveAgentProfilePermission>[0],
  result: AgentFolderExplanation,
) {
  const entries = result.terms.flatMap(term => term.decidingEntry ? [term.decidingEntry] : []);
  const roleIds = entries.map(entry => entry.role_id);
  const folderIds = entries.flatMap(entry => entry.resource_id === null ? [] : [entry.resource_id]);
  const entryRoles = roleIds.length ? await sql<Folder[]>`
    SELECT id, name FROM roles WHERE id = ANY(${roleIds}::uuid[])` : [];
  const entryFolders = folderIds.length ? await sql<Folder[]>`
    SELECT id, name FROM folders WHERE id = ANY(${folderIds}::text[])` : [];
  return { ...result, entryRoles, entryFolders };
}

export function registerAccessExplainRoutes(app: FastifyInstance, provider: Pick<AdminUsersRouteProvider, "roleSql" | "backendPermissions" | "connectedNodes" | "agentActor" | "currentEmail" | "isAdminEmail">) {
  app.get("/api/admin/access/subjects", async (request, reply) => {
    const actor = await requireSettingsPage(request, reply, provider, "access_explain");
    if (!actor) return reply;
    if (!provider.roleSql) return reply.code(503).send();
    const sql = await provider.roleSql();
    const [actorRow] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${actor}`;
    await recordRead(sql, { action: "access.subjects", channel: "web", userId: actorRow?.id });
    return {
      settingsPages,
      users: await sql`SELECT id,email,display_name AS "displayName" FROM users ORDER BY email`,
      folders: await sql`SELECT id,name FROM folders ORDER BY name,id`,
      savedAccounts: await sql`SELECT DISTINCT backend_id AS backend, account_key AS key, account_label AS label
        FROM role_entries WHERE resource_kind='backend_account' ORDER BY backend, key, label`,
      agentProfiles: await sql`SELECT agent_id AS id, name FROM agent_profiles ORDER BY name, agent_id`,
      sessions: await sql`SELECT session_id AS id, COALESCE(display_name, session_id) AS name
        FROM sessions WHERE status = 'running' ORDER BY name, session_id`,
    };
  });
  for (const action of ["explain", "reach"] as const) {
    app.get("/api/admin/access/" + action, async (request, reply) => {
      const actor = await requireSettingsPage(request, reply, provider, "access_explain");
      if (!actor) return reply;
      if (!provider.roleSql) return reply.code(503).send();
      const query = (action === "explain" ? explainQuery : reachQuery).safeParse(request.query);
      if (!query.success) return reply.code(400).send({ detail: "Invalid access query" });

      const sql = await provider.roleSql();
      const { userId: subjectId } = query.data;
      const { settingsId, agentProfileId, sessionId, profileItemId, itemId, backendId, accountKey, customEndpoint, action: backendAction } = targets.parse(query.data);
      let targetFolder = query.data.folderId;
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

      const folders = backendId || settingsId ? [] : await sql<Folder[]>`
        SELECT id, name FROM folders
        WHERE ${targetFolder ?? null}::text IS NULL OR id = ${targetFolder ?? null}
        ORDER BY name, id`;
      if (targetFolder && !folders.length) return reply.code(404).send({ detail: "Folder not found" });

      const people = backendId && !subjectId ? [] : await sql<Person[]>`
        SELECT id, email, is_admin AS "isAdmin", disabled FROM users
        WHERE ${subjectId ?? null}::uuid IS NULL OR id = ${subjectId ?? null}
        ORDER BY email`;
      const person = people[0];
      if (subjectId && !person) return reply.code(404).send({ detail: "Person not found" });
      if (sessionId) {
        const [session] = await sql<{ session_id: string }[]>`
          SELECT session_id FROM sessions WHERE session_id = ${sessionId}`;
        if (!session) return reply.code(404).send({ detail: "Session not found" });
      }

      const [actorRow] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${actor}`;
      await recordRead(sql, {
        action: "access." + action,
        channel: "web",
        userId: actorRow?.id,
        subjectUserId: subjectId,
        itemKind: profileItemId ? "agent_profile" : targetFolder ? "folder" : undefined,
        itemId: profileItemId ?? targetFolder,
        reason: sessionId ? "Explained session " + sessionId
          : agentProfileId ? "Explained agent profile " + agentProfileId : undefined,
      });

      if (settingsId && person) {
        const grants = (await settingsGrants(sql, person.email)).filter(g => g.settingsId === settingsId);
        return { settingsId, grants, admin: person.isAdmin, disabled: person.disabled,
          allowed: !person.disabled && (person.isAdmin || grants.length > 0) };
      }

      if (backendId && backendAction) {
        const { backendPermissions, connectedNodes } = provider;
        if (!backendPermissions || !connectedNodes) return reply.code(503).send();
        const target = { backendId, action: backendAction, accountKey, customEndpoint };
        const permission = sessionId ? await resolveAgentEffectivePermission(sql, sessionId)
          : agentProfileId ? await resolveAgentProfilePermission(sql, agentProfileId) : null;
        if (!subjectId && !permission) return reply.code(404).send({ detail: "Profile not found" });
        const result = permission ? await permission.explainBackend(backendPermissions, target)
          : { ...await (await backendPermissions({kind: "user", id: subjectId!})).describeTarget(target),
              disabled: person!.disabled, restricted: !person!.isAdmin || person!.disabled };
        if (backendAction === "manage") return result;
        const tier = result.restricted ? "restricted" : "full";
        const disabled = "disabled" in result && result.disabled;
        const computers = disabled ? [] : connectedNodes().filter(node =>
          node.supportedBackends.includes(backendId) && supportsExecutionTier(node.capabilities, tier, backendId)
        ).map(node => node.nodeId);
        const adminOnly = !disabled && tier === "restricted" && !VERIFIED_SANDBOX_BACKENDS.includes(backendId);
        return { ...result, sandbox: { computers, adminOnly } };
      }

      if (profileItemId) {
        const resources = await readProfileUseResources(sql);
        if (!resources.some(resource => resource.id === "profile:" + profileItemId)) {
          return reply.code(404).send({ detail: "Agent profile not found" });
        }
        if (sessionId) {
          const permission = await resolveAgentEffectivePermission(sql, sessionId);
          const canUse = await permission.resolveProfileUse();
          return { profileItemId, allowed: canUse(profileItemId) };
        }
        if (agentProfileId) {
          const profile = await resolveAgentProfilePermission(sql, agentProfileId);
          if (!profile) return reply.code(404).send({ detail: "Agent profile not found" });
          const canUse = await profile.resolveProfileUse();
          return { profileItemId, allowed: canUse(profileItemId) };
        }
        const policy = person && !person.disabled
          ? await readProfileUsePolicy(sql, resources, { kind: "user", id: person.id }) : undefined;
        return { profileItemId, allowed: canUseProfile([{ admin: Boolean(person?.isAdmin && !person.disabled), policy }], profileItemId) };
      }

      if (agentProfileId && targetFolder) {
        const profile = await resolveAgentProfilePermission(sql, agentProfileId);
        if (!profile) return reply.code(404).send({ detail: "Agent profile not found" });
        return { folderId: targetFolder, ...await describeAgentEntries(sql, profile.explain(targetFolder)) };
      }
      if (sessionId && targetFolder) {
        const permission = await resolveAgentEffectivePermission(sql, sessionId);
        const result = await describeAgentEntries(sql, permission.explain(targetFolder));
        return { folderId: targetFolder, ...result, invokerChain: permission.invokerChain };
      }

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
      const profiles = await sql<{ id: string; name: string }[]>`
        SELECT agent_id AS id, name FROM agent_profiles ORDER BY name, agent_id`;
      const agentProfiles = [];
      for (const profile of profiles) {
        const permission = await resolveAgentProfilePermission(sql, profile.id);
        const level = permission?.explain(targetFolder!).level;
        if (level && level !== "none") agentProfiles.push({ ...profile, level });
      }
      return { users, agentProfiles };
    });
  }
}
