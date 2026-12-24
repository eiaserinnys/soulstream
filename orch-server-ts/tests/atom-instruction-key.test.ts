import Fastify from "fastify";
import { expect, it, vi } from "vitest";

import { registerAtomRoutes, type AtomHttpClient } from "../src/atom/atom_routes.js";
import { resolveAtomInstructionCredential } from "../src/mcp_central/atom_api_key.js";
import type { Sql } from "../src/mcp_central/store_types.js";
import { skillHandlers } from "../src/mcp/skill_handlers.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { createLiveConfigRouteProviders } from "../src/runtime/live_config_route_providers.js";
import { registerSkillGuidesRoutes } from "../src/skills/skill_guides_routes.js";

const bodyNode = "aaaaaaaa-3333-4333-8333-333333333333";

it.each([undefined, "instruction-key"])("uses the selected key for orchestrator reads (%s)", async (instructionKey) => {
  const expected = instructionKey ?? "database-key";
  const offset = instructionKey ? "bbbbbbbb" : "aaaaaaaa";
  const skillNode = `${offset}-1111-4111-8111-111111111111`;
  const catalogNode = `${offset}-2222-4222-8222-222222222222`;
  const sql = vi.fn(async (query: TemplateStringsArray) => query.join("").includes("FROM mcp_servers")
    ? [{ id: "atom", config: { headers: { "x-api-key": "{{secret:atom-key}}" } } }]
    : query.join("").includes("SELECT value")
      ? (instructionKey ? [{ value: instructionKey }] : [])
      : [{ name: "atom-key", value: "database-key" }]);
  const resolveSql = async () => sql as unknown as Sql;
  const serverUrl = `https://${offset}.example.test`;
  const config: Record<string, unknown> = {
    atom_enabled: true, atom_server_url: serverUrl,
  };
  const providers = createLiveConfigRouteProviders({
    getConfig: async () => config,
    requireConfig: async (key) => config[key],
  }, undefined, { resolveSql, close: async () => {} });
  const entry = (name: string, rootNode: string, yaml: string) =>
    `# root <!-- node:${rootNode} -->\n\n## ${name} <!-- node:${bodyNode} card:${bodyNode} depth:1 -->\ndescription: Example\nbody_node_id: ${bodyNode}\n${yaml}`;
  const calls: string[] = [];
  const httpClient: AtomHttpClient = {
    get: async ({ url, headers }) => {
      expect(headers["x-api-key"]).toBe(expected);
      const path = new URL(url).pathname;
      calls.push(path);
      if (path.endsWith("/outline")) return { statusCode: 200, body: { nodes: [{ id: bodyNode, child_count: 0 }] } };
      if (path.includes(skillNode)) return { statusCode: 200, body: { markdown: entry("alpha", skillNode, "") } };
      if (path.includes(catalogNode)) return { statusCode: 200, body: { markdown: entry("web", catalogNode, "axis: [media]\ncomposition: orthogonal\n") } };
      if (path.includes(bodyNode) && path.endsWith("/compile")) {
        return { statusCode: 200, body: { markdown: "# Skill\nExample body" } };
      }
      return { statusCode: 200, body: [] };
    },
    post: async ({ url, headers }) => {
      expect(headers["x-api-key"]).toBe(expected);
      calls.push(new URL(url).pathname);
      return { statusCode: 200, body: { result: { content: [{ text: JSON.stringify({
        id: bodyNode, parent_node_id: skillNode, card: { version: 1 },
      }) }] } } };
    },
  };
  const skills = {
    enabled: true, serverUrl, nodeId: skillNode, catalogsNodeId: catalogNode,
    resolveApiKey: async () => (await resolveAtomInstructionCredential(resolveSql)).key,
    typesafeApiKey: "", httpClient, logger: { warn: vi.fn() },
  };
  const app = Fastify();
  try {
    registerAtomRoutes(app, { configProvider: providers.atomRoutes.configProvider, httpClient });
    registerSkillGuidesRoutes(app, {
      skills, store: { get: async () => null } as never,
      recurringJobs: {} as never, resolveActor: async () => null,
    });
    expect((await app.inject("/api/atom/nodes")).statusCode).toBe(200);
    expect((await app.inject(`/api/atom/nodes/${bodyNode}/children`)).statusCode).toBe(200);
    const guides = await app.inject("/api/skill-guides");
    expect(guides.statusCode, guides.body).toBe(200);
    const loaded = await skillHandlers.load_skill({ skills } as unknown as McpHostOptions, { name: "alpha" });
    expect(loaded.isError, JSON.stringify(loaded)).not.toBe(true);
    const guide = await app.inject("/api/skill-guides/alpha/body");
    expect(guide.statusCode, guide.body).toBe(200);
    expect(guide.json().markdown).toContain("Example body");
    expect(calls).toEqual(expect.arrayContaining([
      "/api/tree", `/api/tree/${bodyNode}/children`, `/api/tree/${skillNode}/compile`,
      `/api/tree/${catalogNode}/compile`, `/api/tree/${bodyNode}/compile`, "/mcp", "/api/tree/outline",
    ]));
    if (instructionKey) expect(sql.mock.calls.every(([query]) => !query.join("").includes("FROM mcp_servers"))).toBe(true);
  } finally {
    await app.close();
  }
});
