import Fastify from "fastify";
import { registerCoordinatorSettingsRoutes } from "../src/session/coordinator_settings_routes.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SessionDeliveryLookupRepository } from "../src/control_plane/repositories/session_delivery_lookup_repository.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import type { DeliveryLookupHostOptions } from "../src/mcp/delivery_handlers.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import type { CallToolResult, McpToolName } from "@soulstream/mcp-contract";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { createActionHarness } from "./session-action-command-test-helpers.js";

describe("coordinator requests", () => {
  let database: FullSchemaPostgresHarness;
  const coordinator = "sess-contract";
  const agent = "request-sender";

  beforeAll(async () => {
    database = await createFullSchemaPostgresHarness();
    await database.sql`
      INSERT INTO sessions (session_id, node_id, metadata)
      VALUES (${coordinator}, 'fake-node', '[{"type":"persistent_session","value":{"enabled":true}}]'),
        (${agent}, 'fake-node', '[]'),
        ('disabled', 'fake-node', '[{"type":"persistent_session","value":{"enabled":false}}]')
    `;
  }, 60_000);

  afterAll(async () => {
    await database?.cleanup();
  });

  it("stores requests before sending their bodies, retains them across reconnects, and closes only eligible requests", async () => {
    const sql = database.sql as unknown as SqlClient;
    const ledger = new SessionDeliveryRepository(sql);
    const firstNode = createActionHarness();
    let node = firstNode;
    const lookup = new SessionDeliveryLookupRepository(sql);
    const sendsBeforeMove: number[] = [];
    const moveToPersistentRunNode = async (sessionId: string) => {
      expect(sessionId).toBe(coordinator);
      sendsBeforeMove.push(node.sent.length);
    };
    const makeHost = (deliveryLookup: SessionDeliveryLookupRepository) => ({
      deliveries: deliveryLookup,
      sessionMessages: {
        router: node.router,
        bridge: node.bridge,
        moveToPersistentRunNode,
        deliveryRepositoryProvider: async () => ledger,
      },
    }) as unknown as McpHostOptions & DeliveryLookupHostOptions;
    let host = makeHost(lookup);
    const call = (name: McpToolName, args: Record<string, unknown>, callerSessionId = coordinator): Promise<CallToolResult> =>
      executeMcpTool(host, name, args, { principal: "internal", callerSessionId, nodeId: "fake-node" });
    const send = (text: string, card_id?: string) =>
      call("send_message_to_coordinator", { text, card_id }, agent);
    const close = (delivery_id: string) => call("close_request", { delivery_id, outcome: "handled" });

    const settingsApp = Fastify();
    registerCoordinatorSettingsRoutes(settingsApp, {
      resolveSql: async () => sql,
      currentEmail: request => typeof request.headers["x-test-email"] === "string"
        ? request.headers["x-test-email"] : null,
      isAdminEmail: email => email === "admin@example.com",
    });
    const url = "/api/settings/coordinator";
    const headers = { "x-test-email": "admin@example.com" };
    const setCoordinator = (session_id: string | null, expectedVersion: number) =>
      settingsApp.inject({ method: "PUT", url, headers, payload: { session_id, expectedVersion } });

    try {
      expect(await send("설정 없음")).toMatchObject({ isError: true, content: [expect.objectContaining({
        text: expect.stringContaining("coordinator_setting_missing"),
      })] });
      expect(await database.sql`SELECT delivery_id FROM session_deliveries`).toEqual([]);
      expect((await settingsApp.inject({ method: "GET", url })).statusCode).toBe(401);
      expect((await settingsApp.inject({
        method: "PUT", url, headers: { "x-test-email": "member@example.com" },
        payload: { session_id: coordinator, expectedVersion: 0 },
      })).statusCode).toBe(403);
      expect((await settingsApp.inject({ method: "GET", url, headers })).json()).toMatchObject({
        settings: { session_id: null, version: 0 },
      });
      for (const session of ["missing", agent, "disabled"]) {
        expect((await setCoordinator(session, 0)).statusCode).toBe(422);
      }
      expect((await setCoordinator(coordinator, 0)).json()).toMatchObject({
        settings: { session_id: coordinator, version: 1 },
      });
      expect((await setCoordinator(coordinator, 0)).statusCode).toBe(409);
      expect((await settingsApp.inject({ method: "GET", url, headers })).json()).toMatchObject({
        settings: { session_id: coordinator, version: 1 },
      });

      const sent = await send("요청 본문", "example-card");
      expect(sendsBeforeMove).toEqual([0]);
      expect(sent.structuredContent).toMatchObject({ ok: true, delivery_id: expect.any(String) });
      const id = sent.structuredContent!.delivery_id as string;
      expect(firstNode.sent).toEqual([expect.objectContaining({
        agentSessionId: coordinator, text: "요청 본문", delivery_intent: "durable_next_turn", delivery_id: id,
        extra_context_items: [{ key: "coordinator_request", content: { delivery_id: id, card_id: "example-card", sender: agent } }],
      })]);
      expect(await database.sql`SELECT source, source_session_id, target_session_id FROM session_deliveries`).toEqual([
        { source: "coordinator_request", source_session_id: agent, target_session_id: coordinator },
      ]);
      expect(await close(id)).toMatchObject({ isError: true });
      expect(await call("list_deliveries", { open_requests: true }, agent)).toMatchObject({ isError: true });

      await ledger.markUncertain(id, undefined, "interrupted before model input");
      expect(await call("close_request", { delivery_id: id }, agent)).toMatchObject({ isError: true });
      const second = await send("다음 요청");
      const openId = second.structuredContent!.delivery_id as string;
      expect(firstNode.sent[1]).toMatchObject({
        extra_context_items: [{ key: "coordinator_request", content: { delivery_id: openId, card_id: null, sender: agent } }],
      });
      await ledger.register({
        deliveryId: "notice", relationKey: "notice", targetSessionId: coordinator,
        intent: "durable_next_turn", source: "card_change", payloadHash: "notice", payload: { text: "notice" },
      });
      await ledger.markUncertain("notice", undefined, "notice interrupted");
      expect(await close("notice")).toMatchObject({ isError: true });

      await ledger.register({
        deliveryId: "unbound", relationKey: "unbound", targetSessionId: coordinator,
        intent: "durable_next_turn", source: "card_link_unbound", payloadHash: "unbound", payload: { text: "unbound" },
      });
      await database.sql`
        UPDATE session_deliveries SET state = 'consumed', aggregate_state = 'consumed', consumed_at = NOW()
        WHERE delivery_id = 'unbound'
      `;
      expect(await close("unbound")).toMatchObject({ structuredContent: { ok: true } });

      const open = async () => (await call("list_deliveries", { open_requests: true })).structuredContent;
      const before = await open();
      expect(before).toEqual({ deliveries: [
        expect.objectContaining({ delivery_id: openId, text: "다음 요청" }),
        expect.objectContaining({ delivery_id: id, status: "failed", text: "요청 본문", card_id: "example-card" }),
      ] });

      const newConnection = database.connect();
      try {
        host = makeHost(new SessionDeliveryLookupRepository(newConnection as unknown as SqlClient));
        expect(await open()).toEqual(before);
        await firstNode.app.close();
        node = createActionHarness();
        host = makeHost(new SessionDeliveryLookupRepository(newConnection as unknown as SqlClient));
        expect(await open()).toEqual(before);

        expect(await close(id)).toMatchObject({ structuredContent: { ok: true } });
        expect((await call("get_delivery", { delivery_id: id })).structuredContent).toMatchObject({
          status: "closed", state: "uncertain", reason: "interrupted before model input", close_outcome: "handled",
        });
        expect((await call("list_deliveries", { target_session_id: coordinator, status: "failed" })).structuredContent)
          .toEqual({ deliveries: [expect.objectContaining({ delivery_id: "notice" })] });
        expect((await call("list_deliveries", { target_session_id: coordinator, status: "closed" })).structuredContent)
          .toEqual({ deliveries: [
            expect.objectContaining({ delivery_id: "unbound", state: "consumed" }),
            expect.objectContaining({ delivery_id: id, state: "uncertain" }),
          ] });
        expect(await open()).toEqual({ deliveries: [expect.objectContaining({ delivery_id: openId })] });
      } finally {
        await newConnection.end();
      }
      expect((await setCoordinator(null, 1)).json()).toMatchObject({ settings: { session_id: null, version: 2 } });
      expect((await setCoordinator(coordinator, 1)).statusCode).toBe(409);
      expect(await lookup.coordinatorSessionId()).toBeUndefined();
    } finally {
      await settingsApp.close();
      await node.app.close();
    }
  });
});
