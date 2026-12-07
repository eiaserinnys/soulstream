import type { DeliveryAggregateState, DeliveryState } from "@soulstream/wire-schema/session-delivery";

export const DELIVERY_VISIBLE_STATUSES = ["pending", "queued", "consumed", "closed", "failed", "superseded"] as const;

export type DeliveryVisibleStatus = (typeof DELIVERY_VISIBLE_STATUSES)[number];

const VISIBLE_BY_STATE: Record<DeliveryState, DeliveryVisibleStatus> = {
  pending: "pending",
  claimed: "pending",
  dispatching: "pending",
  queued: "queued",
  delivered: "queued",
  consumed: "consumed",
  uncertain: "failed",
  superseded: "superseded",
};

export function deliveryVisibleStatus(row: {
  state: DeliveryState;
  aggregate_state: DeliveryAggregateState;
  closed_at?: Date | null;
}): DeliveryVisibleStatus {
  if (row.closed_at) return "closed";
  if (row.aggregate_state === "dead_letter") return "failed";
  return VISIBLE_BY_STATE[row.state];
}

export function isDeliveryVisibleStatus(value: string): value is DeliveryVisibleStatus {
  return (DELIVERY_VISIBLE_STATUSES as readonly string[]).includes(value);
}

/** Raw states that fold into `status` when the row is not dead-lettered. */
export function deliveryStatesForVisibleStatus(status: DeliveryVisibleStatus): DeliveryState[] {
  return (Object.keys(VISIBLE_BY_STATE) as DeliveryState[]).filter(state => VISIBLE_BY_STATE[state] === status);
}
