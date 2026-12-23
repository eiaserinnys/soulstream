import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AtomHttpClient } from "../src/atom/atom_routes.js";
import {
  createApp,
  createLiveConfigRouteProviders,
  loadOrchServerEnvironment,
  ORCH_SERVER_ENVIRONMENT_VARIABLES,
} from "../src/index.js";
import { resolveAtomApiKey } from "../src/mcp_central/atom_api_key.js";
import type { Sql } from "../src/mcp_central/store_types.js";
import { skillHandlers } from "../src/mcp/skill_handlers.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { registerSkillGuidesRoutes } from "../src/skills/skill_guides_routes.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const ATOM_SERVER_CONFIG = {
  url: "http://127.0.0.1:4200/mcp",
  headers: { "x-api-key": "{{secret:srv-atom-hdr-x-api-key}}" },
};

function createFakeSql(options: {
  serverConfig?: Record<string, unknown> | null;
  secrets?: Record<string, string>;
  fail?: boolean;
}): Sql {
  const sql = async (parts: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => {
    if (options.fail) throw new Error("database unavailable");
    const text = parts.join("?");
    if (text.includes("FROM mcp_servers")) {
      if (values[0] !== "atom" || !options.serverConfig) return [];
      return [{
        id: "atom",
        name: "atom",
        type: "streamable_http",
        config: options.serverConfig,
        node_scope: ["local"],
        node_overrides: {},
        icon: null,
        version: 1,
      }];
    }
    if (text.includes("FROM mcp_secrets")) {
      const requested = values
        .flatMap((value) => Array.isArray(value) ? value : typeof value === "string" ? [value] : [])
        .map(String);
      return Object.entries(options.secrets ?? {})
        .filter(([name]) => requested.length === 0 || requested.includes(name))
        .map(([name, value]) => ({ name, value }));
    }
    throw new Error(`unexpected SQL: ${text}`);
  };
  return sql as unknown as Sql;
}

function createConfigProvider(config: Readonly<Record<string, unknown>>) {
  return {
    getConfig: vi.fn(async () => config),
    requireConfig: vi.fn(async (key: string) => config[key]),
  };
}

describe("orchestrator atom API key from DB secrets", () => {
  it("resolves a secret reference from the atom server config and mcp_secrets", async () => {
    const sql = createFakeSql({
      serverConfig: ATOM_SERVER_CONFIG,
      secrets: { "srv-atom-hdr-x-api-key": "db-atom-key" },
    });

    await expect(resolveAtomApiKey(sql)).resolves.toBe("db-atom-key");
  });

  it("returns a literal header value and empty for missing, env-ref, or failed lookups", async () => {
    await expect(resolveAtomApiKey(createFakeSql({
      serverConfig: { url: "http://127.0.0.1:4200/mcp", headers: { "x-api-key": "literal-key" } },
    }))).resolves.toBe("literal-key");

    await expect(resolveAtomApiKey(createFakeSql({
      serverConfig: ATOM_SERVER_CONFIG,
      secrets: { "someone-else": "other" },
    }))).resolves.toBe("");

    await expect(resolveAtomApiKey(createFakeSql({ serverConfig: null }))).resolves.toBe("");

    await expect(resolveAtomApiKey(createFakeSql({
      serverConfig: { url: "http://127.0.0.1:4200/mcp", headers: { "x-api-key": { env: "ATOM_API_KEY" } } },
      secrets: { "srv-atom-hdr-x-api-key": "db-atom-key" },
    }))).resolves.toBe("");

    await expect(resolveAtomApiKey(createFakeSql({ fail: true }))).resolves.toBe("");
  });

  it("reads atomRouteConfig from the DB resolver without an ATOM_API_KEY config key", async () => {
    const configProvider = createConfigProvider({
      atom_enabled: true,
      atom_server_url: "https://atom.example.test",
      atom_root_node_id: "root-node",
    });
    const sql = createFakeSql({
      serverConfig: ATOM_SERVER_CONFIG,
      secrets: { "srv-atom-hdr-x-api-key": "db-atom-key" },
    });
    const providers = createLiveConfigRouteProviders(
      configProvider,
      async () => false,
      { resolveSql: async () => sql, close: async () => {} },
    );

    await expect(providers.atomRoutes.configProvider.getConfig()).resolves.toEqual({
      atomEnabled: true,
      atomServerUrl: "https://atom.example.test",
      atomApiKey: "db-atom-key",
      atomRootNodeId: "root-node",
    });
    expect(configProvider.requireConfig).not.toHaveBeenCalledWith("atom_api_key");

    const httpClient: AtomHttpClient = {
      get: vi.fn(async () => ({ statusCode: 200, body: [{ id: "atom-root" }] })),
    };
    const app = createApp({
      config: createTestOrchConfig(),
      atomRoutes: { configProvider: providers.atomRoutes.configProvider, httpClient },
    });
    try {
      const response = await app.inject({ method: "GET", url: "/api/atom/nodes" });
      expect(response.statusCode).toBe(200);
      expect(httpClient.get).toHaveBeenCalledWith({
        url: "https://atom.example.test/api/tree/root-node/children",
        headers: { "x-api-key": "db-atom-key" },
      });
    } finally {
      await app.close();
    }
  });

  it("keeps atom routes working with an empty key when the DB resolver fails", async () => {
    const configProvider = createConfigProvider({
      atom_enabled: true,
      atom_server_url: "https://atom.example.test",
    });
    const failingSql = createFakeSql({ fail: true });
    const providers = createLiveConfigRouteProviders(
      configProvider,
      async () => false,
      { resolveSql: async () => failingSql, close: async () => {} },
    );

    await expect(providers.atomRoutes.configProvider.getConfig()).resolves.toEqual({
      atomEnabled: true,
      atomServerUrl: "https://atom.example.test",
      atomApiKey: "",
      atomRootNodeId: null,
    });
  });

  it("drops ATOM_API_KEY from orchestrator config and its environment variable inventory", () => {
    const envInput: Record<string, string> = {
      SOULSTREAM_PUBLIC_URL: "https://dashboard.example.test",
      HOST: "127.0.0.1",
      DATABASE_URL: "postgres://orch@localhost/orch",
      LEGACY_SERVICE_ACCESS: "off",
      ENVIRONMENT: "test",
      CLAUDE_OAUTH_CLIENT_ID: "claude-client",
      CLAUDE_OAUTH_CALLBACK_URL: "https://example.com/claude/callback",
      ATOM_API_KEY: "stale-env-key",
    };
    const config = loadOrchServerEnvironment(envInput as Parameters<typeof loadOrchServerEnvironment>[0]);

    expect(config).not.toHaveProperty("atom_api_key");
    expect(ORCH_SERVER_ENVIRONMENT_VARIABLES).not.toContain("ATOM_API_KEY");
  });
});

describe("orchestrator skill surfaces resolve the API key per request", () => {
  const SKILL_NODE = "aaaaaaaa-1111-4111-8111-111111111111";
  const CATALOG_NODE = "aaaaaaaa-2222-4222-8222-222222222222";
  const BODY_NODE = "aaaaaaaa-3333-4333-8333-333333333333";
  const SKILL_MARKDOWN = `# skills <!-- node:${SKILL_NODE} -->\n\n## alpha <!-- node:${BODY_NODE} card:${BODY_NODE} depth:1 -->\ndescription: first\nbody_node_id: ${BODY_NODE}\n`;
  const CATALOG_MARKDOWN = `# catalogs <!-- node:${CATALOG_NODE} -->\n\n## web <!-- node:${BODY_NODE} card:${BODY_NODE} depth:1 -->\ndescription: web catalog\nbody_node_id: ${BODY_NODE}\naxis: [media]\ncomposition: orthogonal\n`;
  const openApps: Fastify.FastifyInstance[] = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const app of openApps.splice(0)) await app.close();
  });

  it("sends the resolved key from skill guides routes without ATOM_API_KEY", async () => {
    vi.stubEnv("ATOM_API_KEY", "stale-env-key");
    const httpClient: AtomHttpClient = {
      get: vi.fn(async ({ url }) => ({
        statusCode: 200,
        body: { markdown: url.includes(CATALOG_NODE) ? CATALOG_MARKDOWN : SKILL_MARKDOWN },
      })),
    };
    const app = Fastify();
    openApps.push(app);
    registerSkillGuidesRoutes(app, {
      store: { get: async () => null } as never,
      skills: {
        enabled: true,
        serverUrl: "https://atom.example.test",
        resolveApiKey: async () => "db-skill-key",
        nodeId: SKILL_NODE,
        catalogsNodeId: CATALOG_NODE,
        typesafeApiKey: "",
        httpClient,
        logger: { warn: vi.fn() },
      },
      recurringJobs: {} as never,
      resolveActor: async () => null,
    });
    await app.ready();

    const response = await app.inject({ url: "/api/skill-guides" });

    expect(response.statusCode).toBe(200);
    expect(httpClient.get).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(httpClient.get).mock.calls) {
      expect(call[0].headers).toEqual({ "x-api-key": "db-skill-key" });
    }
  });

  it("sends the resolved key from skill handlers without ATOM_API_KEY", async () => {
    vi.stubEnv("ATOM_API_KEY", "stale-env-key");
    const HANDLER_SKILL_NODE = "aaaaaaaa-4444-4444-8444-444444444444";
    const httpClient: AtomHttpClient = {
      get: vi.fn(async () => ({ statusCode: 200, body: { markdown: `# skills <!-- node:${HANDLER_SKILL_NODE} -->\n\n## alpha <!-- node:${BODY_NODE} card:${BODY_NODE} depth:1 -->\ndescription: first\nbody_node_id: ${BODY_NODE}\n` } })),
      post: vi.fn(async () => ({ statusCode: 404, body: null })),
    };
    const options = {
      skills: {
        enabled: true,
        serverUrl: "https://atom.example.test",
        resolveApiKey: async () => "db-skill-key",
        nodeId: HANDLER_SKILL_NODE,
        catalogsNodeId: CATALOG_NODE,
        typesafeApiKey: "",
        httpClient,
        logger: { warn: vi.fn() },
      },
    } as unknown as McpHostOptions;

    const result = await skillHandlers.search_skills(options, { query: "alpha", limit: 1 });

    expect(result.isError).not.toBe(true);
    expect(httpClient.get).toHaveBeenCalledWith({
      url: expect.stringContaining(`/api/tree/${HANDLER_SKILL_NODE}/compile`),
      headers: { "x-api-key": "db-skill-key" },
    });
  });
});
