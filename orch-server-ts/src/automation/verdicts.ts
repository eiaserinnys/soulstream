import { randomUUID } from "node:crypto";
import type { JSONValue } from "postgres";
import {
  ownerOverrideSchema,
  type CardHeadRow,
  type CardReviewVerdictRow,
  type OwnerOverride,
  type ReviewVerdictKind,
  type ReviewVerdictValue,
  type Sql,
} from "./types.js";
import { buildCardSubjectKey, normalizeUnitKey } from "./subject.js";
import { emitAutomationEventTx } from "./outbox.js";
import { patchDecidedCardTx } from "../cards/control_plane/card_patch.js";
export type { OwnerOverride } from "./types.js";

type CardPatchTarget = Parameters<typeof patchDecidedCardTx>[1];
type CardPatchWrite = Parameters<typeof patchDecidedCardTx>[2];
type CardPatchActor = Parameters<typeof patchDecidedCardTx>[3];
async function patchAutomationCardTx(
  sql: Sql,
  card: CardPatchTarget,
  fields: Record<string, unknown>,
  actor: CardPatchActor,
) {
  await patchDecidedCardTx(
    sql as unknown as Parameters<typeof patchDecidedCardTx>[0],
    card,
    { kind: "card", stage: "automation", fields } as unknown as CardPatchWrite,
    actor,
    null,
  );
}

