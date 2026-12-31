import { randomUUID } from "node:crypto";
import { z } from "zod";
import { canReplay } from "./lineage.js";
import { countActiveRulesByPlane, createRun } from "./repository.js";
import { readSettings, updateSettings } from "./settings.js";
import { resolveSessionTurnAutomationContext } from "./turn_context.js";
import {
  HttpError,
  iso,
  parseOrThrow,
  recordAutomationAudit,
  type AutomationServiceContext,
} from "./service.js";
import {
  automationContextSchema,
  type AutomationContext,
  type AutomationSettings,
  type RunRow,
} from "./types.js";

const runStates = [
  "queued",
  "running",
  "accepted",
  "completed",
  "failed",
  "unknown",
  "suppressed",
  "permission_revoked",
  "superseded",
] as const;

const runsQuerySchema = z.object({
  folderId: z.string().trim().min(1).optional(),
  ruleId: z.string().trim().min(1).optional(),
  cardId: z.string().trim().min(1).optional(),
  unitKey: z.string().trim().min(1).optional(),
  suppressReason: z.string().trim().min(1).optional(),
  state: z.enum(runStates).optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const defaultSettings: AutomationSettings = {
  killSwitch: { global: false, folders: [] },
  maxHop: 3,
  globalMaxPerDay: 500,
};

function serializeRun(row: RunRow) {
  return {
    runId: row.run_id,
    ruleId: row.rule_id,
    revisionId: row.revision_id,
    triggerId: row.trigger_id,
    eventId: row.event_id === null ? null : String(row.event_id),
    dedupeKey: row.dedupe_key,
    folderId: row.folder_id,
    cardId: row.card_id,
    unitKey: row.unit_key,
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    subjectKey: row.subject_key,
    generation: String(row.generation),
    state: row.state,
    suppressReason: row.suppress_reason,
    error: row.error,
    attempts: row.attempts,
    executeAfter: iso(row.execute_after),
    completedStepIndex: row.completed_step_index,
    inputSnapshot: row.input_snapshot,
    resultRef: row.result_ref,
    replayOfRunId: row.replay_of_run_id,
    supersededByRunId: row.superseded_by_run_id,
    executionPrincipal: row.execution_principal,
    rootEventId: row.root_event_id,
    hop: row.hop,
    ruleLineage: row.rule_lineage,
    createdAt: iso(row.created_at),
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
    updatedAt: iso(row.updated_at),
  };
}

function parseContext(value: unknown): AutomationContext | null {
  if (value === null || value === undefined) return null;
  const parsed = automationContextSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function listAutomationRuns(ctx: AutomationServiceContext, rawQuery: unknown) {
  const query = parseOrThrow(runsQuerySchema, rawQuery);
  const sql = ctx.sql;
  if (query.cursor) {
    const [cursor] = await sql`SELECT 1 FROM automation_runs WHERE run_id = ${query.cursor}`;
    if (!cursor) throw new HttpError(422, { detail: "Unknown cursor" });
  }
  const limit = query.limit ?? 50;
  const rows = await sql<RunRow[]>`
    SELECT * FROM automation_runs
    WHERE (${query.folderId ?? null}::text IS NULL OR folder_id = ${query.folderId ?? null})
      AND (${query.ruleId ?? null}::text IS NULL OR rule_id = ${query.ruleId ?? null})
      AND (${query.cardId ?? null}::text IS NULL OR card_id = ${query.cardId ?? null})
      AND (${query.unitKey ?? null}::text IS NULL OR unit_key = ${query.unitKey ?? null})
      AND (${query.suppressReason ?? null}::text IS NULL OR suppress_reason = ${query.suppressReason ?? null})
      AND (${query.state ?? null}::text IS NULL OR state = ${query.state ?? null})
      AND (${query.cursor ?? null}::text IS NULL OR (created_at, run_id) < (
        SELECT created_at, run_id FROM automation_runs WHERE run_id = ${query.cursor ?? null}
      ))
    ORDER BY created_at DESC, run_id DESC
    LIMIT ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? page[page.length - 1]!.run_id : null;
  return { runs: page.map(serializeRun), nextCursor };
}

export async function getAutomationRun(ctx: AutomationServiceContext, runId: string) {
  const sql = ctx.sql;
  const [run] = await sql<RunRow[]>`SELECT * FROM automation_runs WHERE run_id = ${runId}`;
  if (!run) throw new HttpError(404, { detail: "Run not found" });
  return { run: serializeRun(run) };
}

const shadowComparisonsQuerySchema = z.object({
  ruleId: z.string().trim().min(1).optional(),
  matched: z.enum(["true", "false", "null"]).optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

function serializeShadowComparison(row: RunRow) {
  const ref = row.result_ref && typeof row.result_ref === "object" && !Array.isArray(row.result_ref)
    ? (row.result_ref as Record<string, unknown>)
    : {};
  return {
    runId: row.run_id,
    ruleId: row.rule_id,
    revisionId: row.revision_id,
    triggerId: row.trigger_id,
    folderId: row.folder_id,
    cardId: row.card_id,
    unitKey: row.unit_key,
    createdAt: iso(row.created_at),
    mode: typeof ref.mode === "string" ? ref.mode : "shadow",
    presetId: typeof ref.presetId === "string" ? ref.presetId : null,
    matched: ref.matched === true ? true : ref.matched === false ? false : null,
    mismatchFields: Array.isArray(ref.mismatchFields) ? ref.mismatchFields : [],
    sideEffectsExecuted: typeof ref.sideEffectsExecuted === "boolean" ? ref.sideEffectsExecuted : null,
    evaluatedAt: typeof ref.evaluatedAt === "string" ? ref.evaluatedAt : null,
    automationDecision: ref.automationDecision ?? null,
    legacyDecision: ref.legacyDecision ?? null,
  };
}

export async function listShadowComparisons(ctx: AutomationServiceContext, rawQuery: unknown) {
  const query = parseOrThrow(shadowComparisonsQuerySchema, rawQuery);
  const sql = ctx.sql;
  const ruleId = query.ruleId ?? null;
  const matched = query.matched ?? null;
  const cursor = query.cursor ?? null;
  if (cursor) {
    const [found] = await sql`SELECT 1 FROM automation_runs WHERE run_id = ${cursor}`;
    if (!found) throw new HttpError(422, { detail: "Unknown cursor" });
  }
  const limit = query.limit ?? 50;
  const matchedPredicate = sql`
    (${matched}::text IS NULL
      OR (${matched}::text = 'true' AND result_ref->>'matched' = 'true')
      OR (${matched}::text = 'false' AND result_ref->>'matched' = 'false')
      OR (${matched}::text = 'null' AND (result_ref->>'matched' IS NULL OR result_ref->>'matched' NOT IN ('true', 'false'))))
  `;
  const [summary] = await sql<{ total: number; matched: number; mismatched: number; uncompared: number }[]>`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE result_ref->>'matched' = 'true')::int AS matched,
      COUNT(*) FILTER (WHERE result_ref->>'matched' = 'false')::int AS mismatched,
      COUNT(*) FILTER (WHERE result_ref->>'matched' IS NULL OR result_ref->>'matched' NOT IN ('true', 'false'))::int AS uncompared
    FROM automation_runs
    WHERE state = 'suppressed' AND suppress_reason = 'shadow'
      AND (${ruleId}::text IS NULL OR rule_id = ${ruleId}::text)
      AND ${matchedPredicate}
  `;
  const rows = await sql<RunRow[]>`
    SELECT * FROM automation_runs
    WHERE state = 'suppressed' AND suppress_reason = 'shadow'
      AND (${ruleId}::text IS NULL OR rule_id = ${ruleId}::text)
      AND ${matchedPredicate}
      AND (${cursor}::text IS NULL OR (created_at, run_id) < (
        SELECT created_at, run_id FROM automation_runs WHERE run_id = ${cursor}::text
      ))
    ORDER BY created_at DESC, run_id DESC
    LIMIT ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    summary: {
      total: Number(summary?.total ?? 0),
      matched: Number(summary?.matched ?? 0),
      mismatched: Number(summary?.mismatched ?? 0),
      uncompared: Number(summary?.uncompared ?? 0),
    },
    comparisons: page.map(serializeShadowComparison),
    nextCursor: hasMore ? page[page.length - 1]!.run_id : null,
  };
}

export async function replayAutomationRun(ctx: AutomationServiceContext, runId: string) {
  const sql = ctx.sql;
  return sql.begin(async (tx) => {
    const [run] = await tx<RunRow[]>`SELECT * FROM automation_runs WHERE run_id = ${runId} FOR UPDATE`;
    if (!run) throw new HttpError(404, { detail: "Run not found" });
    const callerSessionId = ctx.identity.agentSessionId;
    if (callerSessionId && await resolveSessionTurnAutomationContext(tx, callerSessionId)) {
      throw new HttpError(403, { detail: "Cannot replay a run from an active automation turn" });
    }
    const resultRef = run.result_ref && typeof run.result_ref === "object" && !Array.isArray(run.result_ref)
      ? (run.result_ref as Record<string, unknown>)
      : null;
    if (run.suppress_reason === "shadow" || resultRef?.mode === "shadow") {
      throw new HttpError(422, { detail: "Cannot replay a shadow run" });
    }
    const targetCardId = run.card_id ?? (run.subject_kind === "card" ? run.subject_id : null);
    const targetCardRows = targetCardId
      ? await tx<{
          id: string;
          assignee_session_id: string | null;
          review_session_id: string | null;
          automation_context: unknown;
        }[]>`
          SELECT id, assignee_session_id, review_session_id, automation_context
          FROM cards WHERE id = ${targetCardId}
        `
      : [];
    const targetCard = targetCardRows[0];
    if (
      callerSessionId &&
      targetCard &&
      (targetCard.assignee_session_id === callerSessionId || targetCard.review_session_id === callerSessionId)
    ) {
      throw new HttpError(403, { detail: "Cannot replay a run within the same lineage" });
    }
    let callerContext: AutomationContext | null = null;
    if (callerSessionId) {
      const [callerCard] = await tx<{ automation_context: unknown }[]>`
        SELECT automation_context FROM cards
        WHERE assignee_session_id = ${callerSessionId} OR review_session_id = ${callerSessionId}
        ORDER BY updated_at DESC LIMIT 1
      `;
      callerContext = parseContext(callerCard?.automation_context);
    }
    if (!canReplay(callerContext, run.root_event_id, parseContext(targetCard?.automation_context))) {
      throw new HttpError(403, { detail: "Cannot replay a run within the same lineage" });
    }
    const newRunId = randomUUID();
    const replay = await createRun(tx, {
      runId: newRunId,
      ruleId: run.rule_id,
      revisionId: run.revision_id,
      triggerId: run.trigger_id,
      dedupeKey: `replay:${run.run_id}:${newRunId}`,
      folderId: run.folder_id ?? undefined,
      cardId: run.card_id ?? undefined,
      unitKey: run.unit_key ?? undefined,
      subjectKind: run.subject_kind,
      subjectId: run.subject_id,
      subjectKey: run.subject_key,
      generation: Number(run.generation),
      state: "queued",
      replayOfRunId: run.run_id,
      executionPrincipal: run.execution_principal as Record<string, string>,
      inputSnapshot: run.input_snapshot,
      rootEventId: randomUUID(),
      hop: 0,
      ruleLineage: [],
    });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.run.replay",
      itemKind: "automation_run",
      itemId: replay.run_id,
      itemTitle: run.rule_id,
      reason: `replay_of:${run.run_id}`,
    });
    return { runId: replay.run_id, replayOfRunId: run.run_id };
  });
}

