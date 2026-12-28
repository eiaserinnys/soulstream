import { asRecord } from "@soulstream/wire-schema/json-record";
import type {
  LiveDbSqlResolver,
  LivePostgresSql,
} from "../runtime/live_db_sql.js";
import {
  resolveTurnSummarySpeaker,
  type TurnSummarySpeaker,
} from "./turn_summary_speaker.js";
import {
  loadTurnSummaryStartEvidence,
  type TurnSummaryStartEvidence,
} from "./turn_summary_completion_evidence.js";
import {
  anyStringOrNull,
  coercedPositiveIntegerOrNull,
  nonEmptyStringOrNull,
  parseJsonOrKeep,
} from "../http/input_helpers.js";

export const TURN_EVENT_TYPES = [
  "user_message",
  "intervention_sent",
  "session_notification",
  "assistant_message",
  "error",
  "complete",
] as const;

const TURN_START_EVENT_TYPES = new Set<string>([
  "user_message",
  "intervention_sent",
  "session_notification",
]);

export interface TurnSummaryEventRow {
  readonly id: number;
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface TurnSummaryTurn {
  readonly sessionId: string;
  readonly folderId: string | null;
  readonly metadata: unknown;
  readonly modelPreset?: string | null;
  readonly turnStartEventId: number;
  readonly inputId?: string;
  readonly inputPurpose?: string;
  readonly finalResponseEventId: number;
  readonly userText: string;
  readonly assistantText: string;
  readonly startEvidence: TurnSummaryStartEvidence;
  readonly speaker?: TurnSummarySpeaker;
}

export interface TurnSummaryAppendResult {
  readonly inserted: boolean;
  readonly eventId: number;
}

export interface TurnSummaryRepositoryPort {
  loadTurn(
    sessionId: string,
    completeEventId: number,
  ): Promise<TurnSummaryTurn | null>;
  hasSummary(
    sessionId: string,
    turnStartEventId: number,
    finalResponseEventId: number,
  ): Promise<boolean>;
  countTurnSummariesThrough(sessionId: string, eventId: number): Promise<number>;
  loadPreviousSummaries(sessionId: string, limit: number): Promise<string[]>;
  isSessionSummarizable(sessionId: string): Promise<boolean>;
  appendSummary(
    sessionId: string,
    payload: Record<string, unknown>,
    dedupeKey: string,
  ): Promise<TurnSummaryAppendResult>;
  loadGapEvents(
    sessionId: string,
    afterEventId: number,
    beforeEventId: number,
  ): Promise<Record<string, unknown>[]>;
}

export function sessionEventEnvelopeFromRow(
  sessionId: string,
  row: Record<string, unknown>,
): Record<string, unknown> {
  return {
    type: "event",
    agentSessionId: sessionId,
    event: {
      ...(asRecord(parseJsonOrKeep(row.payload)) ?? {}),
      type: String(row.event_type ?? ""),
      _event_id: coercedPositiveIntegerOrNull(row.id) ?? 0,
    },
  };
}

export type TurnSummaryAgentNameResolver = (input: {
  readonly agentId: string;
  readonly nodeId: string | null;
}) => string | undefined;

export type TurnSummaryRepositoryOptions = {
  readonly resolveAgentName?: TurnSummaryAgentNameResolver;
};

export class TurnSummaryRepository implements TurnSummaryRepositoryPort {
  constructor(
    private readonly sqlResolver: LiveDbSqlResolver,
    private readonly options: TurnSummaryRepositoryOptions = {},
  ) {}

  async loadTurn(
    sessionId: string,
    completeEventId: number,
  ): Promise<TurnSummaryTurn | null> {
    const sql = await this.sqlResolver.resolveSql();
    const sessionRows = await sql`
      SELECT folder_id, metadata, model_preset
      FROM sessions
      WHERE session_id = ${sessionId}
      LIMIT 1
    `;
    const session = sessionRows[0];
    if (session === undefined) return null;
    const eventRows = await sql`
      SELECT id, event_type, payload, created_at
      FROM events
      WHERE session_id = ${sessionId}
        AND id <= ${completeEventId}
        AND event_type = ANY(${TURN_EVENT_TYPES}::text[])
      ORDER BY id ASC
    `;
    const normalizedEvents = eventRows.map(normalizeEventRow).filter(isDefined);
    const reconstructed = reconstructTurnFromEvents(
      normalizedEvents,
      completeEventId,
    );
    if (reconstructed === null) return null;
    const speaker = await this.enrichDelegatedSessionSpeaker(
      sql,
      reconstructed.speaker,
    );
    const startEvidence = await loadTurnSummaryStartEvidence(
      sql,
      normalizedEvents,
      reconstructed.turnStartEventId,
    );
    return {
      sessionId,
      folderId: nonEmptyStringOrNull(session.folder_id),
      metadata: parseJsonOrKeep(session.metadata),
      modelPreset: nonEmptyStringOrNull(session.model_preset),
      ...reconstructed,
      startEvidence,
      ...(speaker === undefined ? {} : { speaker }),
    };
  }

