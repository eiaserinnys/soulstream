import { requireAttached } from "../../cards/detached_session.js";
import { resolveAgentEffectivePermission } from "../../session/agent_effective_permission.js";
import { effectiveSessionPerson } from "../../session/effective_session_person.js";
import type {
  RecordObservedChildCompletionBatchResult,
  RecordObservedChildCompletionParams,
  RecordObservedChildCompletionResult,
  RecordSessionDeliveryRelationConsumptionParams,
  RecordSessionDeliveryRelationConsumptionResult,
  RegisterSessionDeliveryParams,
  RegisterSessionDeliveryResult,
  SessionDeliveryRelationConsumptionRow,
  SessionDeliveryRow,
} from "@soulstream/wire-schema/session-delivery";
import type { RegisterSessionDeliveryRequest } from "@soulstream/mcp-contract";
import type {
  SqlClient,
} from "../control_plane_types.js";
import { deliveryPayloadsMatchIgnoringCallerAgentNode } from
  "@soulstream/wire-schema/delivery";
import { asPostgresJsonValue } from "../repository_helpers.js";
import { appendSessionDeliveryAttempt } from
  "./session_delivery_attempt_repository.js";
import { discardSessionDeliveryNotificationProjections } from
  "./session_delivery_notification_projection_repository.js";
import {
  readRuntimeFollowupCandidate,
  registerRuntimeFollowupDelivery,
} from "./session_delivery_runtime_followup_repository.js";
import { isTerminalSessionStatus } from "../../session/session_status.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { assertMessageRecipient } from "../../settings/messaging_policy.js";
import { SessionResourceAccessError } from "../../session/session_resource_access.js";
import {
  insertSessionDeliveryRow,
  markDeliveryIdentityConflict,
} from "./session_delivery_identity_repository.js";

export { compareRuntimeFollowupCandidates } from
  "./session_delivery_runtime_followup_repository.js";

