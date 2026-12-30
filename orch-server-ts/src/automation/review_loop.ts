import {
  automationContextSchema,
  type AutomationContext,
  type ReviewVerdictValue,
  type Sql,
} from "./types.js";
import { emitAutomationEventTx } from "./outbox.js";
import { buildCardSubjectKey, normalizeUnitKey, parseCardSubjectKey } from "./subject.js";
import {
  countConsecutiveReviewFailsSincePass,
  getCardHead,
  listCardHeads,
  recordReviewVerdict,
} from "./verdicts.js";

export type ReviewTargetCard = {
  id: string;
  folder_id: string;
  status?: string;
  automation_context?: unknown;
  assignee_session_id?: string | null;
  outcome?: string | null;
  external_refs?: unknown;
};

export function readCardAutomationContext(value: unknown): AutomationContext | null {
  const parsed = automationContextSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function resolveCardUnitKey(
  sql: Sql,
  targetCardId: string,
  contexts: readonly unknown[],
): Promise<string> {
  for (const value of contexts) {
    const context = readCardAutomationContext(value);
    if (!context) continue;
    for (const entry of [...context.ruleLineage].reverse()) {
      const parsed = parseCardSubjectKey(entry.subjectKey);
      if (parsed.cardId === targetCardId && parsed.unitKey) return normalizeUnitKey(parsed.unitKey);
    }
  }
  const heads = await listCardHeads(sql, targetCardId);
  const units = [...new Set(heads.map((head) => normalizeUnitKey(head.unit_key)).filter(Boolean))];
  return units.length === 1 ? units[0]! : "";
}

export async function emitCardReviewRequestedTx(
  sql: Sql,
  input: {
    operationId: string;
    previousStatus: string;
    card: ReviewTargetCard;
    actorKind: "user" | "agent" | "system" | "llm" | "worker" | "rule";
    actorId?: string | null;
    actorSessionId?: string | null;
    context: AutomationContext | null;
  },
): Promise<void> {
  const status = input.card.status;
  if (status !== "review" && status !== "supervisor_review") return;
  if (input.previousStatus === status) return;
  const unitKey = await resolveCardUnitKey(sql, input.card.id, [input.card.automation_context]);
  await emitAutomationEventTx(sql, {
    sourceDedupeKey: `op:${input.operationId}:card.review_requested`,
    eventType: "card.review_requested",
    subjectKind: "card",
    subjectId: buildCardSubjectKey(input.card.id, unitKey),
    folderId: input.card.folder_id,
    cardId: input.card.id,
    unitKey: unitKey || null,
    actorKind: input.actorKind === "worker" ? "system" : input.actorKind,
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.actorSessionId ? { actorSessionId: input.actorSessionId } : {}),
    context: input.context,
    payload: { from: input.previousStatus, to: status },
  });
}

export async function emitCardReviewOutcomeTx(
  sql: Sql,
  input: {
    previousStatus: string;
    card: ReviewTargetCard;
  },
): Promise<void> {
  const status = input.card.status;
  const outcome = input.card.outcome;
  if (status !== "done" || input.previousStatus === "done") return;
  if (outcome !== "pass" && outcome !== "fail") return;
  const [link] = await sql<{ to_card_id: string }[]>`
    SELECT to_card_id FROM card_links
    WHERE from_card_id=${input.card.id} AND link_type='review' AND on_status='done'
      AND created_by_session_id IS NULL
      AND (on_outcome IS NULL OR on_outcome=${outcome})
    LIMIT 1`;
  if (!link) return;
  const [target] = await sql<ReviewTargetCard[]>`
    SELECT id,folder_id,automation_context FROM cards WHERE id=${link.to_card_id}`;
  if (!target) return;
  const unitKey = await resolveCardUnitKey(sql, target.id, [
    input.card.automation_context,
    target.automation_context,
  ]);
  const head = await getCardHead(sql, target.id, unitKey);
  const headSha = head?.head_sha ?? "";
  const headShaMatchesCardHead = head ? true : null;
  const verdict: ReviewVerdictValue = outcome;
  await recordReviewVerdict(sql, {
    cardId: target.id,
    unitKey,
    headSha,
    verdict,
    reviewerCardId: input.card.id,
    reviewerSessionId: input.card.assignee_session_id ?? null,
  });
  const consecutiveFailsSincePass = await countConsecutiveReviewFailsSincePass(sql, target.id, unitKey);
  await emitAutomationEventTx(sql, {
    sourceDedupeKey: `review:${input.card.id}:${outcome}`,
    eventType: outcome === "pass" ? "card.review_passed" : "card.review_rejected",
    subjectKind: "card",
    subjectId: buildCardSubjectKey(target.id, unitKey),
    folderId: target.folder_id,
    cardId: target.id,
    sessionId: input.card.assignee_session_id ?? null,
    unitKey: unitKey || null,
    actorKind: "system",
    context: readCardAutomationContext(target.automation_context),
    payload: {
      verdict: outcome,
      unitKey,
      headSha,
      headShaMatchesCardHead,
      consecutiveFailsSincePass,
      targetCardId: target.id,
      reviewerCardId: input.card.id,
    },
  });
}

export async function emitCardAdviceRecordedTx(
  sql: Sql,
  input: {
    previousStatus: string;
    card: ReviewTargetCard;
  },
): Promise<void> {
  const status = input.card.status;
  const outcome = input.card.outcome;
  if (status !== "done" || input.previousStatus === "done") return;
  if (outcome !== "confirm" && outcome !== "decline") return;
  const [link] = await sql<{ to_card_id: string }[]>`
    SELECT to_card_id FROM card_links
    WHERE from_card_id=${input.card.id} AND link_type='advise'
    LIMIT 1`;
  if (!link) return;
  const [target] = await sql<ReviewTargetCard[]>`
    SELECT id,folder_id,automation_context FROM cards WHERE id=${link.to_card_id}`;
  if (!target) return;
  const unitKey = await resolveCardUnitKey(sql, target.id, [
    input.card.automation_context,
    target.automation_context,
  ]);
  await emitAutomationEventTx(sql, {
    sourceDedupeKey: `advice:${input.card.id}:${outcome}`,
    eventType: "card.advice_recorded",
    subjectKind: "card",
    subjectId: buildCardSubjectKey(target.id, unitKey),
    folderId: target.folder_id,
    cardId: target.id,
    sessionId: input.card.assignee_session_id ?? null,
    unitKey: unitKey || null,
    actorKind: "system",
    context: readCardAutomationContext(target.automation_context),
    payload: {
      verdict: outcome,
      adviceVerdict: outcome,
      unitKey,
      targetCardId: target.id,
      adviceCardId: input.card.id,
    },
  });
}