export type CardAutomationExtras = {
  ownerOverrides: OwnerOverride[];
  ownerReviewRequired: boolean;
};
export function readCardAutomationExtras(value: unknown): CardAutomationExtras {
  const record = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const ownerOverrides: OwnerOverride[] = [];
  if (Array.isArray(record.ownerOverrides)) {
    for (const raw of record.ownerOverrides) {
      const parsed = ownerOverrideSchema.safeParse(raw);
      if (parsed.success) ownerOverrides.push(parsed.data);
    }
  }
  return {
    ownerOverrides,
    ownerReviewRequired: record.ownerReviewRequired === true,
  };
}
export type OwnerOverrideInput = {
  cardId: string;
  kind: OwnerOverride["kind"];
  headSha?: string | null;
  unitKey?: string | null;
  questionId?: string | null;
  recordedByUserId?: string | null;
  recordedBySessionId?: string | null;
  recordedAt?: Date | string;
  emitEvent?: boolean;
};
export async function recordOwnerOverrideTx(
  sql: Sql,
  input: OwnerOverrideInput,
): Promise<{ override: OwnerOverride; extras: CardAutomationExtras }> {
  const [card] = await sql<{
    id: string;
    folder_id: string;
    status: CardPatchTarget["status"];
    outcome: string | null;
    assignee_session_id: string | null;
    archived: boolean;
    automation_context: unknown;
  }[]>`
    SELECT id, folder_id, status, outcome, assignee_session_id, archived, automation_context
    FROM cards WHERE id=${input.cardId} FOR UPDATE`;
  if (!card) throw new Error(`카드 ${input.cardId}를 찾을 수 없습니다`);
  let headSha = input.headSha ?? null;
  let unitKey = normalizeUnitKey(input.unitKey);
  if (!headSha) {
    const heads = await listCardHeads(sql, input.cardId);
    const head = unitKey
      ? heads.find((row) => normalizeUnitKey(row.unit_key) === unitKey)
      : heads.find((row) => normalizeUnitKey(row.unit_key) === "") ?? heads[0];
    headSha = head?.head_sha ?? "";
    if (!unitKey && head) unitKey = normalizeUnitKey(head.unit_key);
  }
  const recordedAt = input.recordedAt instanceof Date
    ? input.recordedAt.toISOString()
    : input.recordedAt ?? new Date().toISOString();
  const existing = readCardAutomationExtras(card.automation_context);
  const override: OwnerOverride = {
    kind: input.kind,
    headSha,
    recordedAt,
    ...(input.recordedByUserId ? { recordedByUserId: input.recordedByUserId } : {}),
    ...(input.recordedBySessionId ? { recordedBySessionId: input.recordedBySessionId } : {}),
    ...(input.questionId ? { questionId: input.questionId } : {}),
  };
  const ownerOverrides = [...existing.ownerOverrides, override];
  const context = card.automation_context && typeof card.automation_context === "object" &&
      !Array.isArray(card.automation_context)
    ? { ...(card.automation_context as Record<string, unknown>) }
    : {};
  await patchAutomationCardTx(sql, card, {
    automation_context: sql.json({ ...context, ownerOverrides, ownerReviewRequired: false }),
  }, {
    actorKind: input.recordedByUserId ? "user" : input.recordedBySessionId ? "agent" : "system",
    actorSessionId: input.recordedBySessionId ?? null,
    actorUserId: input.recordedByUserId ?? null,
  });
  if (input.emitEvent !== false) {
    await emitAutomationEventTx(sql, {
      sourceDedupeKey: `owner_override:${input.cardId}:${override.kind}:${override.headSha}:${existing.ownerOverrides.length}`,
      eventType: "card.owner_override_recorded",
      subjectKind: "card",
      subjectId: buildCardSubjectKey(input.cardId, unitKey),
      folderId: card.folder_id,
      cardId: input.cardId,
      unitKey: unitKey || null,
      actorKind: input.recordedBySessionId ? "agent" : input.recordedByUserId ? "user" : "system",
      ...(input.recordedBySessionId ? { actorSessionId: input.recordedBySessionId } : {}),
      ...(input.recordedByUserId ? { actorUserId: input.recordedByUserId } : {}),
      payload: {
        overrideKind: override.kind,
        headSha: override.headSha,
        questionId: input.questionId ?? null,
        recordedAt: override.recordedAt,
      },
    });
  }
  return {
    override,
    extras: { ownerOverrides, ownerReviewRequired: false },
  };
}
export async function setOwnerReviewRequiredTx(
  sql: Sql,
  cardId: string,
  required: boolean,
): Promise<CardAutomationExtras> {
  const [card] = await sql<{
    id: string;
    status: CardPatchTarget["status"];
    outcome: string | null;
    assignee_session_id: string | null;
    archived: boolean;
    automation_context: unknown;
  }[]>`
    SELECT id, status, outcome, assignee_session_id, archived, automation_context
    FROM cards WHERE id=${cardId} FOR UPDATE`;
  if (!card) throw new Error(`카드 ${cardId}를 찾을 수 없습니다`);
  const extras = readCardAutomationExtras(card.automation_context);
  const context = card.automation_context && typeof card.automation_context === "object" &&
      !Array.isArray(card.automation_context)
    ? { ...(card.automation_context as Record<string, unknown>) }
    : {};
  await patchAutomationCardTx(sql, card, {
    automation_context: sql.json({
      ...context,
      ownerOverrides: extras.ownerOverrides,
      ownerReviewRequired: required,
    }),
  }, { actorKind: "system", actorSessionId: null });
  return { ...extras, ownerReviewRequired: required };
}

export async function upsertCardHead(
  sql: Sql,
  input: {
    cardId: string;
    unitKey?: string | null;
    headSha: string;
    pushedSha?: string | null;
    worktreeId?: string | null;
    observedAt?: Date;
  },
): Promise<CardHeadRow> {
  const unitKey = normalizeUnitKey(input.unitKey);
  const observedAt = input.observedAt ?? new Date();
  const [row] = await sql<CardHeadRow[]>`
    INSERT INTO card_heads (card_id, unit_key, head_sha, pushed_sha, worktree_id, observed_at, updated_at)
    VALUES (${input.cardId}, ${unitKey}, ${input.headSha}, ${input.pushedSha ?? null},
      ${input.worktreeId ?? null}, ${observedAt}, now())
    ON CONFLICT (card_id, unit_key) DO UPDATE SET
      head_sha = EXCLUDED.head_sha,
      pushed_sha = EXCLUDED.pushed_sha,
      worktree_id = EXCLUDED.worktree_id,
      observed_at = EXCLUDED.observed_at,
      updated_at = now()
    RETURNING *`;
  return row!;
}

