import type { FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireAdmin, type AdminAccessProvider } from "../admin/admin_access.js";
import { recordChange, type AuditEntry } from "../audit/audit_writer.js";
import { requestAuditChannel } from "../audit/request_audit_channel.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { actions, events, facts, presets, roles } from "./catalog.js";
import { emitAutomationEventTx } from "./outbox.js";
import { buildCardSubjectKey, normalizeUnitKey } from "./subject.js";
import {
  folderAutomationBindingsSchema,
  type CardHeadRow,
  type CardReviewVerdictRow,
  type RevisionRow,
  type RuleRow,
  type StateRow,
} from "./types.js";
import {
  countConsecutiveReviewFailsSincePass,
  listCardHeads,
  listReviewVerdicts,
  upsertCardHead,
} from "./verdicts.js";

export type AutomationIdentity = {
  email: string;
  userId?: string;
  agentSessionId?: string;
};

export type AutomationServiceContext = {
  sql: SqlClient;
  identity: AutomationIdentity;
  channel: AuditEntry["channel"];
};

export type AutomationSettingsRouteOptions = AdminAccessProvider & {
  resolveSql: () => Promise<SqlClient>;
  onWake?: () => void;
};

export type ValidationIssue = { path: string; message: string };
export type LastFailedRun = { runId: string; finishedAt: string | null; error: string | null };

export class HttpError extends Error {
  constructor(readonly statusCode: number, readonly body: Record<string, unknown>) {
    super("automation request failed");
  }
}

export function zodIssues(error: z.ZodError, prefix = ""): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: [prefix, ...issue.path.map((part) => String(part))].filter((part) => part.length > 0).join("."),
    message: issue.message,
  }));
}

export function invalid(detail: string, path?: string, message?: string): HttpError {
  return new HttpError(422, path === undefined ? { detail } : { detail, errors: [{ path, message: message ?? detail }] });
}

export function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new HttpError(422, { detail: "Validation failed", errors: zodIssues(parsed.error) });
  }
  return parsed.data;
}

export function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof HttpError) return reply.code(error.statusCode).send(error.body);
  throw error;
}