export async function registerSessionDelivery(
  sql: SqlClient,
  params: RegisterSessionDeliveryRequest,
  authenticatedWorkerDelivery = false,
  onInserted?: (sql: SqlClient, deliveryId: string) => Promise<void>,
  onMatched?: (sql: SqlClient, deliveryId: string) => Promise<void>,
): Promise<RegisterSessionDeliveryResult> {
  return await withTransaction(sql, async (transaction) => {
    const runtimeFollowup = readRuntimeFollowupCandidate(params);
    if (runtimeFollowup) {
      if (onMatched) {
        throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Attributed steering requires an ordinary delivery", 403);
      }
      return await registerRuntimeFollowupDelivery(
        transaction,
        params,
        runtimeFollowup,
      );
    }
    if (params.source === "card_execution" && params.deliveryId.startsWith("card-execution:")) {
      // Late worker commands enter here even when the detach stop has already completed.
      await transaction`SELECT session_id FROM sessions WHERE session_id=${params.targetSessionId} FOR SHARE`;
      const [request] = await transaction<{ card_id: string }[]>`
        SELECT card_id FROM card_execution_requests
        WHERE id=${params.deliveryId.slice("card-execution:".length)} AND session_id=${params.targetSessionId}
      `;
      if (request) await requireAttached(transaction, request.card_id, params.targetSessionId);
    }
    const caller = params.payload.caller_info;
    const messageSource = params.source === "user_message" || params.source === "external_mcp";
    if (params.intent === "human_live_steer" && messageSource
      && isRecord(caller) && caller.source === "agent") {
      // Re-evaluate the relationship from stored identities, independent of forwarded flags.
      const sender = typeof caller.caller_session_id === "string" ? caller.caller_session_id : null;
      const [owner] = await transaction<{ allowed: boolean; team:boolean }[]>
        `SELECT (u.is_admin OR u.id = target.person) AS allowed, false AS team
         FROM sessions s JOIN users u ON u.id=${effectiveSessionPerson(transaction)} AND NOT u.disabled
         CROSS JOIN (SELECT COALESCE(${effectiveSessionPerson(transaction)},s.created_by_user_id) AS person FROM sessions s WHERE s.session_id=${params.targetSessionId}) target
         WHERE s.session_id=${sender}
         UNION ALL
         SELECT false, true FROM sessions WHERE session_id=${sender} AND pas_kind='team'`;
      const allowed = owner?.team && sender ? !(await resolveAgentEffectivePermission(transaction, sender)).access.restricted : owner?.allowed;
      const restricted = !allowed || (authenticatedWorkerDelivery && caller.restricted_messaging === true);
      // Team-launched children still have a stored caller chain after the
      // creator leaves. Use it under restricted messaging rules.
      const knownSender = owner || (sender && (await resolveAgentEffectivePermission(transaction, sender)).teamLaunch);
      await assertMessageRecipient(transaction, knownSender ? sender : null, params.targetSessionId, restricted);
    }
    let consumption: SessionDeliveryRelationConsumptionRow | undefined;
    let detached = false;
    if (isChildCompletionRelation(params)) {
      const { sourceSessionId, targetSessionId, producerTerminalRevision } = params;
      if (sourceSessionId && targetSessionId) {
        // Match detach's lock order. A separate read below sees any detach we waited for.
        await transaction`
          SELECT session_id FROM sessions
          WHERE session_id IN (${sourceSessionId}, ${targetSessionId})
          ORDER BY session_id FOR SHARE
        `;
      }
      await lockRelation(transaction, params.relationKey);
      if (sourceSessionId && targetSessionId) {
        const revision = producerTerminalRevision && /^\d+$/.test(producerTerminalRevision)
          ? producerTerminalRevision : null;
        const matches = await transaction`
          SELECT 1 FROM card_detached_sessions h
          JOIN card_detached_sessions c ON c.card_id=h.card_id AND c.detached_at=h.detached_at
          WHERE h.session_id=${sourceSessionId} AND c.session_id=${targetSessionId}
            AND (c.stop_confirmed_at IS NULL OR c.stopped_event_id IS NOT NULL)
            AND (h.stop_confirmed_at IS NULL OR h.stopped_event_id >= ${revision}::numeric)
          LIMIT 1
        `;
        detached = matches.length > 0;
      }
      const rows = await transaction<SessionDeliveryRelationConsumptionRow[]>`
        SELECT *
        FROM session_delivery_relation_consumptions
        WHERE relation_key = ${params.relationKey}
      `;
      consumption = rows[0];
    }
    if (
      consumption &&
      consumption.completion_id !== (params.completionId ?? null)
    ) {
      throw new Error(
        `Completion relation identity conflict: ${params.relationKey}`,
      );
    }
    const insertedRows = await insertSessionDeliveryRow(
      transaction,
      params,
      consumption,
    );
    const inserted = insertedRows[0];
    if (inserted) {
      await onInserted?.(transaction, inserted.delivery_id);
      const row = detached ? await consumeDetachedCompletion(transaction, inserted) : inserted;
      return { row, inserted: true, conflict: false };
    }

    const existingRows = await transaction<SessionDeliveryRow[]>`
      SELECT *
      FROM session_deliveries
      WHERE delivery_id = ${params.deliveryId}
         OR relation_key = ${params.relationKey}
      ORDER BY CASE WHEN delivery_id = ${params.deliveryId} THEN 0 ELSE 1 END
      LIMIT 1
    `;
    const existing = existingRows[0];
    if (!existing) {
      throw new Error(
        `Delivery disappeared after registration conflict: ${params.deliveryId}`,
      );
    }
    const conflict =
      existing.delivery_id !== params.deliveryId ||
      existing.relation_key !== params.relationKey ||
      existing.intent !== params.intent ||
      existing.completion_id !== (params.completionId ?? null) ||
      // 해시가 달라도 caller_info.agent_node만 다르면 같은 전달의 재전송이다.
      // 그 값은 요청 순간 노드 등록부 조회 결과라 재시작 직후 ""였다가 노드가
      // 붙으면 노드 id가 된다. 저장된 해시와 payload는 건드리지 않고 기존 행을 돌려준다.
      (existing.payload_hash !== params.payloadHash
        && !deliveryPayloadsMatchIgnoringCallerAgentNode(
          existing.payload,
          params.payload,
        ));
    const revive = params.reviveDeadLetter === true;
    if (onMatched && !conflict) await onMatched(transaction, existing.delivery_id);
    if (detached && existing.relation_key === params.relationKey
      && existing.source_session_id === params.sourceSessionId
      && existing.target_session_id === params.targetSessionId
      && (!conflict || (revive && isDeadLetterRow(existing)))) {
      const row = await consumeDetachedCompletion(transaction, existing);
      return { row, inserted: false, conflict: false };
    }
    if (!conflict && !(revive && isDeadLetterRow(existing))) {
      return { row: existing, inserted: false, conflict: false };
    }

    let current = existing;
    if (conflict && !(revive && isDeadLetterRow(existing))) {
      current = (await markDeliveryIdentityConflict(transaction, existing))
        ?? existing;
    }
    if (
      revive
      && current.relation_key === params.relationKey
      && isDeadLetterRow(current)
    ) {
      // 보낸 쪽이 같은 신원으로 명시한 되살림이다. 새 내용이 이기고 재시도
      // 예산(횟수와 나이)을 처음부터 다시 받는다. consumed/superseded는 닿지 않는다.
      const revivedRows = await transaction<SessionDeliveryRow[]>`
        UPDATE session_deliveries
        SET state = 'pending', aggregate_state = 'pending',
            payload_hash = ${params.payloadHash},
            payload = ${transaction.json(asPostgresJsonValue(params.payload))},
            completion_id = ${params.completionId ?? null},
            intent = ${params.intent}, source = ${params.source},
            attempt_count = 0, next_attempt_at = NOW(), created_at = NOW(),
            attempt_token = NULL, attempt_expires_at = NULL,
            claimed_at = NULL, dispatching_at = NULL, queued_at = NULL,
            delivered_at = NULL, target_receipt_id = NULL,
            target_receipt_at = NULL, last_error = NULL,
            dead_letter_reason = NULL, dead_lettered_at = NULL,
            updated_at = NOW()
        WHERE delivery_id = ${current.delivery_id}
          AND state NOT IN ('consumed', 'superseded')
          AND (state = 'uncertain' OR aggregate_state = 'dead_letter')
        RETURNING *
      `;
      if (revivedRows[0]) {
        // 알림 outbox 행(dead_letter/discarded, 때로는 published)이 남아 있으면
        // 다음 stage가 "notification outbox already exists"로 막히고, 남은 행의
        // payload도 새 내용과 어긋난다. 되살린 delivery 행을 먼저 갱신한 같은
        // 트랜잭션에서(락 순서: delivery 다음 outbox) 지워 새로 stage되게 한다.
        // 이 outbox를 참조하는 FK나 표는 없다.
        await transaction`
          DELETE FROM session_delivery_notification_outbox
          WHERE delivery_id = ${current.delivery_id}
        `;
        await appendSessionDeliveryAttempt(transaction, {
          deliveryId: current.delivery_id,
          outcome: "retryable",
          reason: "delivery revived by sender",
        });
        return { row: revivedRows[0], inserted: false, conflict: false };
      }
    }
    return { row: current, inserted: false, conflict };
  });
}

