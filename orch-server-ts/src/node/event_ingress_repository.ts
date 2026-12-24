import type { EventCanonicalExecutionOwnershipProjection, EventSessionEffectApplication } from "@soulstream/wire-schema";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { LiveDbSqlResolver, LivePostgresSql } from "../runtime/live_db_sql.js";
import type {
  EventAppendBatch,
  EventIngressEnvelope,
  EventIngressResult,
  EventSessionEffectResult,
  EventSessionEffect,
} from "./event_ingress_types.js";
import {
  isRetryingFailure,
  type EventIngressDeadLetterStore,
  type PersistedEventIngressDeadLetter,
} from "./event_ingress_dead_letter_store.js";
import {
  classifyEventIngressFailure,
  completedIngressResults,
  EventIngressRetryPolicy,
  type EventIngressRetryPolicyOptions,
} from "./event_ingress_retry_policy.js";
import {
  advanceSessionFeedLastEventId,
  hasFeedSemanticIngressChange,
} from "./event_feed_semantic_watermark.js";
import { EventIngressTransientRetryTrace } from "./event_ingress_transient_trace.js";
import { applySessionStatisticsProjection } from "../usage/session_statistics_projection.js";
import type { ModelCatalogSource } from "../model/model_catalog_source.js";
import {
  decideEventSessionGate,
  gatedSessionCommand,
  sessionCanonicalProjection,
  sessionOwnerMatches,
  type SessionGateRow,
} from "./event_session_gate.js";
import {
  EVENT_SESSION_REJECTION_REASONS,
  recordsDespiteStaleRegistration,
  type EventSessionRejectionReason,
} from "./event_ingress_contract.js";

type QueryRows = readonly Record<string, unknown>[];

export type EventIngressQuerySql = {
  <T extends QueryRows = QueryRows>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
  readonly fragment?: EventIngressSqlFragment;
  // postgres.js serialises a plain JS string bound to a JSONB parameter as a
  // JSON *string*, so JSON.stringify() before the bind double-encodes the value.
  // Callers writing JSONB must route the object through json().
  readonly json: (value: unknown) => unknown;
};

export type EventIngressSqlFragment = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => unknown;

export type EventIngressTransactionSql = EventIngressQuerySql & {
  readonly unsafe?: (query: string) => Promise<unknown>;
  readonly savepoint?: <T>(callback: (sql: EventIngressQuerySql) => Promise<T>) => Promise<T>;
};

export type EventIngressSql = EventIngressQuerySql & {
  begin<T>(callback: (sql: EventIngressTransactionSql) => Promise<T>): Promise<T>;
};

export type EventIngressSqlProvider = {
  resolveSql(): Promise<EventIngressSql>;
};

/**
 * 경고 한 건을 운영 로그로 넘기는 싱크. 첫 인자는 구조화 필드, 둘째 인자는
 * 사람이 읽을 문장이다. 주어지지 않으면 console.warn으로 남긴다.
 */
export type EventIngressWarnSink = (
  fields: Record<string, unknown>,
  message: string,
) => void;

/** 싱크가 없을 때의 기본 경고 경로. 지금까지의 console.warn 모양을 지킨다. */
export const consoleEventIngressWarn: EventIngressWarnSink = (fields) =>
  console.warn(fields);

export type EventSessionEffectApplier = (
  sql: EventIngressQuerySql,
  input: {
    nodeId: string;
    eventId: number;
    envelope: EventIngressEnvelope;
    effect: EventSessionEffect;
    /** 세션 기계가 R1(잇기 되살림)로 판정했다. */
    terminalResume?: boolean;
    warn: EventIngressWarnSink;
  },
) => Promise<EventSessionEffectResult>;

export type EventFeedProjectionApplier = (
  sql: EventIngressQuerySql,
  input: {
    nodeId: string;
    eventId: number;
    envelope: EventIngressEnvelope;
    sessionEffectApplication?: EventSessionEffectResult;
  },
) => Promise<import("./event_feed_projection_applier.js").EventFeedProjectionApplication | null>;

export type EventIngressRepositoryOptions = EventIngressRetryPolicyOptions & {
  /** Prices usage facts at ingest time from the current catalogue file. */
  readonly modelCatalog: ModelCatalogSource;
  /** 없으면 console.warn으로 남긴다. */
  readonly warn?: EventIngressWarnSink;
  /**
   * Session statistics facts were inserted and their transaction committed;
   * lets a stream announce the change. Never called for rolled-back writes.
   */
  readonly onSessionStatisticsFactsInserted?: () => void;
  /** An ingress transaction committed; wakes the event search outbox worker. */
  readonly onEventsCommitted?: () => void;
};

