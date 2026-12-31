import { randomUUID } from "node:crypto";
import { z } from "zod";
import { allPresets, validateRuleDefinition } from "./catalog.js";
import {
  buildLibrarian,
  buildNodeResourceCpuAlert,
  buildNodeResourceDiskAlert,
  buildNodeResourceLowLoad,
  buildNodeResourceMemoryAlert,
  buildNodeResourceRecovered,
  buildPublishGate,
  buildRequireReviewPass,
  buildSpawnPublishCard,
  buildThreeFailures,
} from "./presets.js";
import { createRevision, loadRevision, lockRule, updateRule } from "./repository.js";
import { invalidateNodeResourceTriggerCache } from "./node_resource_evaluator.js";
import {
  HttpError,
  invalid,
  lastFailedRunMap,
  parseOrThrow,
  recordAutomationAudit,
  requireHumanApproval,
  serializeRevision,
  serializeRule,
  zodIssues,
  type AutomationServiceContext,
  type RuleProposalSummary,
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

const phase2ParameterSchema = z.strictObject({
  cooldownSeconds: z.number().int().nonnegative().optional(),
  maxPerDay: z.number().int().positive().optional(),
});

type PresetId = (typeof allPresets)[number];
type ThreeFailuresParameters = z.infer<typeof threeFailuresParameterSchema>;
type LibrarianParameters = z.infer<typeof librarianParameterSchema>;
type Phase2Parameters = z.infer<typeof phase2ParameterSchema>;

export type PresetInput =
  | { id: "three-failures@1"; parameters?: ThreeFailuresParameters }
  | { id: "librarian@1"; parameters?: LibrarianParameters }
  | { id: "require-review-pass@1" | "publish-gate@1" | "spawn-publish-card@1"; parameters?: Phase2Parameters }
  | {
    id:
      | "node-resource-cpu-alert@1"
      | "node-resource-memory-alert@1"
      | "node-resource-disk-alert@1"
      | "node-resource-recovered@1"
      | "node-resource-low-load@1";
    parameters?: Phase2Parameters;
  };

function invalidPresetParameters(error: z.ZodError, prefix: string): HttpError {
  return new HttpError(422, { detail: "Invalid preset parameters", errors: zodIssues(error, prefix) });
}

function presetWithoutParameters(id: PresetId): PresetInput {
  switch (id) {
    case "three-failures@1": return { id };
    case "librarian@1": return { id };
    case "require-review-pass@1": return { id };
    case "publish-gate@1": return { id };
    case "spawn-publish-card@1": return { id };
    case "node-resource-cpu-alert@1": return { id };
    case "node-resource-memory-alert@1": return { id };
    case "node-resource-disk-alert@1": return { id };
    case "node-resource-recovered@1": return { id };
    case "node-resource-low-load@1": return { id };
  }
}

export function parsePreset(value: unknown, prefix = "preset"): PresetInput {
  if (typeof value === "string") {
    if (!(allPresets as readonly string[]).includes(value)) {
      throw invalid("Invalid preset", prefix, "Unknown preset");
    }
    return presetWithoutParameters(value as PresetId);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid("Invalid preset", prefix, "Unknown preset");
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "id" && key !== "parameters")) {
    throw invalid("Invalid preset", prefix, "Unknown preset field");
  }
  if (typeof record.id !== "string" || !(allPresets as readonly string[]).includes(record.id)) {
    throw invalid("Invalid preset", `${prefix}.id`, "Unknown preset");
  }
  const id = record.id as PresetId;
  if (record.parameters === undefined) return presetWithoutParameters(id);
  if (id === "librarian@1") {
    const parsed = librarianParameterSchema.safeParse(record.parameters);
    if (!parsed.success) throw invalidPresetParameters(parsed.error, `${prefix}.parameters`);
    return { id: "librarian@1", parameters: parsed.data };
  }
  if (id === "three-failures@1") {
    const parsed = threeFailuresParameterSchema.safeParse(record.parameters);
    if (!parsed.success) throw invalidPresetParameters(parsed.error, `${prefix}.parameters`);
    return { id: "three-failures@1", parameters: parsed.data };
  }
  const parsed = phase2ParameterSchema.safeParse(record.parameters);
  if (!parsed.success) throw invalidPresetParameters(parsed.error, `${prefix}.parameters`);
  if (id === "require-review-pass@1") return { id, parameters: parsed.data };
  if (id === "publish-gate@1") return { id, parameters: parsed.data };
  if (id === "spawn-publish-card@1") return { id, parameters: parsed.data };
  if (id === "node-resource-cpu-alert@1") return { id, parameters: parsed.data };
  if (id === "node-resource-memory-alert@1") return { id, parameters: parsed.data };
  if (id === "node-resource-disk-alert@1") return { id, parameters: parsed.data };
  if (id === "node-resource-recovered@1") return { id, parameters: parsed.data };
  return { id: "node-resource-low-load@1", parameters: parsed.data };
}