const killSwitchQuerySchema = z.object({
  folderId: z.string().trim().min(1).optional(),
});

const killSwitchUpdateSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  stopped: z.boolean(),
  folderId: z.string().trim().min(1).optional(),
  reason: z.string().max(500).optional(),
});

function killSwitchView(
  version: number,
  value: AutomationSettings,
  folderId?: string,
  counts: { guard: number; automation: number } = { guard: 0, automation: 0 },
) {
  const { global, folders, folderEntries } = value.killSwitch;
  const entries = folderEntries ?? {};
  const view: Record<string, unknown> = {
    version,
    global,
    folders,
    folderEntries: entries,
    guardProtectedCount: counts.guard,
    automationPausedCount: counts.automation,
    guardUnaffected: true,
  };
  if (folderId) {
    const entry = entries[folderId] ?? null;
    view.folderId = folderId;
    view.folderEntry = entry;
    view.stopped = global || folders.includes(folderId) || entry?.stopped === true;
  }
  return view;
}

export async function getAutomationKillSwitch(ctx: AutomationServiceContext, rawQuery: unknown) {
  const query = parseOrThrow(killSwitchQuerySchema, rawQuery);
  const sql = ctx.sql;
  const current = await readSettings(sql);
  const counts = await countActiveRulesByPlane(sql, query.folderId ?? null);
  return killSwitchView(
    current?.version ?? 0,
    current?.value ?? defaultSettings,
    query.folderId,
    counts,
  );
}