/** One committed transaction's ingress result plus what the stream must announce. */
type CommittedEnvelope = {
  readonly result: EventIngressResult;
  readonly statisticsFactsInserted: boolean;
};

type PendingIngressEntry = {
  index: number;
  envelope: EventIngressEnvelope;
  /** Event-caused failures recorded against this envelope (persisted). */
  failureCount: number;
  /** Consecutive transient failures in this process; never persisted. */
  transientAttempts: number;
};

type IngressBatchState = {
  readonly nodeId: string;
  readonly streamId: string;
  readonly results: Array<EventIngressResult | undefined>;
  /** 재시도 중 실패 기록이 있던 사건. 커밋이 성공하면 기록 파일을 지운다. */
  readonly retryingRecords: Set<number>;
  readonly transientTrace: EventIngressTransientRetryTrace;
};

type SharedAttempt = { readonly item: PendingIngressEntry } & (
  | { readonly kind: "committed"; readonly committed: CommittedEnvelope }
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "held" }
);

export class EventIngressProtocolConflict extends Error {
  readonly statusCode = 409;

  constructor(message: string, readonly sourceSeq?: number) {
    super(message);
  }
}

export class LiveEventIngressSqlProvider implements EventIngressSqlProvider {
  private resolved?: Promise<EventIngressSql>;

  constructor(private readonly resolver: LiveDbSqlResolver) {}

  resolveSql(): Promise<EventIngressSql> {
    this.resolved ??= this.resolver.resolveSql().then(createEventIngressSqlAdapter);
    return this.resolved;
  }
}

export class EventIngressRepository {
  private readonly retryPolicy: EventIngressRetryPolicy;
  private readonly modelCatalog: ModelCatalogSource;
  private readonly warn: EventIngressWarnSink;
  private readonly onSessionStatisticsFactsInserted: (() => void) | undefined;
  private readonly onEventsCommitted: (() => void) | undefined;

  constructor(
    private readonly sqlProvider: EventIngressSqlProvider,
    private readonly applySessionEffect: EventSessionEffectApplier | undefined,
    private readonly deadLetterStore: EventIngressDeadLetterStore | undefined,
    options: EventIngressRepositoryOptions,
    private readonly applyFeedProjection?: EventFeedProjectionApplier,
  ) {
    this.retryPolicy = new EventIngressRetryPolicy(options);
    this.modelCatalog = options.modelCatalog;
    this.warn = options.warn ?? consoleEventIngressWarn;
    this.onSessionStatisticsFactsInserted = options.onSessionStatisticsFactsInserted;
    this.onEventsCommitted = options.onEventsCommitted;
  }

  async commitBatch(
    nodeId: string,
    batch: EventAppendBatch,
  ): Promise<EventIngressResult[]> {
    const results = new Array<EventIngressResult | undefined>(batch.events.length);
    const state: IngressBatchState = {
      nodeId,
      streamId: batch.stream_id,
      results,
      retryingRecords: new Set<number>(),
      transientTrace: new EventIngressTransientRetryTrace(),
    };
    let pending: PendingIngressEntry[] = [];
    for (let index = 0; index < batch.events.length; index += 1) {
      const envelope = batch.events[index]!;
      const existing = await this.deadLetterStore?.find({ nodeId, envelope }) ?? null;
      if (existing && !isRetryingFailure(existing)) {
        results[index] = deadLetterResult(envelope, existing);
      } else {
        if (existing) state.retryingRecords.add(index);
        state.transientTrace.start(index);
        pending.push({ index, envelope, failureCount: 0, transientAttempts: 0 });
      }
    }
    if (pending.length === 0) return completedIngressResults(results);

    const sql = await this.sqlProvider.resolveSql();
    const attempts = await this.commitTogether(sql, state, pending);
    if (attempts) {
      pending = await this.settleSharedAttempts(sql, state, attempts);
      await this.waitBeforeRetry(pending);
    }
    while (pending.length > 0) {
      pending = await this.commitOneByOne(sql, state, pending);
      await this.waitBeforeRetry(pending);
    }
    return completedIngressResults(results);
  }

