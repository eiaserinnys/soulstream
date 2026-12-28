import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { recordChange } from "../audit/audit_writer.js";
import type { LivePostgresSql as Sql } from "../runtime/live_db_sql.js";
import type { ProfileUseAccess } from "../session/profile_use_access.js";
import type { CardControlPlaneService } from "../cards/card_control_plane_service.js";
import type { CardExecutionService } from "../cards/card_execution_service.js";
import { serializeCardRow } from "../folders/folder_contracts.js";
import { requireDefaultExecutionNode } from "../settings/default_execution_node_settings.js";

const text = z.string().trim().min(1);
const uuid = z.string().uuid();
const place = z.object({
  id: uuid.optional(),
  agentId: text.nullable(),
  isLead: z.boolean().default(false),
  roleCardNodeId: uuid.nullish(),
  modelPreset: text.nullish(),
});
const save = z.object({
  name: text,
  description: z.string().default(""),
  members: z.array(place).max(30),
  nodeId: text.optional(),
});
const target = z.object({ folderId: text, nodeId: text.optional() });
const start = target.extend({ title: text, request: text, idempotencyKey: text });
const levels = ["view", "use", "edit", "manage"] as const;
type Level = (typeof levels)[number];
type Person = { id: string; email: string; isAdmin: boolean };
type Member = z.infer<typeof place> & { id: string };
type Team = {
  id: string;
  name: string;
  description: string;
  ownerUserId: string | null;
  level: Level;
  revision: string;
  members: Member[];
};
type Options = {
  sql: Sql;
  person: (req: FastifyRequest) => Promise<Person | null>;
  profileUse: Pick<ProfileUseAccess, "resolve">;
  presets: (email: string, node: string) => Promise<readonly { id: string; reason: string | null }[]>;
  defaultNode: () => string | null;
  folderEdit: (req: FastifyRequest, id: string) => Promise<boolean>;
  allowedFolderIds: (req: FastifyRequest) => Promise<readonly string[] | null>;
  cards: () => Promise<Pick<CardControlPlaneService, "createCard" | "getCard" | "getCardAccessMeta">>;
  executor: () => Promise<Pick<CardExecutionService, "execute">>;
};
function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}
function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) fail(400, result.error.message);
  return result.data;
}