export function parseDefinition(value: unknown, prefix = "definition"): RuleDefinition {
  const parsed = validateRuleDefinition(value);
  if (!parsed.success) {
    throw new HttpError(422, { detail: "Invalid rule definition", errors: zodIssues(parsed.error, prefix) });
  }
  return parsed.data;
}

export function assertDefinitionAllowedForScope(scopeKind: string, definition: RuleDefinition): void {
  if (scopeKind !== "folder") return;
  const paths: string[] = [];
  if (definition.trigger.type === "node_resource") paths.push("trigger.type");
  for (const [index, trigger] of (definition.additionalTriggers ?? []).entries()) {
    if (trigger.type === "node_resource") paths.push(`additionalTriggers.${index}.type`);
  }
  if (paths.length === 0) return;
  throw new HttpError(422, {
    detail: "Invalid rule definition",
    errors: paths.map((path) => ({
      path,
      message: "node_resource trigger is not allowed for folder-scoped rules",
    })),
  });
}

export function presetDefinition(preset: PresetInput): RuleDefinition {
  switch (preset.id) {
    case "librarian@1": return buildLibrarian(preset.parameters);
    case "three-failures@1": return buildThreeFailures(preset.parameters);
    case "require-review-pass@1": return buildRequireReviewPass(preset.parameters);
    case "publish-gate@1": return buildPublishGate(preset.parameters);
    case "spawn-publish-card@1": return buildSpawnPublishCard(preset.parameters);
    case "node-resource-cpu-alert@1": return buildNodeResourceCpuAlert(preset.parameters);
    case "node-resource-memory-alert@1": return buildNodeResourceMemoryAlert(preset.parameters);
    case "node-resource-disk-alert@1": return buildNodeResourceDiskAlert(preset.parameters);
    case "node-resource-recovered@1": return buildNodeResourceRecovered(preset.parameters);
    case "node-resource-low-load@1": return buildNodeResourceLowLoad(preset.parameters);
  }
}

export async function pendingProposalMap(
  sql: Sql,
  ruleIds: string[],
): Promise<Map<string, RuleProposalSummary>> {
  const map = new Map<string, RuleProposalSummary>();
  if (ruleIds.length === 0) return map;
  const counts = await sql<{ rule_id: string; pending: number }[]>`
    SELECT rule_id, COUNT(*)::int AS pending
    FROM automation_revisions
    WHERE rule_id = ANY(${sql.array(ruleIds)}::text[]) AND status = 'proposed'
    GROUP BY rule_id
  `;
  const latestRows = await sql<RevisionRow[]>`
    SELECT DISTINCT ON (rule_id) *
    FROM automation_revisions
    WHERE rule_id = ANY(${sql.array(ruleIds)}::text[]) AND status = 'proposed'
    ORDER BY rule_id, revision_no DESC, revision_id DESC
  `;
  const countMap = new Map(counts.map((row) => [row.rule_id, Number(row.pending)]));
  const latestMap = new Map(latestRows.map((row) => [row.rule_id, row]));
  for (const ruleId of ruleIds) {
    const pendingProposalCount = countMap.get(ruleId) ?? 0;
    const latestProposal = latestMap.get(ruleId) ?? null;
    if (pendingProposalCount > 0 || latestProposal) {
      map.set(ruleId, { pendingProposalCount, latestProposal });
    }
  }
  return map;
}

const createProposalSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  baseRevisionId: z.string().trim().min(1).optional(),
  definition: z.unknown().optional(),
  preset: z.unknown().optional(),
  reason: z.string().max(1000).optional(),
});