  /** null이면 공유 트랜잭션이 통째로 취소돼 어느 사건도 커밋되지 않았다. */
  private async commitTogether(
    sql: EventIngressSql,
    state: IngressBatchState,
    pending: readonly PendingIngressEntry[],
  ): Promise<SharedAttempt[] | null> {
    try {
      return await sql.begin(async (transaction) => {
        // 지연 제약 트리거의 오류가 COMMIT이 아니라 그 사건의 SAVEPOINT 안에서 나게 한다.
        await transaction.unsafe?.("SET CONSTRAINTS ALL IMMEDIATE");
        await lockBatchSessions(transaction, pending);
        const attempts: SharedAttempt[] = [];
        const blockedSessions = new Set<string>();
        for (const item of pending) {
          if (blockedSessions.has(item.envelope.session_id)) {
            attempts.push({ kind: "held", item });
            continue;
          }
          const commit = async (scope: EventIngressQuerySql) =>
            await this.commitEnvelope(scope, state.nodeId, state.streamId, item.envelope);
          try {
            const committed = transaction.savepoint
              ? await transaction.savepoint(commit)
              : await commit(transaction);
            attempts.push({ kind: "committed", item, committed });
          } catch (error) {
            if (!this.deadLetterStore) throw error;
            blockedSessions.add(item.envelope.session_id);
            attempts.push({ kind: "failed", item, error });
          }
        }
        return attempts;
      });
    } catch (error) {
      if (!this.deadLetterStore) throw error;
      this.warn({
        cause_code: "EVENT_INGRESS_SHARED_COMMIT_FAILED",
        node_id: state.nodeId,
        stream_id: state.streamId,
        error: error instanceof Error ? error.message : String(error),
      }, "event ingress shared commit failed");
      return null;
    }
  }

  private async settleSharedAttempts(
    sql: EventIngressSql,
    state: IngressBatchState,
    attempts: readonly SharedAttempt[],
  ): Promise<PendingIngressEntry[]> {
    if (attempts.some((attempt) =>
      attempt.kind === "committed" && attempt.committed.statisticsFactsInserted)) {
      this.onSessionStatisticsFactsInserted?.();
    }
    if (attempts.some((attempt) => attempt.kind === "committed")) this.onEventsCommitted?.();
    const retry: PendingIngressEntry[] = [];
    for (const attempt of attempts) {
      if (attempt.kind === "committed") {
        await this.settleCommitted(state, attempt.item, attempt.committed.result);
      } else if (attempt.kind === "failed") {
        const next = await this.settleFailure(sql, state, attempt.item, attempt.error);
        if (next) retry.push(next);
      } else {
        retry.push(attempt.item);
      }
    }
    return retry;
  }

  private async commitOneByOne(
    sql: EventIngressSql,
    state: IngressBatchState,
    pending: readonly PendingIngressEntry[],
  ): Promise<PendingIngressEntry[]> {
    const retry: PendingIngressEntry[] = [];
    // A later event of a session must never overtake an earlier event of the
    // same session that failed in this round. Events of other sessions keep
    // going in this round.
    const blockedSessions = new Set<string>();
    for (const item of pending) {
      if (blockedSessions.has(item.envelope.session_id)) {
        retry.push(item);
        continue;
      }
      try {
        const committed = await sql.begin(async (transaction) =>
          await this.commitEnvelope(transaction, state.nodeId, state.streamId, item.envelope));
        // Facts are announced only after their transaction has committed.
        if (committed.statisticsFactsInserted) this.onSessionStatisticsFactsInserted?.();
        this.onEventsCommitted?.();
        await this.settleCommitted(state, item, committed.result);
      } catch (error) {
        blockedSessions.add(item.envelope.session_id);
        const next = await this.settleFailure(sql, state, item, error);
        if (next) retry.push(next);
      }
    }
    return retry;
  }

  private async settleCommitted(
    state: IngressBatchState,
    item: PendingIngressEntry,
    result: EventIngressResult,
  ): Promise<void> {
    state.results[item.index] = result;
    if (state.retryingRecords.has(item.index) && result.outcome === "committed") {
      await this.removeRetryingRecord(state.nodeId, item.envelope);
    }
  }

  /** 다시 시도할 항목을 돌려준다. 영구 거절로 끝난 사건은 null이다. */
  private async settleFailure(
    sql: EventIngressSql,
    state: IngressBatchState,
    item: PendingIngressEntry,
    error: unknown,
  ): Promise<PendingIngressEntry | null> {
    if (!this.deadLetterStore) throw error;
    await this.retryPolicy.assertDatabaseReachable(sql, error);
    if (classifyEventIngressFailure(error) === "transient") {
      const transientAttempts = item.transientAttempts + 1;
      state.transientTrace.record(item.index, {
        nodeId: state.nodeId,
        streamId: state.streamId,
        sessionId: item.envelope.session_id,
        sourceSeq: item.envelope.source_seq,
        attempts: transientAttempts,
        error,
      }, this.warn);
      return { ...item, transientAttempts };
    }
    const decision = await this.deadLetterStore.recordFailure({
      nodeId: state.nodeId,
      envelope: item.envelope,
      failure: this.retryPolicy.failureDetail(error),
      threshold: this.retryPolicy.failureThreshold,
    });
    if (decision.deadLetter) {
      state.results[item.index] = deadLetterResult(item.envelope, decision.deadLetter);
      return null;
    }
    // 이 수신 안에서 새로 쓴 재시도 중 기록도 커밋되면 지운다.
    state.retryingRecords.add(item.index);
    return { ...item, failureCount: decision.failureCount, transientAttempts: 0 };
  }

