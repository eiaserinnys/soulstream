import { CARD_EXECUTION_START_TIMEOUT_MS } from "./card_execution_service.js";
import { claimableCardSessions } from "./card_assignee.js";
import { ACTIVE_SESSION_STATUSES } from "./card_capacity.js";
import { hasPendingSessionModelFallback } from "@soulstream/wire-schema/model-preset-fallbacks";
import type { CardRow, RepositorySql } from "./control_plane/card_types.js";
import { BACKGROUND_TASK_RETENTION_CEILING_MS, PENDING_DELIVERY_FAILURE_CEILING_MS, COMPLETION_REGISTRATION_FAILURE_CEILING_MS, type CardReminderFacts } from "./card_status_reminder.js";

/** Reads only existing canonical card, session, ingress and delivery records. */
export async function readCardReminderFacts(sql: RepositorySql, now: number, endedRootId?: string, cardId?: string): Promise<CardReminderFacts[]> {
  const cards = await sql<CardRow[]>`SELECT * FROM cards c WHERE NOT c.archived AND c.assignee_kind IN ('agent','session') AND (${cardId??null}::text IS NULL OR c.id=${cardId??null})
    AND (${endedRootId ?? null}::text IS NULL AND c.status='running'
      OR ${endedRootId ?? null}::text IS NOT NULL AND (c.assignee_session_id=${endedRootId ?? null}
        OR c.assignee_session_id IS NULL AND c.assignee_kind='agent'
          AND EXISTS(SELECT 1 FROM sessions s WHERE s.session_id=${endedRootId ?? null} AND s.card_id=c.id)))
    ORDER BY c.id COLLATE "C"`;
  const result: CardReminderFacts[] = [];
  for (const card of cards) {
    const root = card.assignee_session_id ?? (await claimableCardSessions(sql, card.id))[0]?.session_id ?? null;
    if (endedRootId && root !== endedRootId) continue;
    const rows = await sql<(CardReminderFacts & { rootMetadata: unknown })[]>`
      WITH RECURSIVE up AS (
        SELECT session_id AS leaf, session_id AS sid, caller_session_id AS parent
        FROM sessions WHERE card_id=${card.id}
        UNION
        SELECT up.leaf, p.session_id, p.caller_session_id
        FROM up JOIN sessions p ON p.session_id=up.parent
      ), foreign_leaf AS (
        SELECT DISTINCT up.leaf FROM up
        JOIN cards other ON other.assignee_session_id IN (up.sid, up.parent)
        WHERE other.id<>${card.id} AND NOT other.archived
      ), tree AS (
        SELECT session_id FROM sessions WHERE session_id=${root} OR (card_id=${card.id}
          AND session_id NOT IN (SELECT leaf FROM foreign_leaf))
        UNION
        SELECT child.session_id FROM sessions child JOIN tree parent ON child.caller_session_id=parent.session_id
        WHERE NOT EXISTS (SELECT 1 FROM cards other WHERE other.assignee_session_id=child.session_id
          AND other.id<>${card.id} AND NOT other.archived)
      )
      SELECT c.id AS "cardId",c.number AS "cardNumber",c.title AS "cardTitle",c.version AS "cardVersion",
        c.status AS "cardStatus",c.blocked_kind AS "blockedKind",
        c.assignee_kind='agent' AND c.assignee_session_id IS NULL AS "unclaimed",
        (EXTRACT(EPOCH FROM c.status_changed_at)*1000000)::bigint::text AS "statusEpochUs",
        c.status_changed_at<=${new Date(now - CARD_EXECUTION_START_TIMEOUT_MS)} AND (r.session_id IS NULL OR EXISTS(
          SELECT 1 FROM folder_operations op WHERE op.target_kind='card' AND op.target_id=c.id AND op.operation_type='set_card_status'
            AND op.payload_json->>'status'='running' AND op.created_at>=c.status_changed_at)) AS "statusGraceElapsed",
        COALESCE(r.session_id,'') AS "rootSessionId",COALESCE(r.status,'missing') AS "rootStatus",r.termination_reason AS "rootTerminationReason",
        r.termination_detail AS "rootTerminationDetail", r.termination_event_id AS "rootTerminationEventId", r.metadata AS "rootMetadata",
        EXISTS(SELECT 1 FROM tree t JOIN sessions s USING(session_id)
          WHERE s.session_id<>r.session_id AND s.status = ANY(${sql.array(ACTIVE_SESSION_STATUSES)}::text[])) AS "activeDescendants",
        EXISTS(SELECT 1 FROM tree t JOIN sessions s USING(session_id)
          WHERE s.status = ANY(${sql.array(ACTIVE_SESSION_STATUSES)}::text[])) AS "activeTree",
        EXISTS(SELECT 1 FROM events bg JOIN tree t ON t.session_id=bg.session_id
          WHERE bg.event_type IN ('claude_runtime_task_started','claude_runtime_task_created')
            AND bg.created_at>${new Date(now - BACKGROUND_TASK_RETENTION_CEILING_MS)}
            AND COALESCE(bg.payload->>'task_id','')<>''
            AND NOT EXISTS(SELECT 1 FROM events done
              WHERE done.session_id=bg.session_id AND done.id>bg.id AND (
                (done.event_type IN ('claude_runtime_task_completed','claude_runtime_task_notification')
                  AND done.payload->>'task_id'=bg.payload->>'task_id')
                OR (done.event_type='claude_runtime_task_updated'
                  AND done.payload->>'task_id'=bg.payload->>'task_id'
                  AND done.payload->'patch'->>'status' IN ('completed','failed','stopped','killed','deleted'))
                OR (done.event_type='session_ended'
                  AND COALESCE(done.payload->>'termination_reason','') NOT IN ('','completed','completed_ok'))
              ))) AS "activeBackgroundTasks",
        EXISTS(SELECT 1 FROM session_deliveries d JOIN tree t ON t.session_id=d.target_session_id
          WHERE d.aggregate_state='pending' AND d.created_at>${new Date(now - PENDING_DELIVERY_FAILURE_CEILING_MS)}) AS "pendingDeliveries",
        (SELECT CASE WHEN latest_comment.delivered_at IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM folder_operations op
            WHERE op.target_id=c.id AND op.actor_session_id=r.session_id AND op.created_at>latest_comment.created_at
          ) THEN latest_comment.id ELSE NULL END
          FROM (SELECT id,delivered_at,created_at FROM card_comments
            WHERE card_id=c.id AND c.status<>'cancelled' AND author_kind='user' ORDER BY created_at DESC,id DESC LIMIT 1) latest_comment
        ) AS "unhandledCommentId",
        EXISTS(SELECT 1 FROM tree t JOIN sessions s USING(session_id)
          WHERE s.session_id<>r.session_id AND s.status IN ('completed','error','interrupted')
            AND s.notify_completion IS DISTINCT FROM FALSE
            AND s.termination_event_id IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM session_deliveries d WHERE d.relation_key='child_session:'||s.session_id||':'||s.termination_event_id)
            AND NOT EXISTS(SELECT 1 FROM session_delivery_relation_consumptions consumed
              WHERE consumed.relation_key='child_session:'||s.session_id||':'||s.termination_event_id)
            AND EXISTS(SELECT 1 FROM event_ingress_receipts receipt WHERE receipt.session_id=s.session_id
              AND receipt.event_id=s.termination_event_id AND receipt.created_at>${new Date(now - COMPLETION_REGISTRATION_FAILURE_CEILING_MS)})) AS "unregisteredCompletions",
        EXISTS(SELECT 1 FROM event_ingress_receipts receipt WHERE receipt.session_id=r.session_id
          AND receipt.event_id=r.termination_event_id AND receipt.created_at>c.status_changed_at) AS "rootEndedAfterStatus",
        EXISTS(SELECT 1 FROM card_execution_requests request WHERE request.card_id=c.id AND request.state='pending') AS "pendingExecution",
        EXISTS(SELECT 1 FROM session_deliveries d WHERE d.target_session_id=r.session_id
          AND d.delivery_id='card-reminder:'||c.id||':stalled:'||(EXTRACT(EPOCH FROM c.status_changed_at)*1000000)::bigint::text||':'||r.session_id
          AND d.aggregate_state='consumed' AND d.consumed_at IS NOT NULL
          AND d.consumed_at <= (SELECT receipt.created_at FROM event_ingress_receipts receipt
            WHERE receipt.session_id=r.session_id AND receipt.event_id=r.termination_event_id ORDER BY receipt.created_at DESC LIMIT 1)) AS "stalledReminderConsumed",
        (SELECT receipt.created_at FROM event_ingress_receipts receipt WHERE receipt.session_id=r.session_id
          AND receipt.event_id=r.termination_event_id ORDER BY receipt.created_at DESC LIMIT 1) AS "lastRootTurnEndedAt",
        latest_delivery.delivery_id AS "latestRootDeliveryId",
        latest_delivery.aggregate_state='consumed' AS "latestRootDeliveryConsumed"
      FROM cards c LEFT JOIN sessions r ON r.session_id=${root}
      LEFT JOIN LATERAL (
          SELECT delivery.delivery_id,delivery.aggregate_state FROM session_deliveries delivery
          WHERE delivery.target_session_id=r.session_id
            AND delivery.created_at<=(SELECT receipt.created_at FROM event_ingress_receipts receipt
              WHERE receipt.session_id=r.session_id AND receipt.event_id=r.termination_event_id
              ORDER BY receipt.created_at DESC LIMIT 1)
          ORDER BY delivery.created_at DESC,delivery.enqueue_sequence DESC LIMIT 1
      ) latest_delivery ON TRUE
      WHERE c.id=${card.id} AND NOT c.archived`;
    if (rows[0]) result.push({ ...rows[0], pendingModelFallback: hasPendingSessionModelFallback(rows[0].rootMetadata) });
  }
  return result;
}
