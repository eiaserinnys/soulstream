import type { EventRow, Sql, StateRow } from "../types.js";
import { buildCardSubjectKey, normalizeUnitKey, parseCardSubjectKey } from "../subject.js";
import { countConsecutiveReviewFailsSincePass, getCardHead } from "../verdicts.js";

export type EventSubject = { cardId: string | null; unitKey: string; subjectKey: string };

export function eventSubject(event: EventRow): EventSubject {
  const parsed = event.subject_kind === "card" ? parseCardSubjectKey(event.subject_id) : null;
  const payloadUnit = typeof event.payload?.unitKey === "string" ? event.payload.unitKey : "";
  const cardId = event.card_id ?? parsed?.cardId ?? null;
  const unitKey = normalizeUnitKey(event.unit_key ?? parsed?.unitKey ?? payloadUnit);
  const subjectKey = event.subject_kind === "card"
    ? buildCardSubjectKey(cardId ?? event.subject_id, unitKey)
    : event.card_id ?? event.subject_id;
  return { cardId, unitKey, subjectKey };
}

export async function factsForEvent(tx: Sql, event: EventRow): Promise<Record<string, unknown>> {
  const payload = event.payload ?? {};
  const { cardId, unitKey } = eventSubject(event);
  const facts: Record<string, unknown> = {
    "actor.kind": event.actor_kind,
    "card.unitKey": unitKey,
    "event.unitKey": unitKey,
    "event.verdict": typeof payload.verdict === "string" ? payload.verdict : null,
    "event.adviceVerdict": typeof payload.adviceVerdict === "string"
      ? payload.adviceVerdict
      : typeof payload.verdict === "string"
        ? payload.verdict
        : null,
    "event.headSha": typeof payload.headSha === "string" ? payload.headSha : null,
  };
  if (event.folder_id) facts["card.folderId"] = event.folder_id;
  if (!cardId) return facts;
  const [card] = await tx<{
    id: string; status: string; folder_id: string; archived: boolean; assignee_agent_id: string | null;
  }[]>`SELECT id,status,folder_id,archived,assignee_agent_id FROM cards WHERE id=${cardId}`;
  if (!card) return facts;
  facts["card.status"] = card.status;
  facts["card.folderId"] = card.folder_id;
  facts["card.archived"] = card.archived;
  facts["card.assigneeAgentId"] = card.assignee_agent_id ?? null;
  const [link] = await tx<{ link_type: string }[]>`
    SELECT link_type FROM card_links WHERE from_card_id=${card.id} AND link_type IS NOT NULL LIMIT 1`;
  facts["card.linkedAs"] = link?.link_type ?? null;
  facts["review.consecutiveFailsSincePass"] =
    await countConsecutiveReviewFailsSincePass(tx, cardId, unitKey);
  const head = await getCardHead(tx, cardId, unitKey);
  let headMatches: boolean | null = null;
  if (typeof payload.headShaMatchesCardHead === "boolean") {
    headMatches = payload.headShaMatchesCardHead;
  } else if (typeof payload.headSha === "string") {
    headMatches = head ? head.head_sha === payload.headSha : null;
  }
  facts["event.headShaMatchesCardHead"] = headMatches;
  return facts;
}

export async function resetCardStateTx(tx: Sql, event: EventRow): Promise<void> {
  const parsed = event.subject_kind === "card" ? parseCardSubjectKey(event.subject_id) : null;
  const cardId = event.card_id ?? parsed?.cardId ?? event.subject_id;
  const unitKey = normalizeUnitKey(
    event.unit_key
    ?? parsed?.unitKey
    ?? (typeof event.payload?.unitKey === "string" ? event.payload.unitKey : ""),
  );
  let rows: StateRow[];
  if (event.event_type === "card.attempt_succeeded") {
    rows = await tx<StateRow[]>`
      SELECT s.* FROM automation_state s
      JOIN automation_rules r ON r.rule_id=s.rule_id
      JOIN automation_revisions rev ON rev.revision_id=r.active_revision_id
      WHERE (s.subject_key=${cardId} OR s.subject_key LIKE ${`${cardId}:%`})
        AND rev.definition->'trigger'->>'type'='threshold'
        AND rev.definition->'trigger'->>'event'='card.work_failed'
      FOR UPDATE OF s`;
  } else if (event.event_type === "card.review_passed") {
    const subjectKey = buildCardSubjectKey(cardId, unitKey);
    rows = await tx<StateRow[]>`
      SELECT * FROM automation_state WHERE subject_key=${subjectKey} FOR UPDATE`;
  } else {
    rows = await tx<StateRow[]>`
      SELECT * FROM automation_state
      WHERE subject_key=${cardId} OR subject_key LIKE ${`${cardId}:%`}
      FOR UPDATE`;
  }
  for (const row of rows) {
    await tx`UPDATE automation_state SET generation=${Number(row.generation) + 1},
      attempts=${tx.json([])}, last_fired_at=NULL, last_event_id=${event.event_id},
      version=version+1, updated_at=now()
      WHERE rule_id=${row.rule_id} AND trigger_id=${row.trigger_id} AND subject_key=${row.subject_key}`;
  }
}