  private async waitBeforeRetry(retry: readonly PendingIngressEntry[]): Promise<void> {
    if (retry.length === 0) return;
    await this.retryPolicy.waitForRetry(
      retry.map((item) => Math.max(1, item.failureCount + item.transientAttempts)),
    );
  }

  /** 지우기 실패는 수신 결과를 바꾸지 않는다. 경고만 남긴다. */
  private async removeRetryingRecord(
    nodeId: string,
    envelope: EventIngressEnvelope,
  ): Promise<void> {
    try {
      await this.deadLetterStore?.removeRetrying?.({ nodeId, envelope });
    } catch (error) {
      this.warn({
        cause_code: "EVENT_INGRESS_RETRYING_RECORD_REMOVE_FAILED",
        session_id: envelope.session_id,
        source_seq: envelope.source_seq,
        error: error instanceof Error ? error.message : String(error),
      }, "event ingress retrying record remove failed");
    }
  }

  private async commitEnvelope(
    transaction: EventIngressQuerySql,
    nodeId: string,
    streamId: string,
    envelope: EventIngressEnvelope,
  ): Promise<CommittedEnvelope> {
    const receipt = await findReceipt(transaction, nodeId, streamId, envelope.source_seq);
    if (receipt) {
      assertReceiptMatches(receipt, envelope);
      const sessionEffectApplication = parseEffectApplication(
        receipt.effect_application,
        envelope.source_seq,
      );
      return {
        result: {
          outcome: "committed",
          envelope,
          eventId: receipt.event_id,
          duplicateReceipt: true,
          ...(sessionEffectApplication ? { sessionEffectApplication } : {}),
        },
        statisticsFactsInserted: false,
      };
    }
    const generationHandoff = await lockRetainedRunnerGenerations(transaction, nodeId, envelope);
    const sessionRow = await lockSession(transaction, envelope.session_id);
    if (sessionRow === null) {
      throw new Error(`session ${envelope.session_id} does not exist`);
    }
    // 소유 노드가 다른 상태 사건은 등록 번호 불일치 격리보다 먼저 거절한다.
    const gatedCommand = gatedSessionCommand(envelope.session_effect);
    const ownerMismatch = gatedCommand !== null
      && !sessionOwnerMatches(sessionRow, nodeId);
    const registrationMismatch = envelope.registration_id !== undefined
      && (
        envelope.registration_id === null
        || sessionRow.execution_registration_id === null
        || envelope.registration_id !== sessionRow.execution_registration_id
      );
    const staleRegistration = !ownerMismatch && registrationMismatch;
    const registrationMismatchEvidence = {
      eventRegistrationId: envelope.registration_id ?? null,
      sessionExecutionRegistrationId: sessionRow.execution_registration_id,
    };
    if (staleRegistration
      && !recordsDespiteStaleRegistration(envelope.session_effect)) {
      return {
        result: {
          outcome: "dead_lettered",
          envelope,
          deadLetter: {
            code: "STALE_REGISTRATION",
            reason: "event registration identity is not current",
            rejectedAt: new Date().toISOString(),
            path: "registration_id",
          },
          registrationMismatch: registrationMismatchEvidence,
        },
        statisticsFactsInserted: false,
      };
    }

    const semanticReceipt = envelope.semantic_dedupe_key
      ? await findSemanticEvent(transaction, envelope.session_id, envelope.semantic_dedupe_key)
      : undefined;
    const eventId = semanticReceipt?.event_id ?? await appendEvent(transaction, envelope);
    if (!Number.isSafeInteger(eventId) || eventId <= 0) {
      throw new Error("event_append did not return a positive event id");
    }
    const statisticsFactsInserted = !semanticReceipt
      && await applySessionStatisticsProjection(transaction, {
        eventId,
        envelope,
        modelCatalog: this.modelCatalog,
      });

    let sessionEffectApplication: EventSessionEffectResult | undefined;
    if (!semanticReceipt && envelope.session_effect !== null) {
      if (!this.applySessionEffect) {
        throw new Error("typed session effects are not enabled in this release");
      }
      const gate = await decideEventSessionGate(transaction, {
        row: sessionRow,
        nodeId,
        eventId,
        envelope,
      });
      if (gate.kind === "reject") {
        // 거절이면 SQL 함수를 부르지 않는다. 잠근 줄이 응답의 정본이다.
        sessionEffectApplication = {
          applied: false,
          canonicalSession: sessionCanonicalProjection(sessionRow),
          ...(gate.reason === null ? {} : { rejectionReason: gate.reason }),
        };
      } else {
        sessionEffectApplication = await this.applySessionEffect(transaction, {
          nodeId,
          eventId,
          envelope,
          effect: envelope.session_effect,
          ...(gate.kind === "apply" && gate.terminalResume
            ? { terminalResume: true }
            : {}),
          warn: this.warn,
        });
        if (gate.kind === "apply" && sessionEffectApplication.applied === false) {
          // 기계와 SQL이 갈렸다. 사유 없이 SQL 결과를 돌려준다.
          this.warn({
            cause_code: "SESSION_MACHINE_INGRESS_MISMATCH",
            session_id: envelope.session_id,
            command: gatedCommand,
          }, "session machine ingress mismatch");
        }
      }
    } else if (semanticReceipt && isCanonicalTransitionEffect(envelope.session_effect)) {
      sessionEffectApplication = await findCanonicalEffectApplication(
        transaction,
        envelope.session_id,
        eventId,
        envelope.source_seq,
      );
    }
    const feedProjectionApplication = !semanticReceipt && this.applyFeedProjection
      ? await this.applyFeedProjection(transaction, {
          nodeId,
          eventId,
          envelope,
          ...(sessionEffectApplication === undefined
            ? {}
            : { sessionEffectApplication }),
        })
      : null;
    const feedLastEventId = !semanticReceipt && hasFeedSemanticIngressChange({
      effect: envelope.session_effect,
      ...(sessionEffectApplication === undefined
        ? {}
        : { sessionEffectApplication }),
      feedProjectionApplication,
    })
      ? await advanceSessionFeedLastEventId(transaction, {
          sessionId: envelope.session_id,
          eventId,
          createdAt: envelope.created_at,
        })
      : undefined;
    await handoffRetainedRunnerGenerations(
      transaction,
      nodeId,
      envelope.session_id,
      generationHandoff,
      sessionRow,
      envelope.session_effect,
      sessionEffectApplication,
    );

    const receiptApplication = toReceiptEffectApplication(sessionEffectApplication);
    await transaction`
      INSERT INTO event_ingress_receipts (
        node_id, stream_id, source_seq, session_id, payload_hash, event_id,
        effect_application
      ) VALUES (
        ${nodeId}, ${streamId}, ${envelope.source_seq},
        ${envelope.session_id}, ${envelope.payload_hash}, ${eventId},
        ${receiptApplication === null
          ? null
          : transaction.json(receiptApplication)}::jsonb
      )
    `;
    return {
      result: {
        outcome: "committed",
        envelope,
        eventId,
        duplicateReceipt: semanticReceipt !== undefined,
        ...(staleRegistration ? { registrationMismatch: registrationMismatchEvidence } : {}),
        ...(sessionEffectApplication ? { sessionEffectApplication } : {}),
        ...(feedProjectionApplication ? { feedProjectionApplication } : {}),
        ...(feedLastEventId === undefined ? {} : { feedLastEventId }),
      },
      statisticsFactsInserted,
    };
  }
}

