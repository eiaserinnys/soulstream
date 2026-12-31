import type { JSONValue } from "postgres";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { z } from "zod";
import { killSwitchActive } from "./actions/support.js";
import { bindingRoles } from "./catalog.js";
import { evaluatePublishGate } from "./guard_engine.js";
import { createRecurringJobsAutomationFacade } from "./recurring_facade.js";
import { readSettings } from "./settings.js";
import {
  HttpError,
  parseOrThrow,
  recordAutomationAudit,
  requireHumanApproval,
  serializeCardVerdict,
  zodIssues,
  type AutomationServiceContext,
  type AutomationSettingsRouteOptions,
} from "./service.js";
import { folderAutomationBindingsSchema } from "./types.js";
import {
  recordOwnerOverrideTx,
  recordReviewVerdict,
  setOwnerReviewRequiredTx,
} from "./verdicts.js";

const bindingValuesSchema = z.strictObject({
  triage: z.string().trim().min(1).nullable().optional(),
  advisor: z.string().trim().min(1).nullable().optional(),
  implementer: z.string().trim().min(1).nullable().optional(),
  repoPusher: z.string().trim().min(1).nullable().optional(),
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
  for (const role of bindingRoles) {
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
    for (const role of bindingRoles) {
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
      reason: bindingRoles.map((role) => `${role}:${bindings[role] ?? ""}`).join(","),
    });
    return { folderId, bindings, version: updated.version };
  });
}

const policyValueSchema = z.union([
  z.string().max(500),
  z.record(z.string(), z.unknown()),
]).nullable();

const folderPoliciesUpdateSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative().optional(),
  reviewerPolicy: policyValueSchema.optional(),
  publishPolicy: policyValueSchema.optional(),
  reason: z.string().max(500).optional(),
}).refine((body) => body.reviewerPolicy !== undefined || body.publishPolicy !== undefined, {
  message: "reviewerPolicy or publishPolicy is required",
});

function folderSettingsOf(settings: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return isRecord(settings) ? { ...settings } : {};
}

export async function getFolderAutomationPolicies(ctx: AutomationServiceContext, folderId: string) {
  const [folder] = await ctx.sql<{ id: string; settings: Record<string, unknown> | null; version: number }[]>`
    SELECT id, settings, version FROM folders WHERE id = ${folderId}
  `;
  if (!folder) throw new HttpError(404, { detail: "Folder not found" });
  const settings = folderSettingsOf(folder.settings);
  return {
    folderId,
    reviewerPolicy: settings.reviewerPolicy ?? null,
    publishPolicy: settings.publishPolicy ?? null,
    version: folder.version,
  };
}

export async function putFolderAutomationPolicies(
  ctx: AutomationServiceContext,
  folderId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(folderPoliciesUpdateSchema, rawBody ?? {});
  return ctx.sql.begin(async (tx) => {
    const [folder] = await tx<{ id: string; settings: Record<string, unknown> | null; version: number }[]>`
      SELECT id, settings, version FROM folders WHERE id = ${folderId} FOR UPDATE
    `;
    if (!folder) throw new HttpError(404, { detail: "Folder not found" });
    if (body.expectedVersion !== undefined && folder.version !== body.expectedVersion) {
      throw new HttpError(409, { detail: "Folder version conflict" });
    }
    const next = folderSettingsOf(folder.settings);
    if (body.reviewerPolicy !== undefined) {
      if (body.reviewerPolicy === null) delete next.reviewerPolicy;
      else next.reviewerPolicy = body.reviewerPolicy;
    }
    if (body.publishPolicy !== undefined) {
      if (body.publishPolicy === null) delete next.publishPolicy;
      else next.publishPolicy = body.publishPolicy;
    }
    const [updated] = await tx<{ version: number }[]>`
      UPDATE folders
      SET settings = ${tx.json(next as JSONValue)}, version = version + 1, updated_at = NOW()
      WHERE id = ${folderId} AND version = ${folder.version}
      RETURNING version
    `;
    if (!updated) throw new HttpError(409, { detail: "Folder version conflict" });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.folder.policies.update",
      itemKind: "folder",
      itemId: folderId,
      itemVersion: updated.version,
      reason: body.reason,
    });
    return {
      folderId,
      reviewerPolicy: next.reviewerPolicy ?? null,
      publishPolicy: next.publishPolicy ?? null,
      version: updated.version,
    };
  });
}

const ownerOverrideInputSchema = z.strictObject({
  kind: z.enum(["accept_as_is", "cancel_card", "replay_run", "publish_approval"]),
  headSha: z.string().max(200).optional(),
  unitKey: z.string().max(300).optional(),
  questionId: z.string().max(200).optional(),
});

export async function recordCardOwnerOverride(
  ctx: AutomationServiceContext,
  cardId: string,
  rawBody: unknown,
) {
  requireHumanApproval(ctx, "담당자 오버라이드는 사람만 기록할 수 있습니다.");
  const body = parseOrThrow(ownerOverrideInputSchema, rawBody);
  return ctx.sql.begin(async (tx) => {
    const [card] = await tx<{ id: string }[]>`SELECT id FROM cards WHERE id = ${cardId}`;
    if (!card) throw new HttpError(404, { detail: "Card not found" });
    const result = await recordOwnerOverrideTx(tx, {
      cardId,
      kind: body.kind,
      headSha: body.headSha,
      unitKey: body.unitKey,
      questionId: body.questionId,
      recordedByUserId: ctx.identity.userId ?? null,
    });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.card.override.record",
      itemKind: "card",
      itemId: cardId,
      itemTitle: cardId,
      reason: `override:${body.kind}`,
    });
    return {
      cardId,
      override: result.override,
      ownerOverrides: result.extras.ownerOverrides,
      ownerReviewRequired: result.extras.ownerReviewRequired,
    };
  });
}

