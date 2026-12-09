import type { DeliveryAggregateState, DeliveryState } from "@soulstream/wire-schema/session-delivery";
import type { SqlClient } from "../control_plane_types.js";
import {
  deliveryStatesForVisibleStatus,
  deliveryVisibleStatus,
  type DeliveryVisibleStatus,
} from "../delivery_visible_status.js";

const REQUEST_SOURCES = ["coordinator_request", "card_link_unbound"];

export type DeliveryLookupRecord = {
  delivery_id: string;
  status: DeliveryVisibleStatus;
  state: DeliveryState;
  aggregate_state: DeliveryAggregateState;
  reason: string | null;
  source: string;
  intent: string;
  source_session_id: string | null;
  target_session_id: string | null;
  attempt_count: number;
  created_at: string;
  queued_at: string | null;
  delivered_at: string | null;
  consumed_at: string | null;
  failed_at: string | null;
  closed_at?: string;
  close_outcome?: string | null;
  updated_at: string;
};

export type DeliveryListQuery = {
  session: { target_session_id: string } | { source_session_id: string };
  status?: DeliveryVisibleStatus;
  limit: number;
};

type DeliveryLookupRow = {
  delivery_id: string;
  state: DeliveryState;
  aggregate_state: DeliveryAggregateState;
  dead_letter_reason: string | null;
  last_error: string | null;
  source: string;
  intent: string;
  source_session_id: string | null;
  target_session_id: string | null;
  attempt_count: number;
  created_at: Date;
  queued_at: Date | null;
  delivered_at: Date | null;
  consumed_at: Date | null;
  dead_lettered_at: Date | null;
  updated_at: Date;
  closed_at: Date | null;
  close_outcome: string | null;
};

export class SessionDeliveryLookupRepository {
  constructor(private readonly sql: SqlClient) {}

  async get(deliveryId: string): Promise<DeliveryLookupRecord | null> {
    const rows = await this.sql<DeliveryLookupRow[]>`
      SELECT ${this.sql(LOOKUP_COLUMNS)} FROM session_deliveries WHERE delivery_id = ${deliveryId}
    `;
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async coordinatorSessionId(): Promise<string | undefined> {
    const rows = await this.sql<{ session_id: string }[]>`
      SELECT sessions.session_id FROM system_settings
      JOIN sessions ON sessions.session_id = system_settings.value->>'session_id'
      WHERE setting_key = 'coordinator'
        AND sessions.metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb
    `;
    return rows[0]?.session_id;
  }

  async closeRequest(sessionId: string, deliveryId: string, outcome: string | undefined): Promise<boolean> {
    const rows = await this.sql`
      UPDATE session_deliveries
      SET closed_at = COALESCE(closed_at, NOW()),
          close_outcome = CASE WHEN closed_at IS NULL THEN ${outcome ?? null} ELSE close_outcome END
      WHERE delivery_id = ${deliveryId} AND target_session_id = ${sessionId}
        AND source = ANY(${REQUEST_SOURCES}::text[]) AND state IN ('consumed', 'uncertain')
      RETURNING delivery_id
    `;
    return rows.length > 0;
  }

  async listOpenRequests(sessionId: string) {
    const rows = await this.sql<(DeliveryLookupRow & { text: string; card_id: string | null })[]>`
      SELECT ${this.sql(LOOKUP_COLUMNS)}, payload->>'text' AS text, producer_id AS card_id
      FROM session_deliveries
      WHERE target_session_id = ${sessionId} AND closed_at IS NULL AND source = ANY(${REQUEST_SOURCES}::text[])
      ORDER BY created_at DESC, enqueue_sequence DESC
    `;
    return rows.map(row => ({ ...toRecord(row), text: row.text, card_id: row.card_id }));
  }

  async list(query: DeliveryListQuery): Promise<DeliveryLookupRecord[]> {
    const sessionFilter = "target_session_id" in query.session
      ? this.sql`target_session_id = ${query.session.target_session_id}`
      : this.sql`source_session_id = ${query.session.source_session_id}`;
    const statusFilter = query.status === undefined ? this.sql`TRUE`
      : query.status === "failed"
        ? this.sql`(aggregate_state = 'dead_letter' OR state = ANY(${deliveryStatesForVisibleStatus("failed")}::text[]))`
        : this.sql`(aggregate_state <> 'dead_letter' AND state = ANY(${deliveryStatesForVisibleStatus(query.status)}::text[]))`;
    const rows = await this.sql<DeliveryLookupRow[]>`
      SELECT ${this.sql(LOOKUP_COLUMNS)} FROM session_deliveries
      WHERE ${sessionFilter} AND (${query.status === "closed" ? this.sql`closed_at IS NOT NULL`
        : query.status === undefined ? this.sql`TRUE` : this.sql`closed_at IS NULL AND ${statusFilter}`})
      ORDER BY created_at DESC, enqueue_sequence DESC
      LIMIT ${query.limit}
    `;
    return rows.map(toRecord);
  }
}

const LOOKUP_COLUMNS = [
  "delivery_id", "state", "aggregate_state", "dead_letter_reason", "last_error", "source", "intent",
  "source_session_id", "target_session_id", "attempt_count", "created_at", "queued_at", "delivered_at",
  "consumed_at", "dead_lettered_at", "updated_at", "closed_at", "close_outcome",
] as const;

function toRecord(row: DeliveryLookupRow): DeliveryLookupRecord {
  return {
    delivery_id: row.delivery_id,
    status: deliveryVisibleStatus(row),
    state: row.state,
    aggregate_state: row.aggregate_state,
    reason: row.dead_letter_reason ?? row.last_error,
    source: row.source,
    intent: row.intent,
    source_session_id: row.source_session_id,
    target_session_id: row.target_session_id,
    attempt_count: row.attempt_count,
    created_at: row.created_at.toISOString(),
    queued_at: isoOrNull(row.queued_at),
    delivered_at: isoOrNull(row.delivered_at),
    consumed_at: isoOrNull(row.consumed_at),
    failed_at: isoOrNull(row.dead_lettered_at),
    updated_at: row.updated_at.toISOString(),
    ...(row.closed_at ? { closed_at: row.closed_at.toISOString(), close_outcome: row.close_outcome } : {}),
  };
}

function isoOrNull(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}