  private async enrichDelegatedSessionSpeaker(
    sql: LivePostgresSql,
    speaker: TurnSummarySpeaker | undefined,
  ): Promise<TurnSummarySpeaker | undefined> {
    if (
      speaker?.kind !== "delegated_session" ||
      speaker.childSessionId === undefined
    ) {
      return speaker;
    }
    const rows = await sql`
      SELECT agent_id, node_id
      FROM sessions
      WHERE session_id = ${speaker.childSessionId}
      LIMIT 1
    `;
    const agentId = anyStringOrNull(rows[0]?.agent_id);
    if (agentId === null) return speaker;
    const nodeId = nonEmptyStringOrNull(rows[0]?.node_id);
    return {
      ...speaker,
      agentName:
        this.options.resolveAgentName?.({ agentId, nodeId }) ?? agentId,
    };
  }

  async hasSummary(
    sessionId: string,
    turnStartEventId: number,
    finalResponseEventId: number,
  ): Promise<boolean> {
    const sql = await this.sqlResolver.resolveSql();
    const rows = await sql`
      SELECT EXISTS (
        SELECT 1
        FROM events
        WHERE session_id = ${sessionId}
          AND dedupe_key = ${summaryDedupeKey(
            turnStartEventId,
            finalResponseEventId,
          )}
        LIMIT 1
      ) AS exists
    `;
    return rows[0]?.exists === true;
  }

  async countTurnSummariesThrough(
    sessionId: string,
    eventId: number,
  ): Promise<number> {
    const sql = await this.sqlResolver.resolveSql();
    const rows = await sql`
      SELECT COUNT(*)::integer AS count
      FROM events
      WHERE session_id = ${sessionId}
        AND event_type = 'turn_summary'
        AND id <= ${eventId}
    `;
    return coercedPositiveIntegerOrNull(rows[0]?.count) ?? 0;
  }

  async loadPreviousSummaries(
    sessionId: string,
    limit: number,
  ): Promise<string[]> {
    if (limit === 0) return [];
    const sql = await this.sqlResolver.resolveSql();
    const rows = await sql`
      SELECT payload
      FROM events
      WHERE session_id = ${sessionId}
        AND event_type = 'turn_summary'
      ORDER BY id DESC
      LIMIT ${limit}
    `;
    return rows
      .map((row) => anyStringOrNull(asRecord(parseJsonOrKeep(row.payload))?.content))
      .filter((content): content is string => content !== null)
      .reverse();
  }