async function lockBatchSessions(
  sql: EventIngressQuerySql,
  pending: readonly PendingIngressEntry[],
): Promise<void> {
  const sessionIds = [...new Set(pending.map((item) => item.envelope.session_id))]
    .sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  await sql`
    SELECT session_id FROM sessions
    WHERE session_id = ANY(${sessionIds}::text[])
    ORDER BY session_id COLLATE "C"
    FOR NO KEY UPDATE
  `;
}

async function lockSession(
  sql: EventIngressQuerySql,
  sessionId: string,
): Promise<SessionGateRow | null> {
  const rows = await sql<SessionGateRow[]>`
    SELECT node_id, status, termination_reason, termination_detail,
           review_state, last_assistant_text, termination_event_id,
           last_event_id, updated_at, worktree_id,
           execution_registration_id, execution_command_id
    FROM sessions
    WHERE session_id = ${sessionId}
    FOR NO KEY UPDATE
  `;
  return rows[0] ?? null;
}

type GenerationHandoffRow = {
  sdk_session_id: string; task_id: string; initiating_tool_use_id: string; execution_command_id: string;
};

async function lockRetainedRunnerGenerations(
  sql: EventIngressQuerySql,
  nodeId: string,
  envelope: EventIngressEnvelope,
): Promise<GenerationHandoffRow[]> {
  const effect = envelope.session_effect;
  if (effect?.kind !== "execution_registration") return [];
  return await sql<GenerationHandoffRow[]>`
    SELECT sdk_session_id, task_id, initiating_tool_use_id, execution_command_id
    FROM claude_background_task_generations
    WHERE source_node = ${nodeId}
      AND session_id = ${envelope.session_id}
      AND runner_registration_id = ${effect.registration_id}
      AND status IN ('pending', 'running')
    ORDER BY generation_sequence
    FOR UPDATE
  `;
}