async function lookupUserId(sql: SqlClient, email: string): Promise<string | undefined> {
  const [row] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`;
  return row?.id;
}

export async function authorizeAutomation(
  request: FastifyRequest,
  reply: FastifyReply,
  options: AutomationSettingsRouteOptions,
): Promise<AutomationIdentity | undefined> {
  const header = request.headers["x-soulstream-agent-session-id"];
  if (typeof header === "string") {
    const agentEmail = await options.agentActor?.(request);
    if (!agentEmail) {
      reply.code(403).send({ detail: "Admin access required" });
      return undefined;
    }
    const email = await requireAdmin(request, reply, {
      currentEmail: () => agentEmail,
      isAdminEmail: options.isAdminEmail,
    });
    if (!email) return undefined;
    const userId = await lookupUserId(await options.resolveSql(), email);
    return { email, userId, agentSessionId: header.trim() };
  }
  const email = await requireAdmin(request, reply, {
    currentEmail: options.currentEmail,
    isAdminEmail: options.isAdminEmail,
  });
  if (!email) return undefined;
  const userId = await lookupUserId(await options.resolveSql(), email);
  return { email, userId };
}

export async function serviceContext(
  options: AutomationSettingsRouteOptions,
  identity: AutomationIdentity,
  request: FastifyRequest,
): Promise<AutomationServiceContext> {
  return {
    sql: await options.resolveSql(),
    identity,
    channel: identity.agentSessionId ? "mcp" : requestAuditChannel(request),
  };
}

export type AuditDetails = {
  action: string;
  itemKind: string;
  itemId: string;
  itemTitle?: string;
  itemVersion?: number;
  reason?: string;
};

export async function recordAutomationAudit(
  tx: Parameters<typeof recordChange>[0],
  ctx: AutomationServiceContext,
  details: AuditDetails,
): Promise<void> {
  await recordChange(tx, {
    action: details.action,
    channel: ctx.channel,
    userId: ctx.identity.userId,
    agentSessionId: ctx.identity.agentSessionId,
    itemKind: details.itemKind,
    itemId: details.itemId,
    itemTitle: details.itemTitle,
    itemCategory: "automation",
    itemVersion: details.itemVersion,
    reason: details.reason,
  });
}

export function catalogResponse() {
  return {
    schemaVersion: 1,
    events: Object.entries(events).map(([type, meta]) => ({ type, lineage: meta.lineage })),
    facts: [...facts],
    actions: Object.entries(actions).map(([type, meta]) => ({ type, terminal: meta.terminal })),
    roles: [...roles],
    presets: [...presets],
    triggers: ["event", "threshold", "interval"],
    modes: ["live", "shadow"],
    bindingRoles: [...roles],
    capabilities: {
      presetParameters: true,
      revisions: true,
      replay: true,
      killSwitch: true,
      folderBindings: true,
      cardReset: true,
      shadowMode: true,
      requireApproval: false,
      folderMaxHop: false,
    },
  };
}

export function iso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function serializeRevision(row: RevisionRow) {
  return {
    revisionId: row.revision_id,
    ruleId: row.rule_id,
    revisionNo: row.revision_no,
    baseRevisionId: row.base_revision_id,
    schemaVersion: row.schema_version,
    status: row.status,
    definition: row.definition,
    executionBinding: row.execution_binding,
    authoredByKind: row.authored_by_kind,
    authoredByUserId: row.authored_by_user_id,
    authoredBySessionId: row.authored_by_session_id,
    approvedByUserId: row.approved_by_user_id,
    approvedAt: iso(row.approved_at),
    reason: row.reason,
    createdAt: iso(row.created_at),
  };
}

export function serializeRule(row: RuleRow, revision: RevisionRow | null, lastFailedRun: LastFailedRun | null) {
  return {
    id: row.rule_id,
    name: row.name,
    description: row.description,
    plane: row.plane,
    scopeKind: row.scope_kind,
    scopeTargetId: row.scope_target_id,
    folderId: row.folder_id,
    inheritToChildren: row.inherit_to_children,
    ownerKind: row.owner_kind,
    ownerId: row.owner_id,
    activeRevisionId: row.active_revision_id,
    presetId: row.preset_id,
    presetVersion: row.preset_version,
    presetMode: row.preset_mode,
    enabled: row.enabled,
    healthState: row.health_state,
    consecutiveFailures: row.consecutive_failures,
    lastError: row.last_error,
    trippedAt: iso(row.tripped_at),
    archived: row.archived_at !== null,
    archivedAt: iso(row.archived_at),
    version: row.version,
    createdByUserId: row.created_by_user_id,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    revision: revision ? serializeRevision(revision) : null,
    lastFailedRun,
  };
}

export function serializeState(row: StateRow) {
  return {
    ruleId: row.rule_id,
    triggerId: row.trigger_id,
    subjectKey: row.subject_key,
    generation: String(row.generation),
    attempts: row.attempts,
    data: row.data,
    nextRunAt: iso(row.next_run_at),
    pendingSince: iso(row.pending_since),
    coalescedFireAt: iso(row.coalesced_fire_at),
    timerDueAt: iso(row.timer_due_at),
    lastEventId: row.last_event_id === null ? null : String(row.last_event_id),
    lastFiredAt: iso(row.last_fired_at),
    version: row.version,
    updatedAt: iso(row.updated_at),
  };
}

const bindingValuesSchema = z.strictObject({
  triage: z.string().trim().min(1).nullable().optional(),
  advisor: z.string().trim().min(1).nullable().optional(),
});

const putBindingsSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  bindings: z.unknown(),
});

export async function getFolderAutomationBindings(ctx: AutomationServiceContext, folderId: string) {
  const sql = ctx.sql;
  const [folder] = await sql<{ id: string; settings: Record<string, unknown> | null; version: number }[]>`
    SELECT id, settings, version FROM folders WHERE id = ${folderId}
  `;
  if (!folder) throw new HttpError(404, { detail: "Folder not found" });
  const parsed = folderAutomationBindingsSchema.safeParse(folder.settings?.automationBindings ?? {});
  return { folderId, bindings: parsed.success ? parsed.data : {}, version: folder.version };
}

export async function putFolderAutomationBindings(
  ctx: AutomationServiceContext,
  folderId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(putBindingsSchema, rawBody);
  const parsed = bindingValuesSchema.safeParse(body.bindings);
  if (!parsed.success) {
    throw new HttpError(422, { detail: "Invalid bindings", errors: zodIssues(parsed.error, "bindings") });
  }
  const bindings: Record<string, string> = {};
  for (const role of roles) {
    const value = parsed.data[role];
    if (value) bindings[role] = value;
  }
  const sql = ctx.sql;
  return sql.begin(async (tx) => {
    const [folder] = await tx<{ version: number }[]>`
      SELECT version FROM folders WHERE id = ${folderId} FOR UPDATE
    `;
    if (!folder) throw new HttpError(404, { detail: "Folder not found" });
    if (folder.version !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Folder version conflict" });
    }
    for (const role of roles) {
      const agentId = bindings[role];
      if (!agentId) continue;
      const [agent] = await tx`SELECT agent_id FROM agent_profiles WHERE agent_id = ${agentId}`;
      if (!agent) {
        throw new HttpError(422, {
          detail: "Invalid bindings",
          errors: [{ path: `bindings.${role}`, message: "Unknown agent" }],
        });
      }
    }
    const value = tx.json(bindings);
    const [updated] = await tx<{ version: number }[]>`
      UPDATE folders
      SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{automationBindings}', ${value}, true),
          version = version + 1, updated_at = NOW()
      WHERE id = ${folderId} AND version = ${body.expectedVersion}
      RETURNING version
    `;
    if (!updated) throw new HttpError(409, { detail: "Folder version conflict" });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.bindings.update",
      itemKind: "folder",
      itemId: folderId,
      itemVersion: updated.version,
      reason: roles.map((role) => `${role}:${bindings[role] ?? ""}`).join(","),
    });
    return { folderId, bindings, version: updated.version };
  });
}

const cardUnitQuerySchema = z.object({ unitKey: z.string().optional() });

function parseUnitKeyQuery(rawQuery: unknown): string {
  return normalizeUnitKey(parseOrThrow(cardUnitQuerySchema, rawQuery ?? {}).unitKey);
}

const serializeCardHead = (row: CardHeadRow) => ({
  cardId: row.card_id, unitKey: row.unit_key, headSha: row.head_sha, pushedSha: row.pushed_sha,
  worktreeId: row.worktree_id, observedAt: iso(row.observed_at), updatedAt: iso(row.updated_at),
});

const serializeCardVerdict = (row: CardReviewVerdictRow) => ({
  verdictId: row.verdict_id, cardId: row.card_id, unitKey: row.unit_key, headSha: row.head_sha,
  kind: row.kind, verdict: row.verdict, reviewerCardId: row.reviewer_card_id,
  reviewerSessionId: row.reviewer_session_id, backend: row.backend, findings: row.findings,
  recordedAt: iso(row.recorded_at),
});

export async function getCardAutomationState(
  ctx: AutomationServiceContext,
  cardId: string,
  rawQuery?: unknown,
) {
  const unit = parseUnitKeyQuery(rawQuery);
  const subjectKey = buildCardSubjectKey(cardId, unit);
  const sql = ctx.sql;
  const [card] = await sql<{ id: string }[]>`SELECT id FROM cards WHERE id = ${cardId}`;
  if (!card) throw new HttpError(404, { detail: "Card not found" });
  const states = await sql<StateRow[]>`
    SELECT * FROM automation_state WHERE subject_key = ${subjectKey} ORDER BY rule_id, trigger_id
  `;
  const [summary] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM automation_runs WHERE card_id = ${cardId} AND state = 'suppressed'
  `;
  const [latest] = await sql<{ run_id: string; rule_id: string; suppress_reason: string | null; created_at: Date }[]>`
    SELECT run_id, rule_id, suppress_reason, created_at
    FROM automation_runs
    WHERE card_id = ${cardId} AND state = 'suppressed'
    ORDER BY created_at DESC, run_id DESC
    LIMIT 1
  `;
  const allHeads = await listCardHeads(sql, cardId);
  const heads = unit === "" ? allHeads : allHeads.filter((head) => head.unit_key === unit);
  const verdicts = await listReviewVerdicts(sql, cardId, unit);
  const consecutiveFailsSincePass = await countConsecutiveReviewFailsSincePass(sql, cardId, unit);
  return {
    cardId,
    states: states.map(serializeState),
    suppressedRuns: {
      count: Number(summary?.count ?? 0),
      latest: latest
        ? {
            runId: latest.run_id,
            ruleId: latest.rule_id,
            suppressReason: latest.suppress_reason,
            createdAt: iso(latest.created_at),
          }
        : null,
    },
    heads: heads.map(serializeCardHead),
    reviewVerdicts: verdicts.map(serializeCardVerdict),
    consecutiveFailsSincePass,
  };
}

