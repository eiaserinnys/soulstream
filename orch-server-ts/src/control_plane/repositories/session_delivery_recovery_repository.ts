import type {
  SessionDeliveryRow,
} from "@soulstream/wire-schema/session-delivery";
import type {
  SqlClient,
} from "../control_plane_types.js";
import { appendSessionDeliveryAttempt } from
  "./session_delivery_attempt_repository.js";
import { markSessionDeliveryConsumed } from
  "./session_delivery_consumption_transition.js";
import { discardSessionDeliveryNotificationProjections } from
  "./session_delivery_notification_projection_repository.js";
import {
  attemptOutcomeFor,
  deliveryRetryOrDeadLetterSet,
  DELIVERY_MAX_AGE_MS,
} from "./session_delivery_retry_policy.js";
import { settleTerminalTargetCompletionDeliveries } from
  "./session_delivery_terminal_target_transition.js";

export interface QueuedDeliveryRecoveryScan {
  recoveryNodeId: string;
  /**
   * How long a node's heartbeat may lag before its sessions count as dead.
   *
   * A duration, not an instant: `last_seen_at` and this bound used to come
   * from two different node clocks with no database term between them, so a
   * 7.45s skew shrank the threshold and let a live node's queued deliveries be
   * claimed by another node (260820 incident).
   */
  staleNodeAfterMs: number;
  /** How long a delivery may sit queued before any node may recover it. */
  queuedAfterMs: number;
}

export interface PendingImmediateDeliveryRow extends SessionDeliveryRow {
  webhook_retry_expired: boolean;
  target_worktree_id: string | null;
  target_worktree_state: string | null;
}

export function isRemovedTargetWorktree(
  worktreeId: string | null,
  worktreeState: string | null,
): boolean {
  return worktreeId !== null && (worktreeState === null || worktreeState === "removed");
}
/**
 * Owns the short-lived attempt token used while a worker checks the Claude
 * transcript for a previously queued delivery.
 *
 * Transcript I/O cannot run inside a PostgreSQL transaction. Moving queued
 * rows to a token-fenced `claimed` state first prevents two recovery workers from
 * independently deciding to replay the same SDK input.
 */
export class SessionDeliveryRecoveryRepository {
  constructor(private readonly sql: SqlClient) {}

  async claimPendingImmediateIntentsForNode(
    nodeId: string,
    attemptToken: string,
    limit = 100,
    attemptTtlMs = 15_000,
    excludeDeliveryIds: string[] = [],
  ): Promise<PendingImmediateDeliveryRow[]> {
    return await withRecoveryTransaction(this.sql, async (transaction) => {
      return await transaction<PendingImmediateDeliveryRow[]>`
        WITH due AS MATERIALIZED (
          SELECT delivery.delivery_id, target.worktree_id AS target_worktree_id,
            worktree.state AS target_worktree_state
          FROM session_deliveries AS delivery
          JOIN sessions AS target
            ON target.session_id = delivery.target_session_id
          LEFT JOIN worktrees AS worktree ON worktree.id = target.worktree_id
          WHERE target.node_id = ${nodeId}
            AND delivery.state = 'pending'
            AND delivery.next_attempt_at <= NOW()
            AND NOT (delivery.delivery_id = ANY(${excludeDeliveryIds}::text[]))
          ORDER BY delivery.enqueue_sequence
          FOR UPDATE OF delivery SKIP LOCKED
          LIMIT ${limit}
        ), claimed AS (
          UPDATE session_deliveries AS delivery
          SET
            state = 'claimed',
            claimed_at = NOW(),
            dispatching_at = CASE WHEN delivery.source = 'external' AND delivery.payload #>> '{caller_info,transport}' = 'webhook' THEN NULL ELSE delivery.dispatching_at END,
            attempt_token = ${attemptToken},
            attempt_expires_at = NOW()
              + (${attemptTtlMs}::double precision * INTERVAL '1 millisecond'),
            updated_at = NOW()
          FROM due
          WHERE delivery.delivery_id = due.delivery_id
            AND delivery.state = 'pending'
          RETURNING delivery.*
        )
        SELECT claimed.*, due.target_worktree_id, due.target_worktree_state,
          (claimed.source = 'external' AND claimed.payload #>> '{caller_info,transport}' = 'webhook'
            AND claimed.created_at <= NOW() - (${DELIVERY_MAX_AGE_MS}::double precision * INTERVAL '1 millisecond'))
          IS TRUE AS webhook_retry_expired
        FROM claimed
        JOIN due ON due.delivery_id = claimed.delivery_id
        ORDER BY claimed.enqueue_sequence
      `;
    });
  }