function isDeadLetterRow(row: SessionDeliveryRow): boolean {
  return row.state !== "consumed"
    && row.state !== "superseded"
    && (row.state === "uncertain" || row.aggregate_state === "dead_letter");
}

export async function getSessionDeliveryRelationConsumption(
  sql: SqlClient,
  relationKey: string,
): Promise<SessionDeliveryRelationConsumptionRow | null> {
  const rows = await sql<SessionDeliveryRelationConsumptionRow[]>`
    SELECT *
    FROM session_delivery_relation_consumptions
    WHERE relation_key = ${relationKey}
  `;
  return rows[0] ?? null;
}

export async function recordSessionDeliveryRelationConsumed(
  sql: SqlClient,
  params: RecordSessionDeliveryRelationConsumptionParams,
): Promise<RecordSessionDeliveryRelationConsumptionResult> {
  return await withTransaction(sql, async (transaction) =>
    await recordRelationConsumedInTransaction(transaction, params));
}

/**
 * Commits the observation tombstone against the exact child revision exposed
 * to the caller. The child row remains share-locked until the relation write
 * commits, so excerpt construction cannot race a later terminal revision into
 * a mismatched tombstone.
 */
export async function recordObservedChildCompletion(
  sql: SqlClient,
  params: RecordObservedChildCompletionParams,
): Promise<RecordObservedChildCompletionResult> {
  const result = await recordObservedChildCompletions(sql, [params]);
  return result.status;
}

/**
 * Validates every child revision before writing any tombstone, then records
 * the whole observation set in the same transaction. A stale member aborts
 * the batch without partially consuming another child returned by the same
 * query.
 */