export async function createAutomationProposal(
  ctx: AutomationServiceContext,
  ruleId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(createProposalSchema, rawBody ?? {});
  const preset = body.preset !== undefined ? parsePreset(body.preset) : undefined;
  if (preset && body.definition !== undefined) {
    throw invalid("Invalid rule definition", "definition", "Provide either preset or definition, not both");
  }
  if (!preset && body.definition === undefined) {
    throw invalid("Invalid rule definition", "definition", "definition or preset is required");
  }
  const definition = parseDefinition(preset ? presetDefinition(preset) : body.definition);
  const sql = ctx.sql;
  const result = await sql.begin(async (tx) => {
    const existing = await lockRule(tx, ruleId);
    if (body.expectedVersion !== undefined && existing.version !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Rule version conflict" });
    }
    assertDefinitionAllowedForScope(existing.scope_kind, definition);
    if (body.baseRevisionId !== undefined && body.baseRevisionId !== existing.active_revision_id) {
      throw new HttpError(409, {
        code: "BASE_REVISION_CONFLICT",
        error: "BASE_REVISION_CONFLICT",
        detail: "기준 리비전이 현재 활성 리비전과 다릅니다.",
        baseRevisionId: body.baseRevisionId,
        currentActiveRevisionId: existing.active_revision_id,
      });
    }
    const [next] = await tx<{ next: number }[]>`
      SELECT COALESCE(MAX(revision_no), 0) + 1 AS next FROM automation_revisions WHERE rule_id = ${ruleId}
    `;
    const revision = await createRevision(tx, {
      ruleId,
      revisionId: randomUUID(),
      revisionNo: Number(next?.next ?? 1),
      baseRevisionId: existing.active_revision_id ?? undefined,
      status: "proposed",
      definition,
      authoredByKind: ctx.identity.agentSessionId ? "agent" : "user",
      authoredByUserId: ctx.identity.userId,
      authoredBySessionId: ctx.identity.agentSessionId,
      reason: body.reason,
    });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.rule.proposal.create",
      itemKind: "automation_rule",
      itemId: ruleId,
      itemTitle: existing.name,
      itemVersion: existing.version,
      reason: body.reason ?? `revision:${revision.revision_id}`,
    });
    return { rule: existing, revision };
  });
  const active = await loadRevision(sql, result.rule.active_revision_id);
  const failed = await lastFailedRunMap(sql, [ruleId]);
  const pending = await pendingProposalMap(sql, [ruleId]);
  return {
    proposal: serializeRevision(result.revision),
    rule: serializeRule(result.rule, active, failed.get(ruleId) ?? null, pending.get(ruleId) ?? null),
  };
}

const DIFF_FIELDS = [
  "plane",
  "trigger",
  "additionalTriggers",
  "mode",
  "when",
  "onUnknown",
  "requireApproval",
  "processStage",
  "then",
  "cooldownSeconds",
  "maxPerDay",
] as const;

export async function getAutomationRevisionDiff(
  ctx: AutomationServiceContext,
  ruleId: string,
  revisionId: string,
) {
  const sql = ctx.sql;
  const [rule] = await sql<RuleRow[]>`SELECT * FROM automation_rules WHERE rule_id = ${ruleId}`;
  if (!rule) throw new HttpError(404, { detail: "Rule not found" });
  const [revision] = await sql<RevisionRow[]>`
    SELECT * FROM automation_revisions WHERE revision_id = ${revisionId}
  `;
  if (!revision || revision.rule_id !== ruleId) {
    throw new HttpError(404, { detail: "Revision not found" });
  }
  const baseRevision = await loadRevision(sql, revision.base_revision_id);
  const currentActiveRevision = await loadRevision(sql, rule.active_revision_id);
  const before = (baseRevision?.definition ?? {}) as unknown as Record<string, unknown>;
  const after = revision.definition as unknown as Record<string, unknown>;
  const changes: Array<{ field: string; before: unknown; after: unknown }> = [];
  for (const field of DIFF_FIELDS) {
    const beforeValue = before[field] ?? null;
    const afterValue = after[field] ?? null;
    if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) {
      changes.push({ field, before: beforeValue, after: afterValue });
    }
  }
  return {
    revision: serializeRevision(revision),
    baseRevision: baseRevision ? serializeRevision(baseRevision) : null,
    currentActiveRevision: currentActiveRevision ? serializeRevision(currentActiveRevision) : null,
    baseConflict: revision.base_revision_id !== rule.active_revision_id,
    changes,
  };
}

const approveRevisionSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  expectedBaseRevisionId: z.string().trim().min(1).optional(),
  acknowledgeBaseConflict: z.boolean().optional(),
  reason: z.string().max(1000).optional(),
});

