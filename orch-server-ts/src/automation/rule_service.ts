import { randomUUID } from "node:crypto";
import { z } from "zod";
import { presets, validateRuleDefinition } from "./catalog.js";
import { buildLibrarian, buildThreeFailures } from "./presets.js";
import { createRevision, createRule, updateRule } from "./repository.js";
import {
  HttpError,
  invalid,
  iso,
  parseOrThrow,
  recordAutomationAudit,
  serializeRevision,
  serializeRule,
  zodIssues,
  type AutomationServiceContext,
  type LastFailedRun,
} from "./service.js";
import type { RevisionRow, RuleDefinition, RuleRow, Sql } from "./types.js";

const threeFailuresParameterSchema = z.strictObject({
  threshold: z.number().int().positive().optional(),
  windowDays: z.number().int().positive().optional(),
  cooldownSeconds: z.number().int().nonnegative().optional(),
  maxPerDay: z.number().int().positive().optional(),
});

const librarianParameterSchema = z.strictObject({
  intervalDays: z.number().int().positive().optional(),
  extraCooldownSeconds: z.number().int().nonnegative().optional(),
  cardLimit: z.number().int().positive().optional(),
  mode: z.enum(["live", "shadow"]).optional(),
});

type PresetInput =
  | { id: "three-failures@1"; parameters?: z.infer<typeof threeFailuresParameterSchema> }
  | { id: "librarian@1"; parameters?: z.infer<typeof librarianParameterSchema> };

function invalidPresetParameters(error: z.ZodError, prefix: string): HttpError {
  return new HttpError(422, { detail: "Invalid preset parameters", errors: zodIssues(error, prefix) });
}

function parsePreset(value: unknown, prefix = "preset"): PresetInput {
  if (typeof value === "string") {
    if ((presets as readonly string[]).includes(value)) return { id: value as PresetInput["id"] };
    throw invalid("Invalid preset", prefix, "Unknown preset");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid("Invalid preset", prefix, "Unknown preset");
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "id" && key !== "parameters")) {
    throw invalid("Invalid preset", prefix, "Unknown preset field");
  }
  if (record.id !== "three-failures@1" && record.id !== "librarian@1") {
    throw invalid("Invalid preset", `${prefix}.id`, "Unknown preset");
  }
  if (record.parameters === undefined) return { id: record.id };
  if (record.id === "librarian@1") {
    const parsed = librarianParameterSchema.safeParse(record.parameters);
    if (!parsed.success) throw invalidPresetParameters(parsed.error, `${prefix}.parameters`);
    return { id: "librarian@1", parameters: parsed.data };
  }
  const parsed = threeFailuresParameterSchema.safeParse(record.parameters);
  if (!parsed.success) throw invalidPresetParameters(parsed.error, `${prefix}.parameters`);
  return { id: "three-failures@1", parameters: parsed.data };
}

function parseDefinition(value: unknown, prefix = "definition"): RuleDefinition {
  const parsed = validateRuleDefinition(value);
  if (!parsed.success) {
    throw new HttpError(422, { detail: "Invalid rule definition", errors: zodIssues(parsed.error, prefix) });
  }
  return parsed.data;
}

function presetDefinition(preset: PresetInput): RuleDefinition {
  return preset.id === "librarian@1"
    ? buildLibrarian(preset.parameters)
    : buildThreeFailures(preset.parameters);
}

const createRuleSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  scopeKind: z.enum(["system", "folder"]).optional(),
  folderId: z.string().trim().min(1).optional(),
  inheritToChildren: z.boolean().optional(),
  preset: z.unknown().optional(),
  definition: z.unknown().optional(),
  enabled: z.boolean().optional(),
});

const updateRuleSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  definition: z.unknown().optional(),
  preset: z.unknown().optional(),
  reason: z.string().max(1000).optional(),
});

const versionedRuleRequestSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

const stateSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  enabled: z.boolean().optional(),
  resetHealth: z.literal(true).optional(),
});

const listQuerySchema = z.object({
  folderId: z.string().trim().min(1).optional(),
  includeArchived: z.enum(["true", "false"]).optional(),
});

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function mapRuleWriteError(error: unknown): unknown {
  if (error instanceof HttpError) return error;
  if (errorCode(error) === "23505") {
    return new HttpError(409, { detail: "A rule for this preset already exists in this scope" });
  }
  if (error instanceof Error && error.message === "rule version conflict or invalid revision") {
    return new HttpError(409, { detail: "Rule version conflict" });
  }
  return error;
}

async function lockRule(tx: Sql, ruleId: string): Promise<RuleRow> {
  const [rule] = await tx<RuleRow[]>`SELECT * FROM automation_rules WHERE rule_id = ${ruleId} FOR UPDATE`;
  if (!rule) throw new HttpError(404, { detail: "Rule not found" });
  return rule;
}

