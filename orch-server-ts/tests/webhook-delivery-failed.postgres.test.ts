import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { OutboundWebhookService } from "../src/webhooks/outbound_service.js";
import type { OutboundEventType } from "../src/webhooks/outbound_types.js";
import {
  createFullSchemaPostgresHarness,
  type FullSchemaPostgresHarness,
} from "./board_yjs_postgres_harness.js";

const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;

describe("delivery.failed outbound webhook over PostgreSQL", () => {
  let harness: FullSchemaPostgresHarness;
  let deliveries: SessionDeliveryRepository;
  const subscriptions: Record<string, string> = {};

  beforeAll(async () => {
    harness = await createFullSchemaPostgresHarness();
  await harness.sql`INSERT INTO users(email) VALUES ('owner@example.com')`;
    deliveries = new SessionDeliveryRepository(harness.sql as unknown as SqlClient);
    await harness.sql`
      INSERT INTO sessions (session_id, last_event_id)
      VALUES ('subscribed', 0), ('other-events', 0), ('unsubscribed', 0), ('sender', 0)
    `;
    const service = new OutboundWebhookService({
      resolveSql: async () => harness.sql,
      authorizeUser: () => null,
      requireSessionAccess: async () => undefined,
      post: async () => ({ status: 200, body: "", retryAfter: null }),
      now: () => Date.now(),
    });
    const subscribe = async (targetSessionId: string, eventTypes: OutboundEventType[]) =>
      (await service.createSubscription({
        ownerEmail: "owner@example.com",
        label: targetSessionId,
        targetSessionId,
        url: "https://receiver.example/hook",
        eventTypes,
        signingSecret: SECRET,
      })).id;
    subscriptions.subscribed = await subscribe("subscribed", ["delivery.failed", "session.reply"]);
    subscriptions.otherEvents = await subscribe("other-events", ["session.reply", "session.failed"]);
  }, 60_000);

  afterAll(async () => {
    await harness?.cleanup();
  });

  async function register(deliveryId: string, targetSessionId: string) {
    await deliveries.register({
      deliveryId,
      targetSessionId,
      sourceSessionId: "sender",
      relationKey: `user_message:${targetSessionId}:${deliveryId}`,
      completionId: `message:${deliveryId}`,
      intent: "human_live_steer",
      source: "user_message",
      payloadHash: `hash-${deliveryId}`,
      payload: { text: deliveryId },
    });
  }

  async function exhaustRetries(deliveryId: string, error: string) {
    await harness.sql`UPDATE session_deliveries SET attempt_count = 1000 WHERE delivery_id = ${deliveryId}`;
    await deliveries.deferPending(deliveryId, error, 1_000);
  }

  async function webhookRows(sessionId: string) {
    return await harness.sql<Array<{
      subscription_id: string;
      event_id: number;
      event_type: string;
      state: string;
      payload: { id: string; type: string; data: Record<string, unknown> };
    }>>`
      SELECT subscription_id, event_id, event_type, state, payload
      FROM webhook_deliveries WHERE session_id = ${sessionId} ORDER BY created_at, event_id
    `;
  }

  it("notifies a delivery.failed subscriber once when node recovery marks the delivery uncertain", async () => {
    await register("lost-on-restart", "subscribed");
    await deliveries.markUncertain("lost-on-restart", undefined, "node restarted before delivery");

    const rows = (await webhookRows("subscribed")).filter(row => row.payload.data.delivery_id === "lost-on-restart");
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({
      subscription_id: subscriptions.subscribed,
      event_type: "delivery.failed",
      state: "pending",
      payload: {
        id: `${subscriptions.subscribed}:subscribed:${row.event_id}`,
        type: "delivery.failed",
        data: {
          delivery_id: "lost-on-restart",
          source_session_id: "sender",
          target_session_id: "subscribed",
          source: "user_message",
          state: "uncertain",
          aggregate_state: "dead_letter",
          reason: "node restarted before delivery",
          failed_at: expect.any(String),
        },
      },
    });
    expect(row.event_id).toBeLessThan(0);
  });

  it("notifies a delivery.failed subscriber when retries run out", async () => {
    await register("retries-exhausted", "subscribed");
    await exhaustRetries("retries-exhausted", "target never answered");

    const rows = (await webhookRows("subscribed")).filter(row => row.payload.data.delivery_id === "retries-exhausted");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      event_type: "delivery.failed",
      payload: { data: { state: "uncertain", aggregate_state: "dead_letter", reason: "target never answered" } },
    });
  });

  it("does not notify sessions without a delivery.failed subscription", async () => {
    await register("other-events-lost", "other-events");
    await deliveries.markUncertain("other-events-lost", undefined, "node restarted before delivery");
    await register("unsubscribed-lost", "unsubscribed");
    await exhaustRetries("unsubscribed-lost", "target never answered");

    expect(await webhookRows("other-events")).toHaveLength(0);
    expect(await webhookRows("unsubscribed")).toHaveLength(0);
  });
});
