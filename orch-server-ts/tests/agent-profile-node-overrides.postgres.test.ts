import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decidePostgresTests } from "../../packages/db-schema/scripts/postgres-test-policy.mjs";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpCallContext, McpHostOptions } from "../src/mcp/types.js";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { createLiveAgentProfileRepository } from "../src/runtime/live_agent_profile_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";

const describePostgres = decidePostgresTests().backendAvailable ? describe : describe.skip;
const nodeA = { node_id: "node-a", workspace_dir: "/workspace/a" };
const nodeB = { node_id: "node-b", workspace_dir: "/workspace/b" };
const overrides = { default_preset: "preset-node-a", max_turns: 3 };

describePostgres("agent profile node overrides (PostgreSQL)", () => {
  let harness: FullSchemaPostgresHarness;
  let app: ReturnType<typeof Fastify>;
  let options: McpHostOptions;
  beforeAll(async () => {
    harness = await createFullSchemaPostgresHarness();
    const repository = createLiveAgentProfileRepository({ resolveSql: async () => harness.sql as unknown as LivePostgresSql, close: async () => {} }, createFakeAgentPortraits());
    const bundleRepository = { list: async () => [] } as never;
    app = Fastify();
    registerProductionAuthGuard(app, { resolveTokenAccess: async () => ({ ok: true }), nodeCredentials: { resolve: () => null, onRevoked: () => () => {} } });
    registerAgentProfileRoutes(app, { repository, bundleRepository, portraits: createFakeAgentPortraits() });
    options = { cluster: { centralAgentProfiles: { repository, bundleRepository } } } as unknown as McpHostOptions;
  }, 120_000);
  afterAll(async () => { await app?.close(); await harness?.cleanup(); });

  const headers = { authorization: "Bearer service" };
  const put = (payload: object) => app.inject({ method: "PUT", url: "/api/agent-profiles/agent-a", headers, payload });
  const get = async () => (await app.inject({ url: "/api/agent-profiles/agent-a", headers })).json();
  const runtime = async (nodeId: string) => (await app.inject({
    url: "/api/agent-profiles/runtime", headers: { ...headers, "x-soulstream-node-id": nodeId },
  })).json().profiles[0];

  it("returns the written overrides and reads other bindings as empty", async () => {
    const response = await put({
      name: "Agent A", expected_version: null, backend: "claude", default_preset: "preset-base", max_turns: 20,
      node_bindings: [{ ...nodeA, overrides }, nodeB],
    });
    expect(response.statusCode).toBe(200);
    const expected = [{ ...nodeA, overrides }, { ...nodeB, overrides: {} }];
    expect(response.json().node_bindings).toEqual(expected);
    expect((await get()).node_bindings).toEqual(expected);
    const list = (await app.inject({ url: "/api/agent-profiles", headers })).json();
    expect(list.profiles[0].node_bindings).toEqual(expected);
  });

  it("gives the overriding node its values and other nodes the base values", async () => {
    const overridden = await runtime("node-a");
    expect(overridden).toMatchObject({ default_preset: "preset-node-a", max_turns: 3, backend: "claude" });
    expect(overridden.node_binding).toEqual({ workspace_dir: "/workspace/a" });
    expect(await runtime("node-b")).toMatchObject({ default_preset: "preset-base", max_turns: 20, node_binding: { workspace_dir: "/workspace/b" } });
  });

  it("keeps overrides when bindings arrive without the key and drops unlisted rows", async () => {
    expect((await put({ expected_version: 1, node_bindings: [nodeA, nodeB] })).statusCode).toBe(200);
    expect((await get()).node_bindings).toEqual([{ ...nodeA, overrides }, { ...nodeB, overrides: {} }]);

    const mcp = await executeMcpTool(options, "update_central_agent_profile",
      { agent_id: "agent-a", expected_version: 2, node_bindings: [{ ...nodeA, workspace_dir: "/workspace/a2" }] },
      { principal: "internal", callerSessionId: "session-a", nodeId: "node-a", callerInfo: { source: "agent" } } as McpCallContext);
    expect(mcp).toMatchObject({ structuredContent: { node_bindings: [{ ...nodeA, workspace_dir: "/workspace/a2", overrides }] } });
    expect((await get()).node_bindings).toEqual([{ ...nodeA, workspace_dir: "/workspace/a2", overrides }]);
    const rows = await harness.sql`SELECT node_id FROM agent_profile_node_bindings WHERE agent_id = 'agent-a'`;
    expect(rows.map((row) => row.node_id)).toEqual(["node-a"]);

    expect((await put({ expected_version: 3, node_bindings: [{ ...nodeA, overrides: {} }] })).statusCode).toBe(200);
    expect((await get()).node_bindings).toEqual([{ ...nodeA, overrides: {} }]);
  });

  it("stores, retains, and clears the default effort through the central profile tool", async () => {
    const context = { principal: "internal", callerSessionId: "session-a", nodeId: "node-a", callerInfo: { source: "agent" } } as McpCallContext;
    const update = (patch: object) => executeMcpTool(options, "update_central_agent_profile",
      { agent_id: "agent-a", ...patch }, context);

    expect(await update({ expected_version: 4, reasoning_effort: "low" }))
      .toMatchObject({ structuredContent: { reasoning_effort: "low" } });
    expect(await get()).toMatchObject({ reasoning_effort: "low" });
    expect(await runtime("node-a")).toMatchObject({ reasoning_effort: "low" });

    expect(await update({ expected_version: 5, name: "Agent A renamed" }))
      .toMatchObject({ structuredContent: { reasoning_effort: "low" } });
    expect(await update({ expected_version: 6, reasoning_effort: null }))
      .toMatchObject({ structuredContent: { reasoning_effort: null } });
    expect(await runtime("node-a")).toMatchObject({ reasoning_effort: null });
  });
});