  async isSessionSummarizable(sessionId: string): Promise<boolean> {
    const sql = await this.sqlResolver.resolveSql();
    const rows = await sql`
      SELECT status, termination_reason
      FROM sessions
      WHERE session_id = ${sessionId}
      LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) return false;
    const status = anyStringOrNull(row.status)?.toLowerCase() ?? "";
    if (
      ["error", "interrupted", "failed", "stopped", "killed"].includes(status)
    ) {
      return false;
    }
    const terminationReason =
      anyStringOrNull(row.termination_reason)?.toLowerCase() ?? "";
    return !["killed", "limit_hit", "auth_required", "error_aborted"].includes(
      terminationReason,
    );
  }

  async appendSummary(
    sessionId: string,
    payload: Record<string, unknown>,
    dedupeKey: string,
  ): Promise<TurnSummaryAppendResult> {
    const sql = await this.sqlResolver.resolveSql();
    const existing = await findEventIdByDedupe(sql, sessionId, dedupeKey);
    if (existing !== null) return { inserted: false, eventId: existing };
    const createdAt = new Date();
    const rows = await sql`
      SELECT event_append(
        ${sessionId},
        'turn_summary',
        ${JSON.stringify(payload)},
        ${anyStringOrNull(payload.content) ?? ""},
        ${createdAt},
        ${dedupeKey}
      ) AS event_id
    `;
    const row = rows[0];
    const eventId = coercedPositiveIntegerOrNull(row?.event_id);
    if (eventId === null) {
      throw new Error("event_append returned no event id for turn summary");
    }
    return { inserted: true, eventId };
  }

  async loadGapEvents(
    sessionId: string,
    afterEventId: number,
    beforeEventId: number,
  ): Promise<Record<string, unknown>[]> {
    const sql = await this.sqlResolver.resolveSql();
    const rows = await sql`
      SELECT id, event_type, payload
      FROM events
      WHERE session_id = ${sessionId}
        AND id > ${afterEventId}
        AND id < ${beforeEventId}
      ORDER BY id ASC
    `;
    return rows.map((row) => sessionEventEnvelopeFromRow(sessionId, row));
  }
}

export function reconstructTurnFromEvents(
  rows: readonly TurnSummaryEventRow[],
  completeEventId: number,
): Omit<
  TurnSummaryTurn,
  "sessionId" | "folderId" | "metadata" | "startEvidence"
> | null {
  const complete = rows.find(
    (row) => row.id === completeEventId && row.eventType === "complete",
  );
  if (complete === undefined) return null;
  const previousCompleteEventId = rows.reduce(
    (latest, row) =>
      row.eventType === "complete" &&
        row.id < completeEventId &&
        row.id > latest
        ? row.id
        : latest,
    0,
  );
  let start = rows.reduce<TurnSummaryEventRow | undefined>(
    (latest, row) =>
      TURN_START_EVENT_TYPES.has(row.eventType) &&
        row.id > previousCompleteEventId &&
        row.id < completeEventId &&
        (latest === undefined || row.id > latest.id)
        ? row
        : latest,
    undefined,
  );
  if (start === undefined) {
    const inputId = trimmedString(complete.payload.input_id);
    if (inputId === null) return null;
    start = rows.reduce<TurnSummaryEventRow | undefined>(
      (latest, row) =>
        (row.eventType === "user_message" ||
          row.eventType === "intervention_sent") &&
          row.id < completeEventId &&
          trimmedString(row.payload.input_id) === inputId &&
          (latest === undefined || row.id > latest.id)
          ? row
          : latest,
      undefined,
    );
    if (start === undefined) return null;
    const startEventId = start.id;
    if (rows.some(
      (row) => row.eventType === "complete" &&
        row.id > startEventId && row.id < completeEventId &&
        trimmedString(row.payload.input_id) === inputId,
    )) return null;
  }
  if (start === undefined) return null;
  const interval = rows.filter(
    (row) => row.id >= start.id &&
      row.id > previousCompleteEventId && row.id <= completeEventId,
  );
  if (
    interval.some(
      (row) => row.eventType === "error" && row.payload.fatal !== false,
    )
  ) {
    return null;
  }
  const assistants = interval.filter(
    (row) =>
      row.eventType === "assistant_message" &&
      anyStringOrNull(row.payload.content)?.trim(),
  );
  const finalResponse = assistants.at(-1);
  const userText = anyStringOrNull(start.payload.text)?.trim();
  const assistantText = anyStringOrNull(finalResponse?.payload.content)?.trim();
  if (!userText || !assistantText || finalResponse === undefined) return null;
  const speaker = resolveTurnSummarySpeaker(start.eventType, start.payload);
  const inputId = trimmedString(start.payload.input_id);
  const inputPurpose = anyStringOrNull(start.payload.purpose);
  return {
    turnStartEventId: start.id,
    ...(inputId === null ? {} : { inputId }),
    ...(inputPurpose === null ? {} : { inputPurpose }),
    finalResponseEventId: finalResponse.id,
    userText,
    assistantText,
    ...(speaker === undefined ? {} : { speaker }),
  };
}

function trimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function summaryDedupeKey(
  turnStartEventId: number,
  finalResponseEventId: number,
): string {
  return `turn_summary:${turnStartEventId}:${finalResponseEventId}`;
}

async function findEventIdByDedupe(
  sql: LivePostgresSql,
  sessionId: string,
  dedupeKey: string,
): Promise<number | null> {
  const rows = await sql`
    SELECT id
    FROM events
    WHERE session_id = ${sessionId}
      AND dedupe_key = ${dedupeKey}
    LIMIT 1
  `;
  return coercedPositiveIntegerOrNull(rows[0]?.id);
}

function normalizeEventRow(row: Record<string, unknown>): TurnSummaryEventRow | null {
  const id = coercedPositiveIntegerOrNull(row.id);
  if (id === null) return null;
  return {
    id,
    eventType: String(row.event_type ?? ""),
    payload: asRecord(parseJsonOrKeep(row.payload)) ?? {},
    createdAt: dateValue(row.created_at),
  };
}

function dateValue(value: unknown): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

function isDefined<T>(value: T | null): value is T {
  return value !== null;
}