async function loadRevision(sql: Sql, revisionId: string | null): Promise<RevisionRow | null> {
  if (!revisionId) return null;
  const [revision] = await sql<RevisionRow[]>`
    SELECT * FROM automation_revisions WHERE revision_id = ${revisionId}
  `;
  return revision ?? null;
}

async function lastFailedRunMap(sql: Sql, ruleIds: string[]): Promise<Map<string, LastFailedRun>> {
  if (ruleIds.length === 0) return new Map();
  const rows = await sql<{ rule_id: string; run_id: string; finished_at: Date | null; error: string | null }[]>`
    SELECT DISTINCT ON (rule_id) rule_id, run_id, finished_at, error
    FROM automation_runs
    WHERE rule_id = ANY(${sql.array(ruleIds)}::text[]) AND state = 'failed'
    ORDER BY rule_id, COALESCE(finished_at, updated_at) DESC, run_id DESC
  `;
  return new Map(rows.map((row) => [row.rule_id, {
    runId: row.run_id,
    finishedAt: iso(row.finished_at),
    error: row.error,
  }]));
}

async function assertFolderExists(sql: Sql, folderId: string): Promise<void> {
  const [folder] = await sql`SELECT 1 FROM folders WHERE id = ${folderId}`;
  if (!folder) throw invalid("Invalid rule scope", "folderId", "Folder not found");
}

function resolveScope(body: z.infer<typeof createRuleSchema>) {
  const scopeKind = body.scopeKind ?? "system";
  if (scopeKind === "folder") {
    if (!body.folderId) throw invalid("Invalid rule scope", "folderId", "folderId is required for folder scope");
    return { scopeKind, folderId: body.folderId } as const;
  }
  if (body.folderId !== undefined) {
    throw invalid("Invalid rule scope", "folderId", "folderId is only allowed for folder scope");
  }
  return { scopeKind } as const;
}

export async function listAutomationRules(ctx: AutomationServiceContext, rawQuery: unknown) {
  const query = parseOrThrow(listQuerySchema, rawQuery);
  const sql = ctx.sql;
  const includeArchived = query.includeArchived === "true";
  const rows = query.folderId
    ? await sql<RuleRow[]>`
        SELECT * FROM automation_rules
        WHERE folder_id = ${query.folderId} AND (${includeArchived} OR archived_at IS NULL)
        ORDER BY created_at DESC, rule_id DESC
      `
    : await sql<RuleRow[]>`
        SELECT * FROM automation_rules
        WHERE ${includeArchived} OR archived_at IS NULL
        ORDER BY created_at DESC, rule_id DESC
      `;
  const revisionIds = rows
    .map((row) => row.active_revision_id)
    .filter((id): id is string => id !== null);
  const revisions = revisionIds.length === 0
    ? []
    : await sql<RevisionRow[]>`
        SELECT * FROM automation_revisions WHERE revision_id = ANY(${sql.array(revisionIds)}::text[])
      `;
  const revisionMap = new Map(revisions.map((revision) => [revision.revision_id, revision]));
  const failed = await lastFailedRunMap(sql, rows.map((row) => row.rule_id));
  return {
    rules: rows.map((row) => serializeRule(
      row,
      row.active_revision_id ? revisionMap.get(row.active_revision_id) ?? null : null,
      failed.get(row.rule_id) ?? null,
    )),
  };
}

export async function getAutomationRule(ctx: AutomationServiceContext, ruleId: string) {
  const sql = ctx.sql;
  const [row] = await sql<RuleRow[]>`SELECT * FROM automation_rules WHERE rule_id = ${ruleId}`;
  if (!row) throw new HttpError(404, { detail: "Rule not found" });
  const revision = await loadRevision(sql, row.active_revision_id);
  const failed = await lastFailedRunMap(sql, [ruleId]);
  return { rule: serializeRule(row, revision, failed.get(ruleId) ?? null) };
}