  async claimRecoverableCompletionDeliveries(
    attemptToken: string,
    limit = 100,
    attemptTtlMs = 15_000,
  ): Promise<SessionDeliveryRow[]> {
    return await withRecoveryTransaction(this.sql, async (transaction) => {
      await settleTerminalTargetCompletionDeliveries(transaction);
      const superseded = await transaction<Array<{ delivery_id: string }>>`
        WITH ranked AS (
          SELECT delivery_id,
            ROW_NUMBER() OVER (
              PARTITION BY target_session_id, payload->>'followup_key'
              ORDER BY
                CASE WHEN jsonb_typeof(payload->'followup_attempt') = 'number'
                  THEN (payload->>'followup_attempt')::integer ELSE 1 END DESC,
                created_at DESC,
                enqueue_sequence DESC
            ) AS followup_rank
          FROM session_deliveries
          WHERE intent = 'runtime_followup'
            AND source = 'claude_runtime_task_followup'
            AND state = 'pending'
            AND payload->>'followup_key' IS NOT NULL
        )
        UPDATE session_deliveries AS delivery
        SET state = 'superseded', aggregate_state = 'consumed',
            consumed_at = NOW(),
            consumed_reason = 'superseded by newer runtime follow-up',
            superseded_at = NOW(), updated_at = NOW()
        FROM ranked
        WHERE delivery.delivery_id = ranked.delivery_id
          AND ranked.followup_rank > 1
          AND delivery.state = 'pending'
        RETURNING delivery.delivery_id
      `;
      await discardSessionDeliveryNotificationProjections(
        transaction as unknown as SqlClient,
        superseded.map((row) => row.delivery_id),
      );
      return await transaction<SessionDeliveryRow[]>`
        WITH due AS (
          SELECT delivery.delivery_id, delivery.target_session_id, delivery.next_attempt_at,
                 delivery.created_at, delivery.enqueue_sequence
          FROM session_deliveries AS delivery
          WHERE (
            (delivery.intent = 'completion_notification'
              AND delivery.source = 'completion_notifier')
            OR (delivery.intent = 'runtime_followup'
              AND delivery.source = 'claude_runtime_task_followup')
            OR delivery.intent IN ('durable_next_turn', 'human_live_steer')
          )
            AND delivery.state = 'pending'
            AND delivery.next_attempt_at <= NOW()
          ORDER BY delivery.next_attempt_at, delivery.created_at, delivery.enqueue_sequence
          FOR UPDATE OF delivery SKIP LOCKED
          LIMIT ${limit}
        ), deferred AS (
          UPDATE session_deliveries
          SET ${deliveryRetryOrDeadLetterSet(transaction as unknown as SqlClient, {
            reason: "no_current_target", retryState: "pending",
          })}
          WHERE delivery_id IN (SELECT delivery_id FROM due WHERE target_session_id IS NULL)
          RETURNING delivery_id, attempt_token, payload_hash, aggregate_state
        ), attempts AS (
          INSERT INTO session_delivery_attempts
            (delivery_id, attempt_number, attempt_token, payload_hash, outcome, reason)
          SELECT d.delivery_id, COALESCE((SELECT MAX(a.attempt_number) + 1
            FROM session_delivery_attempts a WHERE a.delivery_id = d.delivery_id), 1),
            d.attempt_token, d.payload_hash,
            CASE WHEN d.aggregate_state = 'dead_letter' THEN 'rejected' ELSE 'retryable' END,
            'no_current_target'
          FROM deferred d
        ), claimed AS (
          UPDATE session_deliveries
          SET state = 'claimed', claimed_at = NOW(), attempt_token = ${attemptToken},
              dispatching_at = CASE WHEN source = 'external' AND payload #>> '{caller_info,transport}' = 'webhook' THEN NULL ELSE dispatching_at END,
              attempt_expires_at = NOW() + (${attemptTtlMs}::double precision * INTERVAL '1 millisecond'),
              updated_at = NOW()
          WHERE delivery_id IN (SELECT delivery_id FROM due WHERE target_session_id IS NOT NULL)
          RETURNING *
        )
        SELECT claimed.* FROM claimed JOIN due USING (delivery_id)
        ORDER BY due.next_attempt_at, due.created_at, due.enqueue_sequence
      `;
    });
  }