// Read the team and its ordered places in one snapshot. A profile deletion
// changes the member xmin even when the team row itself hasn't changed.
async function visible(sql: Sql, user: Person, id: string | null) {
  return sql<Team[]>`WITH visible AS (
    SELECT t.id,t.name,t.description,t.owner_user_id AS "ownerUserId",t.xmin::text AS stamp,
      CASE WHEN ${user.isAdmin} OR t.owner_user_id=${user.id} THEN 'manage' ELSE (
        SELECT e.level FROM role_entries e JOIN role_assignments a ON a.role_id=e.role_id
        WHERE e.agent_team_id=t.id AND ((a.principal_kind='user' AND a.principal_id=${user.id})
        OR (a.principal_kind='group' AND EXISTS (SELECT FROM group_members g
          WHERE g.group_id=a.principal_id AND g.user_id=${user.id})))
        ORDER BY array_position(ARRAY['view','use','edit','manage'],e.level) DESC LIMIT 1
      ) END AS level FROM agent_teams t WHERE (${id}::uuid IS NULL OR t.id=${id})
    ) SELECT id,name,description,"ownerUserId",coalesce("ownerUserId"=${user.id},false) AS "isOwn",level,stamp || ':' || coalesce(m.versions,'') AS revision,
      coalesce(m.places,'[]') AS members FROM visible v CROSS JOIN LATERAL (
        SELECT string_agg(p.xmin::text,',' ORDER BY position) AS versions,
          jsonb_agg(jsonb_build_object('id',p.id,'agentId',p.agent_id,'agentName',profile.name,'isLead',is_lead,
          'roleCardNodeId',role_card_node_id,'modelPreset',model_preset) ORDER BY position) AS places
        FROM agent_team_members p LEFT JOIN agent_profiles profile ON profile.agent_id=p.agent_id WHERE p.team_id=v.id
      ) m WHERE level IS NOT NULL ORDER BY name,id`;
}
async function read(sql: Sql, user: Person, id: string, level: Level) {
  if (!uuid.safeParse(id).success) fail(404, "Team not found");
  const [team] = await visible(sql, user, id);
  if (!team) fail(404, "Team not found");
  if (levels.indexOf(team.level) < levels.indexOf(level)) fail(403, "Team access denied");
  return team;
}
function audit(sql: Sql, user: Person, id: string, action: string, cardId?: string) {
  return recordChange(sql, {
    action: "agent_team." + action,
    channel: "web",
    userId: user.id,
    itemKind: "agent_team",
    itemId: id,
    requestId: cardId,
    ...(action === "start_refused" ? { result: "failed" as const, reason: "preflight" } : {}),
  });
}
async function replace(
  tx: Sql,
  options: Options,
  user: Person,
  id: string,
  body: z.infer<typeof save>,
  previous: Member[],
) {
  const { members } = body;
  if (members.filter((m) => m.isLead).length > 1) fail(400, "Duplicate lead");
  const ids = new Set<string>(),
    agents = new Set<string>();
  const policy = await options.profileUse.resolve({ user: user.id }, tx);
  let presets: Awaited<ReturnType<Options["presets"]>> | undefined;
  for (const m of members) {
    const old = previous.find((p) => p.id === m.id);
    if (m.id && (!old || ids.has(m.id))) fail(400, "Invalid place");
    if (m.id) ids.add(m.id);
    if (m.agentId === null) {
      if (old?.agentId !== null) fail(400, "Cannot create an empty place");
    } else {
      if (agents.has(m.agentId)) fail(400, "Duplicate agent");
      agents.add(m.agentId);
      if (m.agentId !== old?.agentId) {
        if (!(await tx`SELECT FROM agent_profiles WHERE agent_id=${m.agentId} FOR KEY SHARE`).length)
          fail(409, "Agent deleted");
        if (!policy.allows(m.agentId)) fail(403, "Agent access denied");
      }
    }
    if (m.modelPreset && m.modelPreset !== old?.modelPreset) {
      presets ??= await options.presets(user.email, body.nodeId ?? requireDefaultExecutionNode(options.defaultNode));
      const preset = presets.find((p) => p.id === m.modelPreset);
      if (!preset || preset.reason === "no_account_permission") fail(403, "Preset unavailable");
    }
  }
  // Both uniqueness constraints apply immediately, including during swaps.
  await tx`DELETE FROM agent_team_members WHERE team_id=${id}`;
  for (const [position, m] of members.entries()) {
    await tx`INSERT INTO agent_team_members(id,team_id,agent_id,is_lead,role_card_node_id,model_preset,position)
      VALUES(${m.id ?? randomUUID()},${id},${m.agentId},${m.isLead},${m.roleCardNodeId ?? null},${m.modelPreset ?? null},${position})`;
  }
}
async function check(options: Options, req: FastifyRequest, user: Person, team: Team, body: z.infer<typeof target>) {
  const nodeId = body.nodeId ?? requireDefaultExecutionNode(options.defaultNode);
  const problems: { code: string; placeId?: string; agentId?: string | null; modelPreset?: string | null }[] = [];
  if (team.level === "view") problems.push({ code: "team_use" });
  if (!(await options.folderEdit(req, body.folderId))) problems.push({ code: "folder_edit" });
  if (!team.members.some((m) => m.isLead)) problems.push({ code: "lead_missing" });
  const policy = await options.profileUse.resolve({ user: user.id });
  const presets = await options.presets(user.email, nodeId);
  const profiles = await options.sql<{ agent_id: string; default_preset: string | null; active: boolean }[]>`
    SELECT p.agent_id,COALESCE(b.overrides->>'default_preset',p.default_preset) AS default_preset,
      u.id IS NOT NULL AS active FROM agent_profiles p
    LEFT JOIN agent_profile_node_bindings b ON b.agent_id=p.agent_id AND b.node_id=${nodeId}
    LEFT JOIN users u ON u.id=p.owner_user_id AND NOT u.disabled
    WHERE p.agent_id=ANY(${team.members.map((m) => m.agentId).filter(Boolean)}::text[])`;
  const members = team.members.map(({ id: placeId, agentId, isLead, roleCardNodeId, modelPreset }) => {
    const profile = profiles.find((p) => p.agent_id === agentId);
    if (!profile) problems.push({ code: isLead ? "lead_empty" : "place_empty", placeId });
    else {
      if (!policy.allows(profile.agent_id)) problems.push({ code: "agent_use", placeId, agentId });
      if (!profile.active) problems.push({ code: "agent_owner_left", placeId, agentId });
    }
    modelPreset ??= profile?.default_preset ?? null;
    if (modelPreset === null) {
      if (isLead && profile) problems.push({ code: "lead_preset_required", placeId });
    } else {
      const preset = presets.find((p) => p.id === modelPreset);
      if (!preset) problems.push({ code: "preset_missing", placeId, modelPreset });
      else if (preset.reason === "no_account_permission") problems.push({ code: "preset_use", placeId, modelPreset });
    }
    return { agentId, isLead, roleCardNodeId, modelPreset };
  });
  return { problems, members, nodeId };
}