export async function updateAutomationKillSwitch(ctx: AutomationServiceContext, rawBody: unknown) {
  const body = parseOrThrow(killSwitchUpdateSchema, rawBody);
  const sql = ctx.sql;
  const result = await sql.begin(async (tx) => {
    const current = await readSettings(tx);
    if ((current?.version ?? 0) !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Automation settings changed. Reload before saving." });
    }
    const value = current?.value ?? defaultSettings;
    const { global, folders, folderEntries } = value.killSwitch;
    const entries = { ...(folderEntries ?? {}) };
    const nextFolders = [...folders];
    let nextGlobal = global;
    if (body.folderId) {
      entries[body.folderId] = {
        stopped: body.stopped,
        updatedBy: ctx.identity.email,
        updatedAt: new Date().toISOString(),
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
      };
      const index = nextFolders.indexOf(body.folderId);
      if (body.stopped && index === -1) nextFolders.push(body.folderId);
      if (!body.stopped && index !== -1) nextFolders.splice(index, 1);
    } else {
      nextGlobal = body.stopped;
    }
    const updatedValue: AutomationSettings = {
      ...value,
      killSwitch: { global: nextGlobal, folders: nextFolders, folderEntries: entries },
    };
    const version = await updateSettings(tx, body.expectedVersion, updatedValue, ctx.identity.email);
    await recordAutomationAudit(tx, ctx, {
      action: "automation.kill_switch.update",
      itemKind: "automation_kill_switch",
      itemId: body.folderId ?? "global",
      itemVersion: version,
      reason: body.reason,
    });
    return { version, value: updatedValue };
  }).catch((error: unknown) => {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error && error.message === "automation settings version conflict") {
      throw new HttpError(409, { detail: "Automation settings changed. Reload before saving." });
    }
    throw error;
  });
  const counts = await countActiveRulesByPlane(sql, body.folderId ?? null);
  return killSwitchView(result.version, result.value, body.folderId, counts);
}
