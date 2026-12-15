import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decidePostgresTests } from "../../packages/db-schema/scripts/postgres-test-policy.mjs";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { createLiveAgentProfileRepository } from "../src/runtime/live_agent_profile_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";

const describePostgres = decidePostgresTests().backendAvailable ? describe : describe.skip;
const fields = { backend: "codex", model: "model-a", max_turns: 9, context_scope: "full", claude_auto_memory_enabled: true, requires_trusted_execution: false, env: { VARIABLE_A: "value-a" }, mcp_profile: "profile-a", agents_sdk: { entry_agent: "agent-b", agents: [{ id: "agent-b", name: "Agent B", instructions: "Follow instructions", handoffs: [], tools: [], hosted_tools: [], mcp_servers: [] }], guardrails: { input_blocklist: [], output_blocklist: [] } } };
const bindings = [{ node_id: "node-a", workspace_dir: "/workspace/a" }, { node_id: "node-b", workspace_dir: "/workspace/b" }];

describePostgres("central profile persistence (PostgreSQL)", () => {
  let harness: FullSchemaPostgresHarness;
  let app: ReturnType<typeof Fastify>;
  beforeAll(async () => {
    harness = await createFullSchemaPostgresHarness();
    const repository = createLiveAgentProfileRepository({ resolveSql: async () => harness.sql as unknown as LivePostgresSql, close: async () => {} }, createFakeAgentPortraits());
    app = Fastify();
    registerProductionAuthGuard(app, { resolveTokenAccess: async () => ({ ok: true }), nodeCredentials: { resolve: (token) => ["node-a", "node-b", "node-c"].includes(token) ? { credential_id: token, node_id: token, company_pc: false } : null, onRevoked: () => () => {} } });
    registerAgentProfileRoutes(app, { repository, bundleRepository: { list: async () => [] } as never, portraits: createFakeAgentPortraits() });
  }, 120_000);
  afterAll(async () => { await app?.close(); await harness?.cleanup(); });
  it("persists an explicit allow-list entry across unrelated edits", async () => {
    const url = "/api/agent-profiles/listed";
    const headers = { authorization: "Bearer service" };
    const put = (payload: object) => app.inject({ method: "PUT", url, headers, payload });
    expect((await put({ name: "Listed", expected_version: null })).json().allow_host_and_knowledge).toBe(false);
    expect((await put({ allow_host_and_knowledge: true, expected_version: 1 })).statusCode).toBe(200);
    expect((await put({ name: "Renamed", expected_version: 2 })).json().allow_host_and_knowledge).toBe(true);
    expect((await app.inject({ url, headers })).json().allow_host_and_knowledge).toBe(true);
    await harness.sql`DELETE FROM agent_profiles WHERE agent_id = 'listed'`;
  });
  it("persists fields and per-node bindings together with version conflicts", async () => {
    const put = (payload: object) => app.inject({ method: "PUT", url: "/api/agent-profiles/agent-a", headers: { authorization: "Bearer service" }, payload });
    const get = async () => (await app.inject({ url: "/api/agent-profiles/agent-a", headers: { authorization: "Bearer service" } })).json();
    expect((await put({ name: "Agent A", expected_version: null, ...fields, node_bindings: bindings })).statusCode).toBe(200);
    expect(await get()).toMatchObject({ ...fields, node_bindings: bindings, version: 1 });
    expect((await put({ name: "Renamed", expected_version: 1 })).statusCode).toBe(200);
    expect(await get()).toMatchObject({ ...fields, node_bindings: bindings, version: 2 });
    for (const [node, binding] of [["node-a", { workspace_dir: "/workspace/a" }], ["node-b", { workspace_dir: "/workspace/b" }], ["node-c", null]] as const) {
      const response = await app.inject({ url: "/api/agent-profiles/runtime", headers: { authorization: `Bearer ${node}` } });
      expect(response.json().profiles).toEqual([expect.objectContaining({ agent_id: "agent-a", node_binding: binding })]);
    }
    expect((await put({ expected_version: 1, model: "model-b", node_bindings: [] })).statusCode).toBe(409);
    expect(await get()).toMatchObject({ ...fields, node_bindings: bindings, version: 2 });
    expect((await put({ expected_version: 2, model: null, node_bindings: [] })).statusCode).toBe(200);
    expect(await get()).toMatchObject({ ...fields, model: null, node_bindings: [], version: 3 });
  });
});
