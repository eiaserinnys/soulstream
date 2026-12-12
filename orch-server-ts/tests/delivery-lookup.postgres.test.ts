import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { McpToolName } from "@soulstream/mcp-contract";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { SessionDeliveryLookupRepository } from "../src/control_plane/repositories/session_delivery_lookup_repository.js";
import { registerDeliveryRoutes } from "../src/session/delivery_routes.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpCallContext, McpHostOptions } from "../src/mcp/types.js";
import {
  createFullSchemaPostgresHarness,
  type FullSchemaPostgresHarness,
} from "./board_yjs_postgres_harness.js";

const CONTEXT: McpCallContext = { principal: "internal", callerSessionId: null, nodeId: "orch" };

describe("delivery lookup over PostgreSQL", () => {
  let harness: FullSchemaPostgresHarness;
  let sql: SqlClient;

  beforeAll(async () => {
    harness = await createFullSchemaPostgresHarness();
    sql = harness.sql as unknown as SqlClient;
    await harness.sql`
      INSERT INTO sessions (session_id, session_type, status, agent_id)
      VALUES ('target-1', 'claude', 'completed', 'agent-a'),
             ('source-1', 'claude', 'completed', 'agent-b')
    `;
    const deliveries = new SessionDeliveryRepository(sql);
    for (const id of ["delivery-pending", "delivery-consumed", "delivery-failed"]) {
      await deliveries.register({
        deliveryId: id,
        targetSessionId: "target-1",
        sourceSessionId: "source-1",
        relationKey: `user_message:target-1:${id}`,
        completionId: `message:${id}`,
        intent: "human_live_steer",
        source: "user_message",
        payloadHash: `hash-${id}`,
        payload: { text: id },
      });
    }
    await harness.sql`
      UPDATE session_deliveries
      SET state = 'consumed', aggregate_state = 'consumed', consumed_at = NOW()
      WHERE delivery_id = 'delivery-consumed'
    `;
    await deliveries.markUncertain("delivery-failed", undefined, "node restarted before delivery");
  }, 60_000);

  afterAll(async () => {
    await harness?.cleanup();
  });

  async function createLookupApp(): Promise<{ app: FastifyInstance; host: McpHostOptions }> {
    const lookup = new SessionDeliveryLookupRepository(sql);
    const app = Fastify();
    registerDeliveryRoutes(app, { lookup, accessProvider: { requireSessionAccess: async () => undefined } });
    await app.ready();
    return { app, host: { deliveries: lookup } as unknown as McpHostOptions };
  }

  async function callTool(host: McpHostOptions, name: string, args: Record<string, unknown>) {
    const result = await executeMcpTool(host, name as McpToolName, args, CONTEXT);
    return "structuredContent" in result ? result.structuredContent : undefined;
  }

  it("reads one delivery the same way over HTTP and MCP", async () => {
    const { app, host } = await createLookupApp();
    try {
      const response = await app.inject({ method: "GET", url: "/api/deliveries/delivery-failed" });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      const record = response.json();
      expect(record).toMatchObject({
        delivery_id: "delivery-failed",
        status: "failed",
        state: "uncertain",
        aggregate_state: "dead_letter",
        reason: "node restarted before delivery",
        source: "user_message",
        intent: "human_live_steer",
        source_session_id: "source-1",
        target_session_id: "target-1",
        failed_at: expect.any(String),
      });
      expect(record).not.toHaveProperty("payload");
      expect(await callTool(host, "get_delivery", { delivery_id: "delivery-failed" })).toEqual(record);
    } finally {
      await app.close();
    }
  });

  it("lists a session's deliveries by visible status and by either side", async () => {
    const { app, host } = await createLookupApp();
    try {
      const failed = await app.inject({ method: "GET", url: "/api/sessions/target-1/deliveries?status=failed" });
      expect(failed.statusCode).toBe(200);
      const body = failed.json() as { deliveries: Array<{ delivery_id: string; status: string }> };
      expect(body.deliveries.map(delivery => delivery.delivery_id)).toEqual(["delivery-failed"]);
      expect(await callTool(host, "list_deliveries", { target_session_id: "target-1", status: "failed" })).toEqual(body);

      const consumed = await callTool(host, "list_deliveries", { source_session_id: "source-1", status: "consumed" });
      expect(consumed).toMatchObject({ deliveries: [{ delivery_id: "delivery-consumed", status: "consumed" }] });
      const all = await callTool(host, "list_deliveries", { source_session_id: "source-1" }) as typeof body;
      expect(all.deliveries.map(delivery => delivery.status).sort()).toEqual(["consumed", "failed", "pending"]);

      const invalid = await app.inject({ method: "GET", url: "/api/sessions/target-1/deliveries?status=invalid" });
      expect(invalid.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("reports a missing delivery as not found", async () => {
    const { app, host } = await createLookupApp();
    try {
      const response = await app.inject({ method: "GET", url: "/api/deliveries/delivery-missing" });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: "DELIVERY_NOT_FOUND" } });
      expect(await callTool(host, "get_delivery", { delivery_id: "delivery-missing" })).toMatchObject({ ok: false });
    } finally {
      await app.close();
    }
  });

  it("answers the same after the orchestrator is rebuilt on the same database", async () => {
    const first = await createLookupApp();
    const before = (await first.app.inject({ method: "GET", url: "/api/deliveries/delivery-pending" })).json();
    await first.app.close();
    const second = await createLookupApp();
    try {
      const after = (await second.app.inject({ method: "GET", url: "/api/deliveries/delivery-pending" })).json();
      expect(after).toMatchObject({ delivery_id: "delivery-pending", status: "pending" });
      expect(after).toEqual(before);
      expect(await callTool(second.host, "get_delivery", { delivery_id: "delivery-pending" })).toEqual(before);
    } finally {
      await second.app.close();
    }
  });
});