export async function createAutomationRule(ctx: AutomationServiceContext, rawBody: unknown) {
  const body = parseOrThrow(createRuleSchema, rawBody);
  const { scopeKind, folderId } = resolveScope(body);
  const preset = body.preset !== undefined ? parsePreset(body.preset) : undefined;
  if (preset && body.definition !== undefined) {
    throw invalid("Invalid rule definition", "definition", "Provide either preset or definition, not both");
  }
  if (!preset && body.definition === undefined) {
    throw invalid("Invalid rule definition", "definition", "definition or preset is required");
  }
  const definition = parseDefinition(preset ? presetDefinition(preset) : body.definition);
  const ruleId = randomUUID();
  const revisionId = randomUUID();
  const sql = ctx.sql;
  const created = await sql.begin(async (tx) => {
    if (scopeKind === "folder" && folderId) await assertFolderExists(tx, folderId);
    await createRule(tx, {
      ruleId,
      name: body.name,
      description: body.description,
      scopeKind,
      scopeTargetId: folderId,
      inheritToChildren: body.inheritToChildren,
      ownerKind: scopeKind === "folder" ? "user" : "system",
      ownerId: scopeKind === "folder" ? (ctx.identity.userId ?? ctx.identity.email) : undefined,
      presetId: preset?.id,
      presetVersion: preset ? 1 : undefined,
      presetMode: preset ? "managed" : "customized",
      createdByUserId: ctx.identity.userId,
    });
    const revision = await createRevision(tx, {
      ruleId,
      revisionId,
      revisionNo: 1,
      status: "approved",
      definition,
      authoredByKind: ctx.identity.agentSessionId ? "agent" : "user",
      authoredByUserId: ctx.identity.userId,
      authoredBySessionId: ctx.identity.agentSessionId,
      approvedByUserId: ctx.identity.userId,
    });
    const [rule] = await tx<RuleRow[]>`
      UPDATE automation_rules
      SET active_revision_id = ${revision.revision_id}, enabled = ${body.enabled ?? false}, updated_at = NOW()
      WHERE rule_id = ${ruleId}
      RETURNING *
    `;
    if (!rule) throw new Error("rule creation failed");
    await recordAutomationAudit(tx, ctx, {
      action: "automation.rule.create",
      itemKind: "automation_rule",
      itemId: ruleId,
      itemTitle: rule.name,
      itemVersion: rule.version,
      reason: preset ? `preset:${preset.id}` : undefined,
    });
    return { rule, revision };
  }).catch((error: unknown) => {
    throw mapRuleWriteError(error);
  });
  return { rule: serializeRule(created.rule, created.revision, null) };
}

export async function updateAutomationRule(ctx: AutomationServiceContext, ruleId: string, rawBody: unknown) {
  const body = parseOrThrow(updateRuleSchema, rawBody);
  const preset = body.preset !== undefined ? parsePreset(body.preset) : undefined;
  if (preset && body.definition !== undefined) {
    throw invalid("Invalid rule definition", "definition", "Provide either preset or definition, not both");
  }
  const sql = ctx.sql;
  const result = await sql.begin(async (tx) => {
    const existing = await lockRule(tx, ruleId);
    if (existing.version !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Rule version conflict" });
    }
    const baseRevision = await loadRevision(tx, existing.active_revision_id);
    const definition = preset
      ? parseDefinition(presetDefinition(preset))
      : body.definition !== undefined
        ? parseDefinition(body.definition)
        : baseRevision?.definition;
    if (!definition) throw invalid("Invalid rule definition", "definition", "No active definition to copy");
    const [next] = await tx<{ next: number }[]>`
      SELECT COALESCE(MAX(revision_no), 0) + 1 AS next FROM automation_revisions WHERE rule_id = ${ruleId}
    `;
    const revision = await createRevision(tx, {
      ruleId,
      revisionId: randomUUID(),
      revisionNo: Number(next?.next ?? 1),
      baseRevisionId: existing.active_revision_id ?? undefined,
      status: "approved",
      definition,
      authoredByKind: ctx.identity.agentSessionId ? "agent" : "user",
      authoredByUserId: ctx.identity.userId,
      authoredBySessionId: ctx.identity.agentSessionId,
      approvedByUserId: ctx.identity.userId,
      reason: body.reason,
    });
    const rule = await updateRule(tx, ruleId, body.expectedVersion, {
      name: body.name,
      description: body.description,
      activeRevisionId: revision.revision_id,
    });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.rule.update",
      itemKind: "automation_rule",
      itemId: ruleId,
      itemTitle: rule.name,
      itemVersion: rule.version,
      reason: body.reason,
    });
    return { rule, revision };
  }).catch((error: unknown) => {
    throw mapRuleWriteError(error);
  });
  const failed = await lastFailedRunMap(sql, [ruleId]);
  return { rule: serializeRule(result.rule, result.revision, failed.get(ruleId) ?? null) };
}