async function handoffRetainedRunnerGenerations(
  sql: EventIngressQuerySql,
  nodeId: string,
  sessionId: string,
  rows: GenerationHandoffRow[],
  owner: SessionGateRow,
  effect: EventSessionEffect | null,
  application: EventSessionEffectResult | undefined,
): Promise<void> {
  if (rows.length === 0 || effect?.kind !== "execution_registration" || !application?.applied) {
    return;
  }
  const canonical = application.canonicalExecutionRegistration;
  if (canonical?.registration_id !== effect.registration_id
    || canonical.execution_command_id !== effect.execution_command_id) {
    throw new Error("Claude background generation handoff canonical owner mismatch");
  }
  const priorExecutionCommandIds = new Set(
    rows.map((row) => row.execution_command_id),
  );
  const priorExecutionCommandId = priorExecutionCommandIds.size === 1
    ? rows[0]!.execution_command_id
    : null;
  const hasExactSessionOwner = owner.execution_registration_id === effect.registration_id
    && owner.execution_command_id === priorExecutionCommandId;
  const hasClearedSessionOwner = owner.execution_registration_id === null
    && owner.execution_command_id === null;
  if (priorExecutionCommandId === null
    || (!hasExactSessionOwner && !hasClearedSessionOwner)) {
    throw new Error("Claude background generation handoff owner mismatch");
  }
  for (const row of rows) {
    const updated = await sql<Array<{ initiating_tool_use_id: string }>>`
      UPDATE claude_background_task_generations
      SET execution_command_id = ${canonical.execution_command_id}, updated_at = NOW()
      WHERE source_node = ${nodeId}
        AND session_id = ${sessionId}
        AND sdk_session_id = ${row.sdk_session_id}
        AND task_id = ${row.task_id}
        AND initiating_tool_use_id = ${row.initiating_tool_use_id}
        AND runner_registration_id = ${effect.registration_id}
        AND execution_command_id = ${row.execution_command_id}
        AND status IN ('pending', 'running')
      RETURNING initiating_tool_use_id
    `;
    if (updated.length !== 1) {
      throw new Error("Claude background generation handoff CAS failed");
    }
  }
}

function deadLetterResult(
  envelope: EventIngressEnvelope,
  deadLetter: PersistedEventIngressDeadLetter,
): EventIngressResult {
  return {
    outcome: "dead_lettered",
    envelope,
    deadLetter,
  };
}

async function appendEvent(
  sql: EventIngressQuerySql,
  envelope: EventIngressEnvelope,
): Promise<number> {
  const rows = await sql<Array<{ event_id: number }>>`
    SELECT event_append(
      ${envelope.session_id},
      ${envelope.event_type},
      ${JSON.stringify(envelope.payload)},
      ${envelope.searchable_text},
      ${new Date(envelope.created_at)},
      ${envelope.semantic_dedupe_key}
    ) AS event_id
  `;
  return Number(rows[0]?.event_id);
}

async function findSemanticEvent(
  sql: EventIngressQuerySql,
  sessionId: string,
  dedupeKey: string,
): Promise<{ event_id: number } | undefined> {
  // This lock extends event_append's semantic uniqueness to its paired session
  // effect. A retried event may receive a new transport source_seq, but it must
  // never apply the domain mutation twice.
  const lockKey = JSON.stringify([sessionId, dedupeKey]);
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
  const rows = await sql<Array<{ event_id: number }>>`
    SELECT id AS event_id
    FROM events
    WHERE session_id = ${sessionId} AND dedupe_key = ${dedupeKey}
    LIMIT 1
  `;
  return rows[0];
}

type ReceiptRow = {
  session_id: string;
  payload_hash: string;
  event_id: number;
  effect_application?: unknown;
};