export async function resetCardAutomationState(
  ctx: AutomationServiceContext,
  cardId: string,
  rawQuery?: unknown,
) {
  const unit = parseUnitKeyQuery(rawQuery);
  const subjectKey = buildCardSubjectKey(cardId, unit);
  const sql = ctx.sql;
  return sql.begin(async (tx) => {
    const [card] = await tx<{ id: string; folder_id: string }[]>`
      SELECT id, folder_id FROM cards WHERE id = ${cardId} FOR UPDATE
    `;
    if (!card) throw new HttpError(404, { detail: "Card not found" });
    const event = await emitAutomationEventTx(tx, {
      sourceDedupeKey: `card.manual_reset:${subjectKey}:${randomUUID()}`,
      eventType: "card.manual_reset",
      subjectKind: "card",
      subjectId: cardId,
      folderId: card.folder_id,
      cardId,
      unitKey: unit === "" ? null : unit,
      actorKind: ctx.identity.agentSessionId ? "agent" : "user",
      actorId: ctx.identity.email,
      actorUserId: ctx.identity.userId,
      actorSessionId: ctx.identity.agentSessionId,
      payload: { source: "settings_reset" },
    });
    const states = await tx<StateRow[]>`
      UPDATE automation_state
      SET generation = generation + 1, attempts = '[]'::jsonb, data = '{}'::jsonb,
          next_run_at = NULL, pending_since = NULL, coalesced_fire_at = NULL, timer_due_at = NULL,
          version = version + 1, updated_at = NOW()
      WHERE subject_key = ${subjectKey}
      RETURNING *
    `;
    await recordAutomationAudit(tx, ctx, {
      action: "automation.card.reset",
      itemKind: "card",
      itemId: cardId,
      itemTitle: cardId,
      reason: unit === "" ? "manual reset" : `manual reset:${unit}`,
    });
    return {
      cardId,
      resetCount: states.length,
      eventUuid: event?.event_uuid ?? null,
      states: states.map(serializeState),
    };
  });
}