export async function archiveAutomationRule(ctx: AutomationServiceContext, ruleId: string, rawBody: unknown) {
  const body = parseOrThrow(versionedRuleRequestSchema, rawBody);
  const sql = ctx.sql;
  const rule = await sql.begin(async (tx) => {
    const existing = await lockRule(tx, ruleId);
    if (existing.version !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Rule version conflict" });
    }
    const updated = await updateRule(tx, ruleId, body.expectedVersion, { archived: true });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.rule.archive",
      itemKind: "automation_rule",
      itemId: ruleId,
      itemTitle: updated.name,
      itemVersion: updated.version,
    });
    return updated;
  }).catch((error: unknown) => {
    throw mapRuleWriteError(error);
  });
  const revision = await loadRevision(sql, rule.active_revision_id);
  const failed = await lastFailedRunMap(sql, [ruleId]);
  return { rule: serializeRule(rule, revision, failed.get(ruleId) ?? null) };
}

export async function updateAutomationRuleState(ctx: AutomationServiceContext, ruleId: string, rawBody: unknown) {
  const body = parseOrThrow(stateSchema, rawBody);
  if (body.enabled === undefined && body.resetHealth === undefined) {
    throw invalid("Invalid state change", "enabled", "enabled or resetHealth is required");
  }
  const sql = ctx.sql;
  const rule = await sql.begin(async (tx) => {
    const existing = await lockRule(tx, ruleId);
    if (existing.version !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Rule version conflict" });
    }
    const patch: Parameters<typeof updateRule>[3] = {};
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    if (body.resetHealth) {
      patch.healthState = "healthy";
      patch.consecutiveFailures = 0;
      patch.lastError = null;
      patch.trippedAt = null;
    }
    const updated = await updateRule(tx, ruleId, body.expectedVersion, patch);
    if (body.enabled !== undefined) {
      await recordAutomationAudit(tx, ctx, {
        action: "automation.rule.state",
        itemKind: "automation_rule",
        itemId: ruleId,
        itemTitle: updated.name,
        itemVersion: updated.version,
        reason: `enabled:${body.enabled}`,
      });
    }
    if (body.resetHealth) {
      await recordAutomationAudit(tx, ctx, {
        action: "automation.rule.reset_health",
        itemKind: "automation_rule",
        itemId: ruleId,
        itemTitle: updated.name,
        itemVersion: updated.version,
        reason: "circuit reset",
      });
    }
    return updated;
  }).catch((error: unknown) => {
    throw mapRuleWriteError(error);
  });
  const revision = await loadRevision(sql, rule.active_revision_id);
  const failed = await lastFailedRunMap(sql, [ruleId]);
  return { rule: serializeRule(rule, revision, failed.get(ruleId) ?? null) };
}

export async function listAutomationRevisions(ctx: AutomationServiceContext, ruleId: string) {
  const sql = ctx.sql;
  const [rule] = await sql<RuleRow[]>`SELECT * FROM automation_rules WHERE rule_id = ${ruleId}`;
  if (!rule) throw new HttpError(404, { detail: "Rule not found" });
  const revisions = await sql<RevisionRow[]>`
    SELECT * FROM automation_revisions WHERE rule_id = ${ruleId} ORDER BY revision_no DESC
  `;
  return { activeRevisionId: rule.active_revision_id, revisions: revisions.map(serializeRevision) };
}

export async function activateAutomationRevision(
  ctx: AutomationServiceContext,
  ruleId: string,
  revisionId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(versionedRuleRequestSchema, rawBody);
  const sql = ctx.sql;
  const result = await sql.begin(async (tx) => {
    const existing = await lockRule(tx, ruleId);
    if (existing.version !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Rule version conflict" });
    }
    const [revision] = await tx<RevisionRow[]>`
      SELECT * FROM automation_revisions WHERE rule_id = ${ruleId} AND revision_id = ${revisionId}
    `;
    if (!revision) throw new HttpError(404, { detail: "Revision not found" });
    if (revision.status !== "approved") {
      throw invalid("Invalid revision", "revisionId", "Only approved revisions can be activated");
    }
    const rule = await updateRule(tx, ruleId, body.expectedVersion, { activeRevisionId: revisionId });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.rule.revision.activate",
      itemKind: "automation_rule",
      itemId: ruleId,
      itemTitle: rule.name,
      itemVersion: rule.version,
      reason: `revision:${revisionId}`,
    });
    return { rule, revision };
  }).catch((error: unknown) => {
    throw mapRuleWriteError(error);
  });
  const failed = await lastFailedRunMap(sql, [ruleId]);
  return { rule: serializeRule(result.rule, result.revision, failed.get(ruleId) ?? null) };
}

export function validateAutomationRuleDefinition(rawBody: unknown) {
  const target = typeof rawBody === "object" && rawBody !== null && "definition" in rawBody
    ? (rawBody as { definition: unknown }).definition
    : rawBody;
  const parsed = validateRuleDefinition(target);
  return parsed.success ? { valid: true, errors: [] } : { valid: false, errors: zodIssues(parsed.error) };
}