async function findReceipt(
  sql: EventIngressQuerySql,
  nodeId: string,
  streamId: string,
  sourceSeq: number,
): Promise<ReceiptRow | undefined> {
  const rows = await sql<ReceiptRow[]>`
    SELECT session_id, payload_hash, event_id, effect_application
    FROM event_ingress_receipts
    WHERE node_id = ${nodeId}
      AND stream_id = ${streamId}
      AND source_seq = ${sourceSeq}
    FOR UPDATE
  `;
  return rows[0];
}

async function findCanonicalEffectApplication(
  sql: EventIngressQuerySql,
  sessionId: string,
  eventId: number,
  sourceSeq: number,
): Promise<EventSessionEffectResult> {
  const rows = await sql<Array<{ effect_application: unknown }>>`
    SELECT effect_application
    FROM event_ingress_receipts
    WHERE session_id = ${sessionId}
      AND event_id = ${eventId}
      AND effect_application IS NOT NULL
    ORDER BY created_at
    LIMIT 1
  `;
  const application = parseEffectApplication(rows[0]?.effect_application, sourceSeq);
  if (!application?.canonicalSession) {
    // Permanent for this envelope: the durable receipt it replays cannot supply a
    // canonical projection, and no amount of retrying will make one appear. The
    // repository's error-agnostic retry policy eventually dead-letters this envelope.
    throw new EventIngressProtocolConflict(
      `semantic transition receipt is missing its canonical effect application at source_seq ${sourceSeq}`,
      sourceSeq,
    );
  }
  return application;
}

function isCanonicalTransitionEffect(
  effect: EventSessionEffect | null,
): effect is Extract<
  EventSessionEffect,
  {
    kind:
      | "running_transition"
      | "terminal_transition"
      | "execution_registration"
      | "execution_acquire"
      ;
  }
> {
  return effect?.kind === "running_transition"
    || effect?.kind === "terminal_transition"
    || effect?.kind === "execution_registration"
    || effect?.kind === "execution_acquire"
    ;
}

function toReceiptEffectApplication(
  application: EventSessionEffectResult | undefined,
): EventSessionEffectApplication | null {
  return application?.canonicalSession
    ? {
        applied: application.applied,
        canonical_session: application.canonicalSession,
        ...(application.canonicalExecutionRegistration === undefined
          ? {}
          : {
              canonical_execution_registration:
                application.canonicalExecutionRegistration,
            }),
        ...(application.canonicalExecutionOwnership === undefined
          ? {}
          : {
              canonical_execution_ownership:
                application.canonicalExecutionOwnership,
            }),
        ...(application.rejectionReason === undefined
          ? {}
          : { rejection_reason: application.rejectionReason }),
      }
    : null;
}

function parseEffectApplication(
  value: unknown,
  sourceSeq: number,
): EventSessionEffectResult | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.applied !== "boolean" || !isCanonicalSession(value.canonical_session)) {
    throw new EventIngressProtocolConflict(
      `event ingress receipt has invalid effect_application at source_seq ${sourceSeq}`,
      sourceSeq,
    );
  }
  return {
    applied: value.applied,
    canonicalSession: value.canonical_session,
    ...(value.canonical_execution_registration === undefined
      ? {}
      : {
          canonicalExecutionRegistration:
            parseCanonicalExecutionRegistration(
              value.canonical_execution_registration,
              sourceSeq,
            ),
        }),
    ...(value.canonical_execution_ownership === undefined
      ? {}
      : {
          canonicalExecutionOwnership:
            parseCanonicalExecutionOwnership(value.canonical_execution_ownership, sourceSeq),
        }),
    ...(value.rejection_reason === undefined
      ? {}
      : {
          rejectionReason: parseRejectionReason(value.rejection_reason, sourceSeq),
        }),
  };
}

function parseRejectionReason(
  value: unknown,
  sourceSeq: number,
): EventSessionRejectionReason {
  if (
    typeof value === "string"
    && (EVENT_SESSION_REJECTION_REASONS as readonly string[]).includes(value)
  ) {
    return value as EventSessionRejectionReason;
  }
  throw new EventIngressProtocolConflict(
    `event ingress receipt has invalid rejection_reason at source_seq ${sourceSeq}`,
    sourceSeq,
  );
}

function parseCanonicalExecutionRegistration(
  value: unknown,
  sourceSeq: number,
): EventSessionEffectApplication["canonical_execution_registration"] {
  if (value === null) return null;
  if (
    !isRecord(value)
    || typeof value.registration_id !== "string"
    || value.registration_id.length === 0
    || typeof value.execution_command_id !== "string"
    || value.execution_command_id.length === 0
  ) {
    throw new EventIngressProtocolConflict(
      `event ingress receipt has invalid canonical registration at source_seq ${sourceSeq}`,
      sourceSeq,
    );
  }
  return {
    registration_id: value.registration_id,
    execution_command_id: value.execution_command_id,
  };
}