export async function getCardHead(
  sql: Sql,
  cardId: string,
  unitKey?: string | null,
): Promise<CardHeadRow | null> {
  const normalized = normalizeUnitKey(unitKey);
  const [row] = await sql<CardHeadRow[]>`
    SELECT * FROM card_heads WHERE card_id = ${cardId} AND unit_key = ${normalized}`;
  return row ?? null;
}

export function listCardHeads(sql: Sql, cardId: string): Promise<CardHeadRow[]> {
  return sql<CardHeadRow[]>`
    SELECT * FROM card_heads WHERE card_id = ${cardId} ORDER BY unit_key ASC`;
}

export async function recordReviewVerdict(
  sql: Sql,
  input: {
    verdictId?: string;
    cardId: string;
    unitKey?: string | null;
    headSha?: string | null;
    kind?: ReviewVerdictKind;
    verdict: ReviewVerdictValue;
    reviewerCardId?: string | null;
    reviewerSessionId?: string | null;
    backend?: string | null;
    findings?: JSONValue;
    recordedAt?: Date;
  },
): Promise<CardReviewVerdictRow> {
  const verdictId = input.verdictId ?? randomUUID();
  const unitKey = normalizeUnitKey(input.unitKey);
  const headSha = input.headSha ?? "";
  const kind = input.kind ?? "code";
  const findings = input.findings ?? [];
  const recordedAt = input.recordedAt ?? new Date();
  const [row] = await sql<CardReviewVerdictRow[]>`
    INSERT INTO card_review_verdicts
      (verdict_id, card_id, unit_key, head_sha, kind, verdict, reviewer_card_id, reviewer_session_id,
       backend, findings, recorded_at)
    VALUES
      (${verdictId}, ${input.cardId}, ${unitKey}, ${headSha}, ${kind}, ${input.verdict},
       ${input.reviewerCardId ?? null}, ${input.reviewerSessionId ?? null}, ${input.backend ?? null},
       ${sql.json(findings)}, ${recordedAt})
    ON CONFLICT (card_id, unit_key, head_sha, kind, COALESCE(reviewer_card_id, '')) DO UPDATE SET
      verdict = EXCLUDED.verdict,
      reviewer_session_id = EXCLUDED.reviewer_session_id,
      backend = EXCLUDED.backend,
      findings = EXCLUDED.findings,
      recorded_at = EXCLUDED.recorded_at
    RETURNING *`;
  return row!;
}

export function listReviewVerdicts(
  sql: Sql,
  cardId: string,
  unitKey?: string | null,
): Promise<CardReviewVerdictRow[]> {
  const normalized = normalizeUnitKey(unitKey);
  return sql<CardReviewVerdictRow[]>`
    SELECT * FROM card_review_verdicts
    WHERE card_id = ${cardId} AND unit_key = ${normalized}
    ORDER BY recorded_at DESC, verdict_id DESC`;
}

export async function countConsecutiveReviewFailsSincePass(
  sql: Sql,
  cardId: string,
  unitKey?: string | null,
  since?: Date | null,
): Promise<number> {
  const normalized = normalizeUnitKey(unitKey);
  const sinceValue = since ?? null;
  const rows = await sql<{ verdict: ReviewVerdictValue }[]>`
    SELECT verdict FROM card_review_verdicts
    WHERE card_id = ${cardId} AND unit_key = ${normalized}
      AND (${sinceValue}::timestamptz IS NULL OR recorded_at >= ${sinceValue}::timestamptz)
    ORDER BY recorded_at DESC, verdict_id DESC`;
  let count = 0;
  for (const row of rows) {
    if (row.verdict === "pass") break;
    if (row.verdict === "fail") count += 1;
  }
  return count;
}
