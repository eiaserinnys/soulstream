import { describe, expect, it } from "vitest";
import type { DeliveryAggregateState, DeliveryState } from "@soulstream/wire-schema/session-delivery";
import { deliveryVisibleStatus } from "../src/control_plane/delivery_visible_status.js";

const TABLE: Array<[DeliveryState, DeliveryAggregateState, string]> = [
  ["pending", "pending", "pending"],
  ["claimed", "pending", "pending"],
  ["dispatching", "pending", "pending"],
  ["queued", "pending", "queued"],
  ["delivered", "delivered", "queued"],
  ["consumed", "consumed", "consumed"],
  ["superseded", "consumed", "superseded"],
  ["uncertain", "dead_letter", "failed"],
  ["pending", "dead_letter", "failed"],
  ["queued", "dead_letter", "failed"],
  ["delivered", "dead_letter", "failed"],
  ["consumed", "dead_letter", "failed"],
];

describe("deliveryVisibleStatus", () => {
  it.each(TABLE)("folds state %s with aggregate %s into %s", (state, aggregate, visible) => {
    expect(deliveryVisibleStatus({ state, aggregate_state: aggregate })).toBe(visible);
  });
});
