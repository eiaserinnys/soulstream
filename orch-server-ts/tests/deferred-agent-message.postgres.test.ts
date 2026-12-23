import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import type { EventIngressEnvelope } from "../src/node/event_ingress_types.js";
import { admitDurableHumanIntervention } from "../src/session/session_action_command_delivery.js";
import { intervenePayload } from "../src/session/session_action_command_payloads.js";
import { registerDeferredAgentMessage } from "../src/session/deferred_agent_message.js";
import { createPagePostgresHarness } from "./page/page_postgres_harness.js";
import { authorizeWorkerAgentSteering } from "../src/session/worker_agent_steering.js";
import { recordSteeringDeliveryInvoker, requireMatchingSteeringDeliveryInvoker, readSteeringDeliveryInvokers, setSteeringExecutionTurn } from "../src/session/steering_delivery_invoker.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { createProfileUseAccess } from "../src/session/profile_use_access.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("reuses the normal relay ledger row on replay and rejects a restricted sender", async () => {
  const db = await createPagePostgresHarness({ currentSchema: true });
  try {
    const [admin] = await db.sql`INSERT INTO users(email, is_admin) VALUES ('message-admin@example.test', true) RETURNING id`;
    const [editor] = await db.sql`INSERT INTO users(email) VALUES ('restricted@example.test') RETURNING id`;
    await db.sql`INSERT INTO folders(id,name) VALUES ('A','A'), ('B','B')`;
    const [role] = await db.sql`INSERT INTO roles(name) VALUES ('Message editor') RETURNING id`;
    await db.sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
      VALUES (${role!.id},'folder','A','edit')`;
    await db.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      VALUES (${role!.id},'user',${editor!.id})`;
    const [profile] = await db.sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('agent','Agent',${admin!.id}) RETURNING principal_id`;
    await db.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await db.sql`INSERT INTO sessions(session_id, status, folder_id, node_id, agent_id, created_by_user_id, caller_session_id)
      VALUES ('sender', 'running', 'A', 'worker', 'agent', ${admin!.id}, NULL),
        ('recipient', 'running', 'A', 'worker', 'agent', ${admin!.id}, NULL),
        ('child', 'running', 'A', 'worker', 'agent', ${admin!.id}, 'sender'),
        ('restricted-sender', 'running', 'A', 'worker', 'agent', ${editor!.id}, NULL)`;
    const deliveries = new SessionDeliveryRepository(db.sql);
    const sessions = new SessionReadRepository(db.sql);
    const replay = (event: EventIngressEnvelope) => registerDeferredAgentMessage(event, deliveries, sessions, warn,
      (target, caller) => authorizeWorkerAgentSteering({sql: db.sql, sessions}, "worker", target, caller));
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
    }, normalRelay.value, true,
      (tx, id) => recordSteeringDeliveryInvoker(tx, id, { actorSessionId: "sender" }, true),
      (tx, id) => requireMatchingSteeringDeliveryInvoker(tx, id, "recipient", { actorSessionId: "sender" }), "sender");
    expect(admitted.conflict).toBe(false);
    expect(await replay(event)).toBe("registered");
    expect(await replay(event)).toBe("registered");
    expect(await replay({
      ...event,
      payload: {
        delivery_id: rejectedId,
        text: "forbidden",
        caller_info: { source: "agent", caller_session_id: "restricted-sender", restricted_messaging: false },
      },
    })).toBe("rejected");
    const isolatedId = randomUUID();
    expect(await replay({ ...event, payload: { delivery_id: isolatedId, text: "isolated",
      caller_info: { source: "agent", caller_session_id: "sender", restricted_messaging: true },
    } })).toBe("rejected");
    expect(warn.mock.calls).toEqual([
      [{ delivery_id: rejectedId, reason: "recipient_denied" }, "Deferred agent message rejected"],
      [{ delivery_id: isolatedId, reason: "recipient_denied" }, "Deferred agent message rejected"],
    ]);
    expect(await db.sql`SELECT delivery_id, state FROM session_deliveries`).toEqual([
      { delivery_id: deliveryId, state: "pending" },
    ]);
    await db.sql`UPDATE sessions SET execution_registration_id = 'execution' WHERE session_id = 'sender'`;
    await db.sql`INSERT INTO session_deliveries (delivery_id,target_session_id,relation_key,intent,source,payload_hash)
      VALUES ('editor-steer','sender','editor-steer','human_live_steer','user_message','fixture')`;
    await recordSteeringDeliveryInvoker(db.sql, "editor-steer", {actorUserId: editor!.id}, true);
    const turn = { sessionId: "sender", nodeId: "worker", registrationId: "execution", turnId: "limited-turn" };
    expect(await setSteeringExecutionTurn(db.sql, { ...turn, deliveryIds: ["editor-steer"] })).toBe(true);
    expect(await setSteeringExecutionTurn(db.sql, { ...turn, deliveryIds: null })).toBe(true);
    const deferredId = randomUUID();
    expect(await replay({ ...event, session_id: "child", payload: {
      delivery_id: deferredId, text: "retained instruction",
      caller_info: { source: "agent", caller_session_id: "sender", steering_turn_id: "limited-turn" },
    } })).toBe("registered");
    const invokers = await readSteeringDeliveryInvokers(db.sql, "child", [deferredId]);
    expect(invokers).toContainEqual({ kind: "user", userId: editor!.id });
    expect((await resolveAgentEffectivePermission(db.sql, "child", undefined, invokers)).explain("B").level).toBe("none");
    await db.sql`UPDATE sessions SET status='completed' WHERE session_id='child'`;
    const profileUse = createProfileUseAccess({ resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {} }, vi.fn());
    const deniedId = randomUUID();
    expect(await registerDeferredAgentMessage({ ...event, session_id: "child", payload: {
      delivery_id: deniedId, text: "resume after restart",
      caller_info: { source: "agent", caller_session_id: "sender", steering_turn_id: "limited-turn" },
    } }, deliveries, sessions, warn, (target, caller) =>
      authorizeWorkerAgentSteering({sql: db.sql, sessions, profileUse}, "worker", target, caller))).toBe("rejected");
    expect(await deliveries.get(deniedId)).toBeNull();
    expect(warn).toHaveBeenLastCalledWith({ delivery_id: deniedId, reason: "profile_use_denied" }, "Deferred agent message rejected");
  } finally {
    await db.cleanup();
  }
}, 60_000);