export async function recordObservedChildCompletions(
  sql: SqlClient,
  params: RecordObservedChildCompletionParams[],
): Promise<RecordObservedChildCompletionBatchResult> {
  return await withTransaction(sql, async (transaction) => {
    const validationOrder = [...params].sort((left, right) =>
      left.childSessionId.localeCompare(right.childSessionId)
      || left.relationKey.localeCompare(right.relationKey));
    if (!params.length) return { status: "recorded" };
    const children = await transaction<Array<{
      session_id: string; caller_session_id: string | null;
      status: string | null; last_event_id: number | null;
    }>>`
      SELECT s.session_id, s.caller_session_id, s.status, s.last_event_id
      FROM unnest(${transaction.array(validationOrder.map(p => p.childSessionId))}::text[])
        WITH ORDINALITY AS input(id, ord)
      JOIN sessions s ON s.session_id = input.id
      ORDER BY input.ord FOR SHARE OF s`;
    const byId = new Map(children.map(child => [child.session_id, child]));
    for (const observation of validationOrder) {
      const child = byId.get(observation.childSessionId);
      if (!child) {
        return {
          status: "not_found",
          childSessionId: observation.childSessionId,
        };
      }
      if (child.caller_session_id !== observation.callerSessionId) {
        return {
          status: "not_child_caller",
          childSessionId: observation.childSessionId,
        };
      }
      if (!isTerminalStatus(child.status)) {
        return {
          status: "not_terminal",
          childSessionId: observation.childSessionId,
        };
      }
      if (child.last_event_id === null) {
        return {
          status: "missing_terminal_revision",
          childSessionId: observation.childSessionId,
        };
      }
      if (child.last_event_id !== observation.observedRevision) {
        return {
          status: "revision_mismatch",
          childSessionId: observation.childSessionId,
        };
      }
    }

    const writeOrder = [...params].sort((left, right) =>
      left.relationKey.localeCompare(right.relationKey));
    const unique = new Map<string, RecordObservedChildCompletionParams>();
    for (const observation of writeOrder) {
      const prior = unique.get(observation.relationKey);
      if (prior && prior.completionId !== observation.completionId) {
        throw new Error(`Completion relation identity conflict: ${observation.relationKey}`);
      }
      unique.set(observation.relationKey, prior ? { ...prior, callerSessionId: observation.callerSessionId } : observation);
    }
    // Keep advisory locks in the same locale order as individual observations.
    const keys = transaction.array([...unique.keys()]);
    await transaction`
      SELECT pg_advisory_xact_lock(hashtextextended(key, 0))
      FROM unnest(${keys}::text[]) WITH ORDINALITY AS input(key, ord) ORDER BY ord`;
    const input = transaction.json([...unique.values()].map(p => ({
      relation_key: p.relationKey, completion_id: p.completionId,
      caller_session_id: p.callerSessionId, consumed_turn_id: p.consumedTurnId,
    })));
    const saved = await transaction<{ relation_key: string }[]>`
      INSERT INTO session_delivery_relation_consumptions AS r
        (relation_key, completion_id, caller_session_id, consumed_turn_id)
      SELECT * FROM jsonb_to_recordset(${input}::jsonb)
        AS i(relation_key text, completion_id text, caller_session_id text, consumed_turn_id text)
      ON CONFLICT (relation_key) DO UPDATE SET caller_session_id = EXCLUDED.caller_session_id
        WHERE r.completion_id = EXCLUDED.completion_id
      RETURNING relation_key`;
    if (saved.length !== unique.size) {
      const recorded = new Set(saved.map(row => row.relation_key));
      const conflict = writeOrder.find(row => !recorded.has(row.relationKey));
      throw new Error(`Completion relation identity conflict: ${conflict?.relationKey}`);
    }
    const consumed = await transaction<{ delivery_id: string }[]>`
      UPDATE session_deliveries d SET state = 'consumed', aggregate_state = 'consumed',
        caller_turn_id = i.turn, target_receipt_id = COALESCE(d.target_receipt_id, i.turn),
        target_receipt_at = COALESCE(d.target_receipt_at, r.consumed_at),
        consumed_at = r.consumed_at, consumed_reason = 'exact relation receipt',
        attempt_token = NULL, attempt_expires_at = NULL, updated_at = NOW()
      FROM session_delivery_relation_consumptions r
      JOIN (SELECT relation_key, consumed_turn_id AS turn FROM jsonb_to_recordset(${input}::jsonb)
        AS x(relation_key text, consumed_turn_id text)) i USING (relation_key)
      WHERE d.relation_key = r.relation_key AND d.completion_id = r.completion_id
        AND (d.state IN ('pending', 'claimed', 'delivered')
          OR (d.intent = 'runtime_followup' AND d.state IN ('dispatching', 'queued')))
      RETURNING d.delivery_id`;
    await discardSessionDeliveryNotificationProjections(transaction, consumed.map(row => row.delivery_id));
    return { status: "recorded" };
  });
}