const ownerReviewRequiredSchema = z.strictObject({
  required: z.boolean().optional(),
  ownerReviewRequired: z.boolean().optional(),
}).refine((body) => body.required !== undefined || body.ownerReviewRequired !== undefined, {
  message: "required is required",
});

export async function putCardOwnerReviewRequired(
  ctx: AutomationServiceContext,
  cardId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(ownerReviewRequiredSchema, rawBody ?? {});
  const required = body.required ?? body.ownerReviewRequired ?? false;
  return ctx.sql.begin(async (tx) => {
    const [card] = await tx<{ id: string }[]>`SELECT id FROM cards WHERE id = ${cardId}`;
    if (!card) throw new HttpError(404, { detail: "Card not found" });
    const extras = await setOwnerReviewRequiredTx(tx, cardId, required);
    await recordAutomationAudit(tx, ctx, {
      action: "automation.card.owner_review_required",
      itemKind: "card",
      itemId: cardId,
      itemTitle: cardId,
      reason: `required:${required}`,
    });
    return { cardId, ownerReviewRequired: extras.ownerReviewRequired, ownerOverrides: extras.ownerOverrides };
  });
}

const cardVerdictSchema = z.strictObject({
  verdictId: z.string().trim().min(1).optional(),
  unitKey: z.string().optional(),
  headSha: z.string().optional(),
  kind: z.enum(["code", "publish"]).optional(),
  verdict: z.enum(["pass", "fail"]),
  reviewerCardId: z.string().trim().min(1).optional(),
  reviewerSessionId: z.string().trim().min(1).optional(),
  backend: z.string().trim().min(1).optional(),
  findings: z.unknown().optional(),
});

export async function recordCardReviewVerdict(
  ctx: AutomationServiceContext,
  cardId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(cardVerdictSchema, rawBody ?? {});
  return ctx.sql.begin(async (tx) => {
    const [card] = await tx<{ id: string }[]>`SELECT id FROM cards WHERE id = ${cardId}`;
    if (!card) throw new HttpError(404, { detail: "Card not found" });
    const row = await recordReviewVerdict(tx, {
      verdictId: body.verdictId,
      cardId,
      unitKey: body.unitKey,
      headSha: body.headSha,
      kind: body.kind,
      verdict: body.verdict,
      reviewerCardId: body.reviewerCardId,
      reviewerSessionId: body.reviewerSessionId ?? ctx.identity.agentSessionId ?? null,
      backend: body.backend,
      findings: (body.findings ?? []) as JSONValue,
    });
    await recordAutomationAudit(tx, ctx, {
      action: "automation.card.verdict.record",
      itemKind: "card",
      itemId: cardId,
      itemTitle: cardId,
      reason: `verdict:${body.kind ?? "code"}:${body.verdict}`,
    });
    return { cardId, verdict: serializeCardVerdict(row) };
  });
}

const publishGateEvaluateSchema = z.strictObject({
  unitKey: z.string().optional(),
  headSha: z.string().optional(),
  actorKind: z.enum(["user", "agent", "system", "llm", "rule"]).optional(),
});

export async function evaluateCardPublishGate(
  ctx: AutomationServiceContext,
  cardId: string,
  rawBody: unknown,
) {
  const body = parseOrThrow(publishGateEvaluateSchema, rawBody ?? {});
  return evaluatePublishGate(ctx.sql, cardId, {
    unitKey: body.unitKey ?? null,
    headSha: body.headSha ?? null,
    actorKind: body.actorKind ?? (ctx.identity.agentSessionId ? "agent" : "user"),
  });
}

const recurringFacadeQuerySchema = z.object({
  folderId: z.string().trim().min(1).optional(),
  ownerEmail: z.string().trim().min(1).optional(),
});

export async function getRecurringAutomationFacade(
  ctx: AutomationServiceContext,
  rawQuery: unknown,
  options: AutomationSettingsRouteOptions,
) {
  const query = parseOrThrow(recurringFacadeQuerySchema, rawQuery ?? {});
  if (!options.recurringJobs) return { items: [] };
  const current = await readSettings(ctx.sql);
  const facade = createRecurringJobsAutomationFacade({
    service: options.recurringJobs,
    isKillSwitchActive: (folderId) => killSwitchActive(current?.value, folderId),
  });
  return { items: await facade.listItems({ folderId: query.folderId, ownerEmail: query.ownerEmail }) };
}

const recurringFacadeToggleSchema = z.strictObject({
  ownerEmail: z.string().trim().min(1).optional(),
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  enabled: z.boolean(),
  reason: z.string().max(500).optional(),
});

export async function setRecurringAutomationFacadeEnabled(
  ctx: AutomationServiceContext,
  jobId: string,
  rawBody: unknown,
  options: AutomationSettingsRouteOptions,
) {
  if (!options.recurringJobs) {
    throw new HttpError(503, { detail: "Recurring jobs automation facade is unavailable" });
  }
  const body = parseOrThrow(recurringFacadeToggleSchema, rawBody);
  const current = await readSettings(ctx.sql);
  const facade = createRecurringJobsAutomationFacade({
    service: options.recurringJobs,
    isKillSwitchActive: (folderId) => killSwitchActive(current?.value, folderId),
  });
  const item = await facade.setJobEnabled({
    jobId,
    ownerEmail: body.ownerEmail ?? ctx.identity.email,
    enabled: body.enabled,
    expectedVersion: body.expectedVersion,
  });
  return { item };
}