export function registerAgentTeams(app: FastifyInstance, options: Options) {
  const { sql } = options;
  const base = "/api/agent-teams";
  async function person(req: FastifyRequest) {
    if (req.headers["x-soulstream-agent-session-id"] !== undefined) fail(403, "People only");
    return (await options.person(req)) ?? fail(401, "Sign in required");
  }
  app.get(base, async (req) => ({ teams: await visible(sql, await person(req), null) }));
  type Params = { Params: { id: string } };
  app.get<Params>(base + "/:id", async (req) => read(sql, await person(req), req.params.id, "view"));
  app.post(base, async (req) => {
    const user = await person(req);
    const body = parse(save.extend({ shared: z.boolean().default(false) }), req.body);
    if (body.shared && !user.isAdmin) fail(403, "Admin required");
    return sql.begin!(async (tx) => {
      const id = randomUUID();
      await tx`INSERT INTO agent_teams(id,name,description,owner_user_id,created_by_user_id)
        VALUES(${id},${body.name},${body.description},${body.shared ? null : user.id},${user.id})`;
      await replace(tx, options, user, id, body, []);
      await audit(tx, user, id, "create");
      return read(tx, user, id, "view");
    });
  });
  app.put<Params>(base + "/:id", async (req) => {
    const user = await person(req),
      id = req.params.id;
    await read(sql, user, id, "edit");
    const body = parse(save.extend({ revision: text }), req.body);
    return sql.begin!(async (tx) => {
      await tx`SELECT FROM agent_teams WHERE id=${id} FOR UPDATE`;
      await tx`SELECT FROM agent_team_members WHERE team_id=${id} FOR UPDATE`;
      const team = await read(tx, user, id, "edit");
      if (team.revision !== body.revision) fail(409, "Team changed");
      await tx`UPDATE agent_teams SET name=${body.name},description=${body.description},updated_at=now() WHERE id=${id}`;
      await replace(tx, options, user, id, body, team.members);
      await audit(tx, user, id, "edit");
      return read(tx, user, id, "view");
    });
  });
  app.delete<Params>(base + "/:id", async (req, reply) => {
    const user = await person(req);
    await sql.begin!(async (tx) => {
      const team = await read(tx, user, req.params.id, "manage");
      await tx`DELETE FROM agent_teams WHERE id=${team.id}`;
      await audit(tx, user, team.id, "delete");
    });
    return reply.code(204).send();
  });
  for (const operation of ["check", "start"]) {
    app.post<Params>(base + "/:id/" + operation, {
      // Keep the original error for the production onError hook, but hide internal messages.
      errorHandler(error, _req, reply) {
        if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) throw error;
        return reply.code(500).send({ message: "Internal Server Error" });
      },
    }, async (req, reply) => {
      const user = await person(req),
        team = await read(sql, user, req.params.id, "view");
      const launch = operation === "start" ? parse(start, req.body) : null;
      const body = launch ?? parse(target, req.body);
      const { problems, members, nodeId } = await check(options, req, user, team, body);
      if (!launch) return { problems };
      if (problems.length) {
        await audit(sql, user, team.id, "start_refused");
        return reply.code(409).send({ problems });
      }
      const { title, request, idempotencyKey } = launch;
      const lead = members.find((m) => m.isLead)!;
      const brief = [
        `Team ${JSON.stringify(team.name)} (${team.id})`,
        JSON.stringify(members),
        "Lead: start the other members with exactly the model presets and role cards listed above.",
      ].join("\n");
      const actor = { actorKind: "user" as const, actorSessionId: null, actorUserId: user.email };
      const key = `team:${team.id}:${user.id}:${idempotencyKey}`;
      const cards = await options.cards();
      const create = () => cards.createCard({
        ...actor,
        folderId: body.folderId,
        title,
        request,
        brief,
        nodeId,
        modelPreset: lead.modelPreset,
        assignee: { kind: "agent", agentId: lead.agentId! },
        idempotencyKey: key,
      });
      const created = await create().catch((error: unknown) => {
        const conflict = error as { code?: string; constraint_name?: string };
        if (conflict?.code !== "23505" || conflict.constraint_name !== "uq_folder_ops_idem") throw error;
        // A concurrent create committed first. Replay through the normal payload and key checks.
        return create();
      });
      const cardId = created.operation.target_id;
      if (!created.idempotent) await audit(sql, user, team.id, "start", cardId);
      const current = await cards.getCardAccessMeta(cardId);
      if (!current) fail(404, "Card not found");
      if (!(await options.folderEdit(req, current.folder_id))) fail(403, "Folder access denied");

      const responseCard = async () => {
        const allowed = await options.allowedFolderIds(req);
        const detail = await cards.getCard(cardId, allowed);
        if (!detail) fail(404, "Card not found");
        if (allowed !== null && !allowed.includes(detail.card.folder_id)) fail(403, "Folder access denied");
        return serializeCardRow(detail.card);
      };
      const executor = await options.executor();
      let result;
      try {
        result = await executor.execute({ ...actor, cardId, idempotencyKey: key });
      } catch (error) {
        const status = (error as { statusCode?: unknown } | null)?.statusCode;
        if (typeof status !== "number" || !Number.isInteger(status) || status < 400 || status >= 500) throw error;
        return reply.code(status).send({
          card: await responseCard(),
          reason: error instanceof Error ? error.message : "Run failed",
        });
      }
      return reply
        .code(result.execution.state === "pending" ? 202 : 200)
        .send({ ...result, card: await responseCard() });
    });
  }
}