async function recordRelationConsumedInTransaction(
  transaction: SqlClient,
  params: RecordSessionDeliveryRelationConsumptionParams,
): Promise<RecordSessionDeliveryRelationConsumptionResult> {
  await lockRelation(transaction, params.relationKey);
  const insertedRows =
    await transaction<SessionDeliveryRelationConsumptionRow[]>`
      INSERT INTO session_delivery_relation_consumptions (
        relation_key, completion_id, caller_session_id, consumed_turn_id
      ) VALUES (
        ${params.relationKey}, ${params.completionId},
        ${params.callerSessionId}, ${params.consumedTurnId}
      )
      ON CONFLICT (relation_key) DO NOTHING
      RETURNING *
    `;
  const relationRows = insertedRows[0]
    ? insertedRows
    : await transaction<SessionDeliveryRelationConsumptionRow[]>`
        SELECT *
        FROM session_delivery_relation_consumptions
        WHERE relation_key = ${params.relationKey}
      `;
  const relation = relationRows[0];
  if (
    !relation ||
    relation.completion_id !== params.completionId ||
    relation.caller_session_id !== params.callerSessionId
  ) {
    throw new Error(
      `Completion relation identity conflict: ${params.relationKey}`,
    );
  }
  const consumedRows = await transaction<SessionDeliveryRow[]>`
    UPDATE session_deliveries
    SET
      state = 'consumed',
      aggregate_state = 'consumed',
      caller_turn_id = ${params.consumedTurnId},
      target_receipt_id = COALESCE(target_receipt_id, ${params.consumedTurnId}),
      target_receipt_at = COALESCE(target_receipt_at, ${relation.consumed_at}),
      consumed_at = ${relation.consumed_at},
      consumed_reason = 'exact relation receipt',
      attempt_token = NULL,
      attempt_expires_at = NULL,
      updated_at = NOW()
    WHERE relation_key = ${params.relationKey}
      AND completion_id = ${params.completionId}
      AND (
        state IN ('pending', 'claimed', 'delivered')
        OR (intent = 'runtime_followup' AND state IN ('dispatching', 'queued'))
      )
    RETURNING *
  `;
  await discardSessionDeliveryNotificationProjections(
    transaction,
    consumedRows.map((row) => row.delivery_id),
  );
  return {
    relation,
    relationInserted: Boolean(insertedRows[0]),
    deliveryConsumed: Boolean(consumedRows[0]),
  };
}

function isTerminalStatus(status: string | null): boolean {
  return isTerminalSessionStatus(status ?? undefined);
}

async function lockRelation(sql: SqlClient, relationKey: string): Promise<void> {
  await sql`
    SELECT pg_advisory_xact_lock(hashtextextended(${relationKey}, 0))
  `;
}

async function withTransaction<T>(
  sql: SqlClient,
  operation: (transaction: SqlClient) => Promise<T>,
): Promise<T> {
  if (typeof sql.begin !== "function") {
    return await operation(sql);
  }
  return await sql.begin(async (transaction) =>
    await operation(transaction as unknown as SqlClient)) as T;
}

async function consumeDetachedCompletion(
  sql: SqlClient,
  delivery: SessionDeliveryRow,
): Promise<SessionDeliveryRow> {
  const [updated] = await sql<SessionDeliveryRow[]>`
    UPDATE session_deliveries
    SET state='consumed', aggregate_state='consumed', consumed_at=now(),
        consumed_reason='Child and caller stopped by the same card detach',
        attempt_token=NULL, attempt_expires_at=NULL, updated_at=now()
    WHERE delivery_id=${delivery.delivery_id} AND state NOT IN ('consumed','superseded')
    RETURNING *
  `;
  await discardSessionDeliveryNotificationProjections(sql, [delivery.delivery_id]);
  return updated ?? delivery;
}

function isChildCompletionRelation(
  params: Pick<
    RegisterSessionDeliveryParams,
    "intent" | "completionId" | "relationKey"
  >,
): boolean {
  return (
    params.intent === "completion_notification" &&
    typeof params.completionId === "string" &&
    params.completionId.length > 0 &&
    params.relationKey.startsWith("child_session:")
  );
}