  async claimQueuedAfterNodeRestart(
    nodeId: string,
    attemptToken: string,
    limit = 100,
    attemptTtlMs = 15_000,
    includeDelivered = false,
    queuedBeforeMs?: number | null,
  ): Promise<SessionDeliveryRow[]> {
    return await this.claimQueued(
      attemptToken,
      limit,
      attemptTtlMs,
      { startupNodeId: nodeId, includeDelivered, queuedBeforeMs },
    );
  }

  async claimRecoverableQueued(
    scan: QueuedDeliveryRecoveryScan,
    attemptToken: string,
    limit = 100,
    attemptTtlMs = 15_000,
  ): Promise<SessionDeliveryRow[]> {
    return await this.claimQueued(
      attemptToken,
      limit,
      attemptTtlMs,
      { scan },
    );
  }

  async markDeliveredFromTranscript(
    deliveryId: string,
    attemptToken: string,
    assistantMessageUuid: string,
  ): Promise<SessionDeliveryRow | null> {
    return await withRecoveryTransaction(this.sql, async (transaction) => {
      const receiptId = `transcript:${assistantMessageUuid}`;
      const rows = await transaction<SessionDeliveryRow[]>`
        UPDATE session_deliveries
        SET
          state = 'delivered', aggregate_state = 'delivered',
          caller_turn_id = ${receiptId},
          target_receipt_id = ${receiptId}, target_receipt_at = NOW(),
          delivered_at = COALESCE(delivered_at, NOW()),
          attempt_token = NULL,
          attempt_expires_at = NULL,
          last_error = 'worker_restart_transcript_reconciled',
          updated_at = NOW()
        WHERE delivery_id = ${deliveryId}
          AND state = 'claimed'
          AND attempt_token = ${attemptToken}
        RETURNING *
      `;
      const delivered = rows[0] ?? null;
      if (!delivered) return null;
      const consumed = await markSessionDeliveryConsumed(
        transaction as unknown as SqlClient,
        deliveryId,
        receiptId,
      );
      if (!consumed) {
        throw new Error(
          `Transcript-proven delivery ${deliveryId} did not reach consumed`,
        );
      }
      // Preserve the legacy wire contract for old soul-server callers. The
      // transaction is durably consumed, but the legacy action still reports
      // the delivered proof that old callers understand.
      return delivered;
    });
  }

  async deferQueuedTranscriptCheck(
    deliveryId: string,
    attemptToken: string,
    error: string,
    retryDelayMs: number,
  ): Promise<SessionDeliveryRow | null> {
    return await withRecoveryTransaction(this.sql, async (transaction) => {
      const rows = await transaction<SessionDeliveryRow[]>`
        UPDATE session_deliveries
        SET ${deliveryRetryOrDeadLetterSet(transaction as unknown as SqlClient, {
          reason: error,
          retryState: "queued",
          retryDelayMs,
          // Re-checking whether a transcript has settled is a liveness probe,
          // not a delivery attempt.
          spendsAttempt: false,
        })}
        WHERE delivery_id = ${deliveryId}
          AND state = 'claimed'
          AND attempt_token = ${attemptToken}
        RETURNING *
      `;
      const row = rows[0];
      if (!row) return null;
      // Probes stay out of the attempt ledger unless one of them ends the
      // delivery; a one-second poll would otherwise bury the real attempts.
      if (row.aggregate_state === "dead_letter") {
        await appendSessionDeliveryAttempt(transaction as unknown as SqlClient, {
          deliveryId,
          outcome: attemptOutcomeFor(row),
          reason: error,
          attemptToken,
        });
      }
      return row;
    });
  }

