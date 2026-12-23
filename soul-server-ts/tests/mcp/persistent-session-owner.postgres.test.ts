import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import pino from "pino";
import { expect, it } from "vitest";
import { NodeEventIngressController } from "../../../orch-server-ts/src/node/event_ingress_controller.js";
import { EventIngressRepository, type EventIngressSql } from "../../../orch-server-ts/src/node/event_ingress_repository.js";
import type { EventAppendAck } from "../../../orch-server-ts/src/node/event_ingress_types.js";
import { applyEventSessionEffect } from "../../../orch-server-ts/src/node/event_session_effect_applier.js";
import { resolveAgentEffectivePermission } from "../../../orch-server-ts/src/session/agent_effective_permission.js";
import { sampleModelCatalogStore } from "../../../orch-server-ts/tests/helpers/model_catalog.js";
import { openIsolatedPostgres } from "../../../orch-server-ts/tests/isolated_postgres_harness.js";
import { EventPersistence } from "../../src/db/event_persistence.js";
import type { SessionRow } from "../../src/db/session_db.js";
import type { McpRuntime } from "../../src/mcp/runtime.js";
import { registerPersistentSessionTools } from "../../src/mcp/tools/persistent_session.js";
import { PersistentSessionControl } from "../../src/task/persistent_session_control.js";
import { hydrateEvictedTaskFromSessionRow } from "../../src/task/task_evicted_hydration.js";
import type { Task } from "../../src/task/task_models.js";
import { computeEventOutboxPayloadHash, type EventOutboxRecord } from "../../src/upstream/event_outbox.js";
import { EventAcknowledgementTimeoutError, isValidEventAppendAck } from "../../src/upstream/event_outbox_pump_protocol.js";