export async function approveAutomationRevision(
  ctx: AutomationServiceContext,
  ruleId: string,
  revisionId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(approveRevisionSchema, rawBody ?? {});
  requireHumanApproval(ctx, "규칙 제안 승인은 사람만 할 수 있습니다.");
  const sql = ctx.sql;
  const result = await sql.begin(async (tx) => {
    const rule = await lockRule(tx, ruleId);
    if (body.expectedVersion !== undefined && rule.version !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Rule version conflict" });
    }
    const [revision] = await tx<RevisionRow[]>`
      SELECT * FROM automation_revisions WHERE rule_id = ${ruleId} AND revision_id = ${revisionId}
    `;
    if (!revision) throw new HttpError(404, { detail: "Revision not found" });
    if (revision.status !== "proposed") {
      throw invalid("Invalid revision", "revisionId", "Only proposed revisions can be approved");
    }
    const conflict = revision.base_revision_id !== rule.active_revision_id;
    const expectedMismatch = body.expectedBaseRevisionId !== undefined &&
      body.expectedBaseRevisionId !== rule.active_revision_id;
    if (conflict || expectedMismatch) {
      const acknowledged = conflict && body.acknowledgeBaseConflict === true &&
        body.expectedBaseRevisionId === rule.active_revision_id;
      if (!acknowledged) {
        throw new HttpError(409, {
          code: "BASE_REVISION_CONFLICT",
          error: "BASE_REVISION_CONFLICT",
          detail: "기준 리비전이 변경되었습니다. 최신 변경 내용을 확인한 뒤 다시 승인해 주세요.",
          baseRevisionId: revision.base_revision_id,
          currentActiveRevisionId: rule.active_revision_id,
        });
      }
    }
    const [approved] = await tx<RevisionRow[]>`
      UPDATE automation_revisions
      SET status = 'approved', approved_by_user_id = ${ctx.identity.userId ?? null}, approved_at = now(),
          reason = COALESCE(${body.reason ?? null}::text, reason)
      WHERE revision_id = ${revisionId}
      RETURNING *
    `;
    if (!approved) throw new HttpError(404, { detail: "Revision not found" });
    const updated = await updateRule(tx, ruleId, rule.version, {
      activeRevisionId: revisionId,
      plane: approved.definition.plane,
    });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.rule.revision.approve",
      itemKind: "automation_rule",
      itemId: ruleId,
      itemTitle: updated.name,
      itemVersion: updated.version,
      reason: body.reason ?? `revision:${revisionId}`,
    });
    return { rule: updated, revision: approved };
  });
  const failed = await lastFailedRunMap(sql, [ruleId]);
  const pending = await pendingProposalMap(sql, [ruleId]);
  invalidateNodeResourceTriggerCache(ruleId);
  return {
    rule: serializeRule(result.rule, result.revision, failed.get(ruleId) ?? null, pending.get(ruleId) ?? null),
    revision: serializeRevision(result.revision),
  };
}

const rejectRevisionSchema = z.strictObject({
  reason: z.string().max(1000).optional(),
});

export async function rejectAutomationRevision(
  ctx: AutomationServiceContext,
  ruleId: string,
  revisionId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(rejectRevisionSchema, rawBody ?? {});
  requireHumanApproval(ctx, "규칙 제안 반려는 사람만 할 수 있습니다.");
  const sql = ctx.sql;
  const result = await sql.begin(async (tx) => {
    const rule = await lockRule(tx, ruleId);
    const [revision] = await tx<RevisionRow[]>`
      SELECT * FROM automation_revisions WHERE rule_id = ${ruleId} AND revision_id = ${revisionId}
    `;
    if (!revision) throw new HttpError(404, { detail: "Revision not found" });
    if (revision.status !== "proposed") {
      throw invalid("Invalid revision", "revisionId", "Only proposed revisions can be rejected");
    }
    const [rejected] = await tx<RevisionRow[]>`
      UPDATE automation_revisions
      SET status = 'rejected', reason = COALESCE(${body.reason ?? null}::text, reason)
      WHERE revision_id = ${revisionId}
      RETURNING *
    `;
    if (!rejected) throw new HttpError(404, { detail: "Revision not found" });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.rule.revision.reject",
      itemKind: "automation_rule",
      itemId: ruleId,
      itemTitle: rule.name,
      itemVersion: rule.version,
      reason: body.reason ?? `revision:${revisionId}`,
    });
    return { rule, revision: rejected };
  });
  const active = await loadRevision(sql, result.rule.active_revision_id);
  const failed = await lastFailedRunMap(sql, [ruleId]);
  const pending = await pendingProposalMap(sql, [ruleId]);
  return {
    rule: serializeRule(result.rule, active, failed.get(ruleId) ?? null, pending.get(ruleId) ?? null),
    revision: serializeRevision(result.revision),
  };
}