  private async claimQueued(
    attemptToken: string,
    limit: number,
    attemptTtlMs: number,
    mode: {
      startupNodeId?: string;
      scan?: QueuedDeliveryRecoveryScan;
      includeDelivered?: boolean;
      /**
       * 그 노드의 지금 연결 등록 시각(orch 시계, epoch ms). 있으면 이 시각
       * 이전에 queued된 행만 잡는다. 이번 연결 뒤 새 프로세스가 직접 접수한
       * 배달을 부팅 복구가 불확실로 닫지 않게 한다(7edad0de, 카드 #1745).
       */
      queuedBeforeMs?: number | null;
    },
  ): Promise<SessionDeliveryRow[]> {
    const startupNodeId = mode.startupNodeId ?? null;
    const scan = mode.scan;
    const queuedBeforeMs = mode.queuedBeforeMs ?? null;
    const rows = await this.sql<SessionDeliveryRow[]>`
      WITH recoverable AS MATERIALIZED (
        SELECT delivery.delivery_id
        FROM session_deliveries AS delivery
        WHERE (
          delivery.state = 'queued'
          OR (${mode.includeDelivered ?? false} AND delivery.state = 'delivered')
        )
          AND delivery.aggregate_state NOT IN ('consumed', 'dead_letter')
          AND delivery.next_attempt_at <= NOW()
          AND (
            (
              ${startupNodeId}::text IS NOT NULL
              AND (
                delivery.target_session_id IS NULL
                OR EXISTS (
                  SELECT 1
                  FROM sessions AS target
                  WHERE target.session_id = delivery.target_session_id
                    AND target.node_id = ${startupNodeId}
                )
              )
            )
            OR (
              ${startupNodeId}::text IS NULL
              AND (
                delivery.target_session_id IS NULL
                OR NOT EXISTS (
                  SELECT 1
                  FROM sessions AS target
                  WHERE target.session_id = delivery.target_session_id
                )
                OR EXISTS (
                  SELECT 1
                  FROM sessions AS target
                  JOIN soulstream_node_heartbeats AS heartbeat
                    ON heartbeat.node_id = target.node_id
                  WHERE target.session_id = delivery.target_session_id
                    AND heartbeat.last_seen_at < NOW()
                      - (${scan?.staleNodeAfterMs ?? null}::double precision * INTERVAL '1 millisecond')
                )
                OR delivery.queued_at <= NOW()
                  - (${scan?.queuedAfterMs ?? null}::double precision * INTERVAL '1 millisecond')
              )
            )
          )
          AND (
            ${queuedBeforeMs}::double precision IS NULL
            OR delivery.queued_at < to_timestamp(${queuedBeforeMs}::double precision / 1000.0)
          )
        ORDER BY delivery.next_attempt_at, delivery.queued_at, delivery.delivery_id
        FOR UPDATE OF delivery SKIP LOCKED
        LIMIT ${limit}
      )
      UPDATE session_deliveries AS delivery
      SET
        state = 'claimed',
        attempt_token = ${attemptToken},
        attempt_expires_at = NOW() + (${attemptTtlMs}::double precision * INTERVAL '1 millisecond'),
        updated_at = NOW()
      FROM recoverable
      WHERE delivery.delivery_id = recoverable.delivery_id
        AND (
          delivery.state = 'queued'
          OR (${mode.includeDelivered ?? false} AND delivery.state = 'delivered')
        )
        AND delivery.aggregate_state NOT IN ('consumed', 'dead_letter')
      RETURNING delivery.*
    `;
    return rows;
  }
}

async function withRecoveryTransaction<T>(
  sql: SqlClient,
  operation: (transaction: SqlClient) => Promise<T>,
): Promise<T> {
  const begin = (sql as SqlClient & {
    begin?: (callback: (transaction: SqlClient) => Promise<T>) => Promise<T>;
  }).begin;
  return begin ? await begin.call(sql, operation) : await operation(sql);
}