const putCardHeadSchema = z.strictObject({
  unitKey: z.string().optional(),
  headSha: z.string().trim().min(1),
  pushedSha: z.string().trim().min(1).nullable().optional(),
  worktreeId: z.string().trim().min(1).nullable().optional(),
});

export async function putCardAutomationHead(
  ctx: AutomationServiceContext,
  cardId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(putCardHeadSchema, rawBody);
  const sql = ctx.sql;
  return sql.begin(async (tx) => {
    const [card] = await tx<{ id: string }[]>`SELECT id FROM cards WHERE id = ${cardId} FOR UPDATE`;
    if (!card) throw new HttpError(404, { detail: "Card not found" });
    const head = await upsertCardHead(tx, {
      cardId,
      unitKey: body.unitKey,
      headSha: body.headSha,
      pushedSha: body.pushedSha,
      worktreeId: body.worktreeId,
    });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.card.head.update",
      itemKind: "card",
      itemId: cardId,
      itemTitle: cardId,
      reason: `head:${normalizeUnitKey(body.unitKey)}:${body.headSha}`,
    });
    return { cardId, head: serializeCardHead(head) };
  });
}

export async function listCardReviewVerdicts(
  ctx: AutomationServiceContext,
  cardId: string,
  rawQuery?: unknown,
) {
  const unit = parseUnitKeyQuery(rawQuery);
  const sql = ctx.sql;
  const [card] = await sql<{ id: string }[]>`SELECT id FROM cards WHERE id = ${cardId}`;
  if (!card) throw new HttpError(404, { detail: "Card not found" });
  const verdicts = await listReviewVerdicts(sql, cardId, unit);
  const consecutiveFailsSincePass = await countConsecutiveReviewFailsSincePass(sql, cardId, unit);
  return {
    cardId,
    unitKey: unit,
    verdicts: verdicts.map(serializeCardVerdict),
    consecutiveFailsSincePass,
  };
}
