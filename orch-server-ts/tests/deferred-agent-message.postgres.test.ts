import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import type { EventIngressEnvelope } from "../src/node/event_ingress_types.js";
import { registerDeferredAgentMessage } from "../src/session/deferred_agent_message.js";
import { createPagePostgresHarness } from "./page/page_postgres_harness.js";

it("registers replayed messages once and rejects a restricted sender", async () => {
  const db = await createPagePostgresHarness({ currentSchema: true });
  try {
    await db.sql`INSERT INTO sessions(session_id, status) VALUES ('sender', 'running'), ('recipient', 'running')`;
    const deliveries = new SessionDeliveryRepository(db.sql);
    const sessions = new SessionReadRepository(db.sql);
    const deliveryId = randomUUID();
    const rejectedId = randomUUID();
    const warn = vi.fn();
    const event: EventIngressEnvelope = {
      stream_id: randomUUID(),
      source_seq: 1,
      session_id: "recipient",
      event_type: "deferred_agent_message",
      payload: {
        delivery_id: deliveryId,
        text: "kept during outage",
        caller_info: { source: "agent", caller_session_id: "sender" },
      },
      searchable_text: null,
      created_at: new Date().toISOString(),
      semantic_dedupe_key: null,
      session_effect: null,
      payload_hash: "a".repeat(64),
    };
    expect(await registerDeferredAgentMessage(event, deliveries, sessions, warn)).toBe("registered");
    expect(await registerDeferredAgentMessage(event, deliveries, sessions, warn)).toBe("registered");
    expect(await registerDeferredAgentMessage({
      ...event,
      payload: {
        delivery_id: rejectedId,
        text: "forbidden",
        caller_info: { source: "agent", caller_session_id: "sender", restricted_messaging: true },
      },
    }, deliveries, sessions, warn)).toBe("rejected");
    expect(warn.mock.calls).toEqual([
      [{ delivery_id: rejectedId, reason: "recipient_denied" }, "Deferred agent message rejected"],
    ]);
    expect(await db.sql`SELECT delivery_id, state FROM session_deliveries`).toEqual([
      { delivery_id: deliveryId, state: "pending" },
    ]);
  } finally {
    await db.cleanup();
  }
}, 60_000);
