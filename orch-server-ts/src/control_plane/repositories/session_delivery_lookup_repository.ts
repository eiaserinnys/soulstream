import type { DeliveryAggregateState, DeliveryState } from "@soulstream/wire-schema/session-delivery";
import type { SqlClient } from "../control_plane_types.js";
import {
  deliveryStatesForVisibleStatus,
  deliveryVisibleStatus,
  type DeliveryVisibleStatus,
} from "../delivery_visible_status.js";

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
};

export class SessionDeliveryLookupRepository {
  constructor(private readonly sql: SqlClient) {}

  async get(deliveryId: string): Promise<DeliveryLookupRecord | null> {
    const rows = await this.sql<DeliveryLookupRow[]>`
      SELECT ${this.sql(LOOKUP_COLUMNS)} FROM session_deliveries WHERE delivery_id = ${deliveryId}
    `;
    return rows[0] ? toRecord(rows[0]) : null;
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
      WHERE ${sessionFilter} AND ${statusFilter}
      ORDER BY created_at DESC, enqueue_sequence DESC
      LIMIT ${query.limit}
    `;
    return rows.map(toRecord);
  }
}

const LOOKUP_COLUMNS = [
  "delivery_id", "state", "aggregate_state", "dead_letter_reason", "last_error", "source", "intent",
  "source_session_id", "target_session_id", "attempt_count", "created_at", "queued_at", "delivered_at",
  "consumed_at", "dead_lettered_at", "updated_at",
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
  };
}

function isoOrNull(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}
