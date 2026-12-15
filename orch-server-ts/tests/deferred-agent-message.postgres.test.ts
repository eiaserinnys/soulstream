import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import type { EventIngressEnvelope } from "../src/node/event_ingress_types.js";
import { admitDurableHumanIntervention } from "../src/session/session_action_command_delivery.js";
import { intervenePayload } from "../src/session/session_action_command_payloads.js";
import { registerDeferredAgentMessage } from "../src/session/deferred_agent_message.js";
import { createPagePostgresHarness } from "./page/page_postgres_harness.js";

it("reuses the normal relay ledger row on replay and rejects a restricted sender", async () => {
  const db = await createPagePostgresHarness({ currentSchema: true });
  try {
    await db.sql`INSERT INTO sessions(session_id, status) VALUES ('sender', 'running'), ('recipient', 'running')`;
    await db.sql`INSERT INTO users(email) VALUES ('restricted@example.test')`;
    await db.sql`INSERT INTO sessions(session_id,status,created_by_user_id) SELECT 'restricted-sender','running',id FROM users WHERE email='restricted@example.test'`;
    const deliveries = new SessionDeliveryRepository(db.sql);
    const sessions = new SessionReadRepository(db.sql);
    const deliveryId = randomUUID();
    const rejectedId = randomUUID();
    const warn = vi.fn();
    const event = {
      stream_id: randomUUID(),
      source_seq: 1,
      session_id: "recipient",
      event_type: "deferred_agent_message",
      payload: {
        delivery_id: deliveryId,
        completion_id: "upstream-completion",
        relation_key: "upstream-relation",
        text: "kept during outage",
        caller_info: { source: "agent", caller_session_id: "sender" },
      },
      searchable_text: null,
      created_at: new Date().toISOString(),
      semantic_dedupe_key: null,
      session_effect: null,
      payload_hash: "a".repeat(64),
    } satisfies EventIngressEnvelope;
    const normalRelay = intervenePayload(event.session_id, { ...event.payload, user: "agent", created_at: event.created_at });
    if (!normalRelay.ok) throw new Error(normalRelay.message);
    const admitted = await admitDurableHumanIntervention({
      router: { requireNodeForExistingSession: async () => { throw new Error("node disconnected"); } },
      deliveryRepositoryProvider: async () => deliveries,
    }, normalRelay.value);
    expect(admitted.conflict).toBe(false);
    expect(await registerDeferredAgentMessage(event, deliveries, sessions, warn)).toBe("registered");
    expect(await registerDeferredAgentMessage(event, deliveries, sessions, warn)).toBe("registered");
    expect(await registerDeferredAgentMessage({
      ...event,
      payload: {
        delivery_id: rejectedId,
        text: "forbidden",
        caller_info: { source: "agent", caller_session_id: "restricted-sender", restricted_messaging: false },
      },
    }, deliveries, sessions, warn)).toBe("rejected");
    const isolatedId = randomUUID();
    expect(await registerDeferredAgentMessage({ ...event, payload: { delivery_id: isolatedId, text: "isolated",
      caller_info: { source: "agent", caller_session_id: "sender", restricted_messaging: true },
    } }, deliveries, sessions, warn)).toBe("rejected");
    expect(warn.mock.calls).toEqual([
      [{ delivery_id: rejectedId, reason: "recipient_denied" }, "Deferred agent message rejected"],
      [{ delivery_id: isolatedId, reason: "recipient_denied" }, "Deferred agent message rejected"],
    ]);
    expect(await db.sql`SELECT delivery_id, state FROM session_deliveries`).toEqual([
      { delivery_id: deliveryId, state: "pending" },
    ]);
  } finally {
    await db.cleanup();
  }
}, 60_000);