function parseCanonicalExecutionOwnership(
  value: unknown,
  sourceSeq: number,
): EventSessionEffectApplication["canonical_execution_ownership"] {
  if (value === null) return null;
  if (!isCanonicalExecutionOwnership(value)) {
    throw new EventIngressProtocolConflict(
      `event ingress receipt has invalid canonical ownership at source_seq ${sourceSeq}`,
      sourceSeq,
    );
  }
  return value;
}

function isCanonicalExecutionOwnership(
  value: unknown,
): value is EventCanonicalExecutionOwnershipProjection {
  if (!isRecord(value)) return false;
  return Number.isSafeInteger(value.ownership_generation)
    && Number(value.ownership_generation) > 0
    && ["runner_process", "adopted_runner", "in_process"].includes(String(value.owner_kind))
    && typeof value.manifest_id === "string"
    && (value.registration_id === null || typeof value.registration_id === "string")
    && (value.pid === null || (Number.isSafeInteger(value.pid) && Number(value.pid) > 0))
    && (value.start_identity === null || typeof value.start_identity === "string")
    && (value.execution_command_id === null || typeof value.execution_command_id === "string")
    && ["reserved", "identity_proven", "active", "terminal", "failed"]
      .includes(String(value.phase))
    && (value.failure_reason === null || typeof value.failure_reason === "string");
}

function isCanonicalSession(
  value: unknown,
): value is EventSessionEffectApplication["canonical_session"] {
  if (!isRecord(value)) return false;
  return typeof value.status === "string"
    && (value.termination_reason === null || typeof value.termination_reason === "string")
    && (value.termination_detail === null || typeof value.termination_detail === "string")
    && typeof value.review_state === "string"
    && (value.last_assistant_text === null || typeof value.last_assistant_text === "string")
    && (value.termination_event_id === null
      || Number.isSafeInteger(value.termination_event_id))
    && typeof value.updated_at === "string"
    && (value.last_event_id === null || Number.isSafeInteger(value.last_event_id));
}

function assertReceiptMatches(receipt: ReceiptRow, envelope: EventIngressEnvelope): void {
  if (
    receipt.session_id !== envelope.session_id
    || receipt.payload_hash !== envelope.payload_hash
  ) {
    throw new EventIngressProtocolConflict(
      `ingress receipt conflict at source_seq ${envelope.source_seq}`,
      envelope.source_seq,
    );
  }
}

function createEventIngressSqlAdapter(sql: LivePostgresSql): EventIngressSql {
  const candidate = sql as LivePostgresSql & {
    begin?: <T>(callback: (sql: LivePostgresSql) => Promise<T>) => Promise<T>;
  };
  if (typeof candidate.begin !== "function") {
    throw new Error("event ingress SQL requires postgres.js begin()");
  }
  const query = createQueryAdapter(sql);
  return Object.assign(query, {
    begin: <T>(callback: (transaction: EventIngressTransactionSql) => Promise<T>) =>
      candidate.begin!((transaction) => callback(createTransactionAdapter(transaction))),
  }) as EventIngressSql;
}

function createTransactionAdapter(sql: LivePostgresSql): EventIngressTransactionSql {
  const transaction = sql as LivePostgresSql & {
    unsafe?: (query: string) => PromiseLike<unknown>;
    savepoint?: <T>(callback: (sql: LivePostgresSql) => Promise<T>) => Promise<T>;
  };
  const { unsafe, savepoint } = transaction;
  return Object.assign(createQueryAdapter(sql), {
    ...(unsafe ? { unsafe: async (query: string) => await unsafe(query) } : {}),
    ...(savepoint
      ? {
          savepoint: <T>(callback: (scope: EventIngressQuerySql) => Promise<T>) =>
            savepoint((scope) => callback(createQueryAdapter(scope))),
        }
      : {}),
  }) as EventIngressTransactionSql;
}

function createQueryAdapter(sql: LivePostgresSql): EventIngressQuerySql {
  const query = (async <T extends QueryRows>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T> => await sql(strings, ...values) as T);
  return Object.assign(query, {
    json: (value: unknown) => sql.json(value),
    // Preserve the raw postgres.js tag so callers can compose parameterized fragments.
    fragment: (strings: TemplateStringsArray, ...values: unknown[]) => sql(strings, ...values),
  }) as EventIngressQuerySql;
}
