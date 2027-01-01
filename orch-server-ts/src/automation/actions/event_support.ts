import { listDefinitionTriggers, type EventRow, type RuleDefinition, type Sql, type StateRow } from "../types.js";
import { buildCardSubjectKey, normalizeUnitKey, parseCardSubjectKey } from "../subject.js";
import { listCardHeads, listReviewVerdicts, readCardAutomationExtras } from "../verdicts.js";
import { buildGuardFacts, selectGuardHead } from "../guard_engine.js";

const payloadString = (payload: Record<string, unknown>, ...keys: string[]): string | null => {
  for (const key of keys) if (typeof payload[key] === "string") return payload[key] as string;
  return null;
};

export type EventSubject = { cardId: string | null; unitKey: string; subjectKey: string };

export function eventSubject(event: EventRow): EventSubject {
  if (event.subject_kind === "node") {
    const payload = event.payload ?? {};
    const nodeId = typeof payload.nodeId === "string" ? payload.nodeId : event.subject_id;
    const metric = typeof payload.metric === "string"
      ? payload.metric
      : event.event_type === "node.resource_low_load"
        ? "low_load"
        : "";
    return { cardId: null, unitKey: "", subjectKey: `${nodeId}:${metric}` };
  }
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
  const adviceVerdict = typeof payload.adviceVerdict === "string"
    ? payload.adviceVerdict
    : typeof payload.verdict === "string"
      ? payload.verdict
      : null;
  const facts: Record<string, unknown> = {
    "actor.kind": event.actor_kind,
    "card.unitKey": unitKey,
    "event.unitKey": unitKey,
    "event.verdict": typeof payload.verdict === "string" ? payload.verdict : null,
    "event.adviceVerdict": adviceVerdict,
    "event.headSha": typeof payload.headSha === "string" ? payload.headSha : null,
  };
  if (event.folder_id) facts["card.folderId"] = event.folder_id;
  const nodePayload = event.payload ?? {};
  if (event.subject_kind === "node" || event.event_type.startsWith("node.")) {
    facts["node.id"] = payloadString(nodePayload, "nodeId") ?? event.subject_id;
    facts["node.metric"] = typeof nodePayload.metric === "string" ? nodePayload.metric : null;
    facts["node.triggerReason"] = typeof nodePayload.triggerReason === "string"
      ? nodePayload.triggerReason
      : null;
  }
  if (!cardId) return facts;
  const [card] = await tx<{
    id: string;
    status: string;
    folder_id: string;
    archived: boolean;
    assignee_agent_id: string | null;
    assignee_session_id: string | null;
    automation_context: unknown;
  }[]>`SELECT id,status,folder_id,archived,assignee_agent_id,assignee_session_id,automation_context
    FROM cards WHERE id=${cardId}`;
  if (!card) return facts;
  facts["card.status"] = card.status;
  facts["card.folderId"] = card.folder_id;
  facts["card.archived"] = card.archived;
  facts["card.assigneeAgentId"] = card.assignee_agent_id ?? null;
  const [link] = await tx<{ link_type: string }[]>`
    SELECT link_type FROM card_links WHERE from_card_id=${card.id} AND link_type IS NOT NULL LIMIT 1`;
  facts["card.linkedAs"] = link?.link_type ?? null;
  const heads = await listCardHeads(tx, cardId);
  const head = selectGuardHead(heads, unitKey);
  const verdicts = await listReviewVerdicts(tx, cardId, head?.unit_key ?? unitKey);
  const [folder] = await tx<{ settings: unknown }[]>`
    SELECT settings FROM folders WHERE id=${card.folder_id}`;
  const extras = readCardAutomationExtras(card.automation_context);
  let headMatches: boolean | null = null;
  if (typeof payload.headShaMatchesCardHead === "boolean") {
    headMatches = payload.headShaMatchesCardHead;
  } else if (typeof payload.headSha === "string") {
    headMatches = head ? head.head_sha === payload.headSha : null;
  }
  const payloadOverrideKind = payloadString(payload, "overrideKind", "override_kind");
  const fromStatus = payloadString(payload, "fromStatus", "from_status", "from", "previousStatus");
  const toStatus = payloadString(payload, "toStatus", "to_status", "to", "status");
  const independent = typeof payload.independentOfSource === "boolean"
    ? payload.independentOfSource
    : typeof payload["actor.independentOfSource"] === "boolean"
      ? payload["actor.independentOfSource"] as boolean
      : false;
  const extraFacts: Record<string, unknown> = {
    "event.headShaMatchesCardHead": headMatches,
    "event.fromStatus": fromStatus,
    "event.toStatus": toStatus,
    "actor.independentOfSource": independent,
  };
  if (payloadOverrideKind !== null) extraFacts["event.overrideKind"] = payloadOverrideKind;
  const computed = buildGuardFacts({
    card: {
      id: card.id,
      folder_id: card.folder_id,
      status: card.status,
      archived: card.archived,
      assignee_agent_id: card.assignee_agent_id,
      assignee_session_id: card.assignee_session_id,
      automation_context: card.automation_context,
    },
    actorKind: event.actor_kind,
    unitKey,
    head,
    verdicts,
    linkType: link?.link_type ?? null,
    folderSettings: folder?.settings,
    extras,
    extraFacts,
  });
  return {
    ...facts,
    ...computed,
    "event.unitKey": unitKey,
    "event.verdict": typeof payload.verdict === "string" ? payload.verdict : null,
    "event.adviceVerdict": adviceVerdict,
    "event.headSha": typeof payload.headSha === "string" ? payload.headSha : null,
  };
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
    const candidates = await tx<StateRow[]>`
      SELECT * FROM automation_state WHERE subject_key=${subjectKey} FOR UPDATE`;
    const ruleIds = [...new Set(candidates.map((row) => row.rule_id))];
    const definitions = new Map<string, RuleDefinition | null>();
    if (ruleIds.length > 0) {
      const ruleRows = await tx<{ rule_id: string; definition: RuleDefinition | null }[]>`
        SELECT r.rule_id, rev.definition FROM automation_rules r
        LEFT JOIN automation_revisions rev ON rev.revision_id=r.active_revision_id
        WHERE r.rule_id = ANY(${tx.array(ruleIds)}::text[])`;
      for (const row of ruleRows) definitions.set(row.rule_id, row.definition ?? null);
    }
    rows = candidates.filter((row) => {
      const definition = definitions.get(row.rule_id);
      return !definition
        || !listDefinitionTriggers(definition).some(
          (trigger) => trigger.type !== "interval"
            && trigger.type !== "node_resource"
            && trigger.event === "card.review_passed",
        );
    });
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