it("commits the worker tool's persistent marker with an active owner", async () => {
  const db = await openIsolatedPostgres();
  const logger = pino({ level: "silent" });
  const server = new McpServer({ name: "worker", version: "1" });
  const client = new Client({ name: "persistent-session-test", version: "1" });
  try {
    const { sql } = db;
    const [creator] = await sql`INSERT INTO users (email, is_admin)
      VALUES ('creator@example.test', true) RETURNING id`;
    const [inactive] = await sql`INSERT INTO users (email, disabled)
      VALUES ('inactive@example.test', true) RETURNING id`;
    const [existingOwner] = await sql`INSERT INTO users (email, is_admin)
      VALUES ('existing-owner@example.test', true) RETURNING id`;
    await sql`INSERT INTO agent_profiles (agent_id, name, owner_user_id)
      VALUES ('agent', 'Agent', ${creator!.id})`;
    await sql`INSERT INTO sessions
      (session_id, node_id, session_type, status, agent_id, created_by_user_id, agent_owner_user_id, model_preset)
      VALUES ('convert', 'node', 'claude', 'completed', 'agent', ${creator!.id}, NULL, 'claude-sigma'),
        ('existing-owner', 'node', 'claude', 'completed', 'agent', ${creator!.id}, ${existingOwner!.id}, 'claude-sigma'),
        ('promotion', 'node', 'claude', 'completed', 'agent', ${creator!.id}, NULL, 'claude-sigma'),
        ('inactive-owner', 'node', 'claude', 'completed', 'agent', ${inactive!.id}, NULL, 'claude-sigma')`;
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql as unknown as EventIngressSql },
      applyEventSessionEffect, undefined, { modelCatalog: sampleModelCatalogStore() },
    );
    const frames: Record<string, unknown>[] = [];
    const published: Record<string, unknown>[] = [];
    const ingress = new NodeEventIngressController({
      nodeId: "node", connectionId: "fixture", committer: repository,
      isCurrentConnection: () => true, publish: () => undefined,
      receiveCommittedEvent: event => { published.push(event); return []; },
      send: frame => frames.push(frame),
      close: () => undefined, logError: () => undefined, logWarn: () => undefined,
    });
    const streamId = randomUUID();
    let seq = 0;
    let delayNext = false;
    let delayedRecord: Parameters<typeof acknowledge>[0] | undefined;
    const acknowledge = async (record: Pick<EventOutboxRecord, "stream_id" | "source_seq" | "session_id">) => {
      ingress.enqueue({
        type: "event_append_batch", protocol_version: 1, stream_id: streamId,
        first_seq: record.source_seq, events: [record],
      });
      await ingress.drain();
      const ack = frames.shift() as EventAppendAck;
      expect(ack?.type).toBe("event_append_ack");
      expect(isValidEventAppendAck(ack)).toBe(true);
      const result = ack.events[0]!;
      if (!("event_id" in result)) throw new Error("Expected a committed metadata event");
      return result;
    };
    const persistence = new EventPersistence(logger, {
      append: async input => {
        const record = { ...input, stream_id: streamId, source_seq: ++seq };
        return { ...record, payload_hash: computeEventOutboxPayloadHash(record) };
      },
    }, {
      waitForAcknowledgement: async record => (await acknowledge(record)).event_id,
      waitForAcknowledgementResult: async record => {
        if (!delayNext) return acknowledge(record);
        delayNext = false;
        delayedRecord = record;
        throw new EventAcknowledgementTimeoutError(record.source_seq, 30_000);
      },
    });
    const tasks = new Map<string, Task>();
    const persistentSessions = new PersistentSessionControl({
      getTask: id => tasks.get(id), rememberTask: task => tasks.set(task.agentSessionId, task),
      loadEvictedTask: async id => {
        const [row] = await sql`SELECT * FROM sessions WHERE session_id = ${id}`;
        return row ? hydrateEvictedTaskFromSessionRow(row as unknown as SessionRow, logger) : null;
      },
      persistence,
    });
    registerPersistentSessionTools(server, { taskManager: { persistentSessions } } as McpRuntime);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const toggle = (session_id: string, enabled = true) => client.callTool({
      name: "set_session_persistent", arguments: { session_id, enabled },
    });
    expect(await toggle("convert")).toMatchObject({ structuredContent: { persistent: true } });
    expect(await resolveAgentEffectivePermission(sql, "convert")).toMatchObject({
      ownerEmail: "creator@example.test", agentOwnerUserId: creator!.id, access: { restricted: false },
    });
    expect(await sql`SELECT agent_owner_user_id, metadata FROM sessions WHERE session_id = 'convert'`)
      .toMatchObject([{ agent_owner_user_id: creator!.id, metadata: [{ type: "persistent_session", value: { enabled: true } }] }]);
    expect(tasks.get("convert")?.persistent).toBe(true);
    expect(await toggle("convert", false)).toMatchObject({ structuredContent: { persistent: false } });
    expect(await toggle("convert")).toMatchObject({ structuredContent: { persistent: true } });
    expect(await toggle("existing-owner")).toMatchObject({ structuredContent: { persistent: true } });
    expect((await resolveAgentEffectivePermission(sql, "existing-owner")).agentOwnerUserId).toBe(existingOwner!.id);
    expect(await toggle("inactive-owner")).toMatchObject({
      isError: true, content: [{ text: expect.stringContaining("requires an active owner") }],
    });
    expect(tasks.get("inactive-owner")?.persistent).toBeFalsy();
    expect(await sql`SELECT agent_owner_user_id, metadata FROM sessions WHERE session_id = 'inactive-owner'`)
      .toEqual([{ agent_owner_user_id: null, metadata: null }]);
    expect(published.map(event => [event.type, event.agentSessionId])).toEqual([
      ["event", "convert"], ["event", "convert"], ["event", "convert"], ["event", "existing-owner"],
    ]);

    await expect(persistentSessions.setSessionPersistent("promotion", true, inactive!.id))
      .rejects.toThrow("requires an active owner");
    const ownerAndMarker = () => sql`SELECT agent_owner_user_id, metadata FROM sessions WHERE session_id = 'promotion'`;
    expect(await ownerAndMarker()).toEqual([{ agent_owner_user_id: null, metadata: null }]);
    await expect(persistentSessions.setSessionPersistent("promotion", true, existingOwner!.id))
      .resolves.toMatchObject({ persistent: true });
    expect(await ownerAndMarker()).toMatchObject([{
      agent_owner_user_id: existingOwner!.id,
      metadata: [{ type: "persistent_session", value: { enabled: true } }],
    }]);

    expect(await toggle("convert", false)).toMatchObject({ structuredContent: { persistent: false } });
    for (const [id, applied] of [["convert", true], ["inactive-owner", false]] as const) {
      delayNext = true;
      expect(await toggle(id)).toMatchObject({ isError: true });
      expect(tasks.get(id)?.persistent).toBe(false);
      const retry = () => persistentSessions.applySettings(id, { settings: { show_character: false } });
      await expect(retry()).rejects.toMatchObject({ code: "NOT_PERSISTENT" });
      if (!delayedRecord) throw new Error("Expected a delayed persistence event");
      expect((await acknowledge(delayedRecord)).effect_application?.applied).toBe(applied);
      delayedRecord = undefined;
      if (applied) await expect(retry()).resolves.toMatchObject({ persistent: true });
      else await expect(retry()).rejects.toMatchObject({ code: "NOT_PERSISTENT" });
      expect(tasks.get(id)?.persistent).toBe(applied);
    }
  } finally {
    await client.close();
    await server.close();
    await db.cleanup();
  }
}, 60_000);
