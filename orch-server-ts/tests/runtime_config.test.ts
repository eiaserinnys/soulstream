import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import { registerRuntimeConfigRoutes } from "../src/admin/runtime_config_routes.js";
import { loadOrchServerEnvironment } from "../src/config.js";
import { registerWorkerRuntimeConfigRoutes } from "../src/runtime/worker_runtime_config_routes.js";
import {
  isNodeCredentialRouteAllowed,
  nodeCredentialRouteAllowlist,
} from "../src/runtime/node_credential_route_allowlist.js";
import {
  applyCentralRuntimeConfigSet,
  parseRuntimeConfigRecoveryArgs,
  parseRuntimeConfigSetPair,
} from "../src/system/runtime_config_recovery.js";
import {
  mergeCentralRuntimeConfigIntoOrchConfig,
  extractCentralRuntimeSeedFromEnv,
} from "../src/system/runtime_config_resolver.js";
import {
  CENTRAL_RUNTIME_CONFIG_KEY,
  NODE_RUNTIME_CONFIGS_KEY,
  createDefaultCentralRuntimeConfig,
  createDefaultNodeRuntimeConfig,
  maskCentralRuntimeConfig,
  maskNodeRuntimeConfig,
} from "../src/system/runtime_config_schema.js";
import {
  deleteNodeRuntimeConfig,
  fillUnsetCentralWorkerDefaults,
  getCentralRuntimeConfig,
  getNodeRuntimeConfigs,
  seedCentralRuntimeConfigIfAbsent,
  seedNodeRuntimeConfigIfAbsent,
  upsertCentralRuntimeConfig,
  upsertNodeRuntimeConfig,
} from "../src/system/runtime_config_store.js";

type SettingRow = {
  setting_key: string;
  value: unknown;
  version: number;
  updated_by: string;
};

function database(initial: Record<string, unknown> = {}) {
  const values = new Map<string, SettingRow>(
    Object.entries(initial).map(([key, value]) => [
      key,
      { setting_key: key, value: structuredClone(value), version: 1, updated_by: "seed" },
    ]),
  );
  const secrets = new Map<string, string>();
  const sql: any = vi.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
    const text = strings.join("?");
    if (text.includes("SELECT name, value FROM mcp_secrets") || text.includes("SELECT value FROM mcp_secrets")) {
      const names = Array.isArray(args[0]) ? args[0] : [args[0]];
      return names
        .filter((name: string) => secrets.has(name))
        .map((name: string) => ({ name, value: secrets.get(name)! }));
    }
    if (text.includes("INSERT INTO system_settings")) {
      const [key, value, updatedBy] = args;
      if (values.has(key)) return [];
      const row = { setting_key: key, value: structuredClone(value), version: 1, updated_by: updatedBy };
      values.set(key, row);
      return [structuredClone(row)];
    }
    if (text.includes("UPDATE system_settings")) {
      const [value, updatedBy, key, expectedVersion] = args;
      const row = values.get(key);
      if (!row || row.version !== expectedVersion) return [];
      row.value = structuredClone(value);
      row.version += 1;
      row.updated_by = updatedBy;
      return [structuredClone(row)];
    }
    if (text.includes("DELETE FROM system_settings")) {
      const [key, expectedVersion] = args;
      const row = values.get(key);
      if (!row || row.version !== expectedVersion) return [];
      values.delete(key);
      return [{ setting_key: key }];
    }
    if (text.includes("FROM system_settings")) {
      const row = values.get(args[0]);
      return row ? [structuredClone(row)] : [];
    }
    return [];
  });
  sql.json = (value: unknown) => value;
  return { sql, values, secrets };
}

function adminApp(sql: any, options: { admin?: () => boolean } = {}) {
  const app = Fastify();
  registerRuntimeConfigRoutes(app, {
    currentEmail: async () => "admin@example.com",
    isAdminEmail: async () => options.admin?.() ?? true,
    sql: async () => sql,
  });
  return app;
}

function workerApp(sql: any, principal?: { node_id: string }) {
  const app = Fastify();
  app.addHook("onRequest", async (request) => {
    if (principal && request.headers.authorization === "Bearer node-token") {
      (request as any).nodeCredentialPrincipal = {
        credential_id: "credential-1",
        node_id: principal.node_id,
        company_pc: false,
      };
    }
  });
  registerWorkerRuntimeConfigRoutes(app, { sql: async () => sql });
  return app;
}

describe("runtime config schema and masking", () => {
  it("removes every central and node secret and exposes configured booleans", () => {
    const central = createDefaultCentralRuntimeConfig();
    central.authBoundary.jwtSecret = "jwt-secret-value";
    central.authBoundary.systemBearerToken = "system-secret-value";
    central.authBoundary.dashboardAdminPassword = "admin-password-value";
    central.externalIngress.bearerToken = "ingress-secret-value";
    central.integrations.typesafeApiKey = "typesafe-secret-value";
    central.integrations.turnSummaryOpenaiKey = "turn-summary-secret-value";
    central.integrations.llmOpenaiApiKey = "llm-openai-secret-value";
    central.integrations.llmAnthropicApiKey = "llm-anthropic-secret-value";
    central.integrations.codexApiKey = "codex-secret-value";
    central.integrations.hanielOrchToken = "haniel-orch-secret-value";
    central.workerDefaults.sessionIsolationTestDatabaseUrl = "postgres://secret-db";

    const masked = maskCentralRuntimeConfig(central);
    const serialized = JSON.stringify(masked);
    for (const secret of [
      "jwt-secret-value",
      "system-secret-value",
      "admin-password-value",
      "ingress-secret-value",
      "typesafe-secret-value",
      "turn-summary-secret-value",
      "llm-openai-secret-value",
      "llm-anthropic-secret-value",
      "codex-secret-value",
      "haniel-orch-secret-value",
      "postgres://secret-db",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect("jwtSecret" in masked.authBoundary).toBe(false);
    expect(masked.authBoundary.jwtSecretConfigured).toBe(true);
    expect(masked.authBoundary.systemBearerTokenConfigured).toBe(true);
    expect(masked.authBoundary.dashboardAdminPasswordConfigured).toBe(true);
    expect(masked.externalIngress.bearerTokenConfigured).toBe(true);
    expect(masked.integrations.typesafeApiKeyConfigured).toBe(true);
    expect(masked.integrations.turnSummaryOpenaiKeyConfigured).toBe(true);
    expect(masked.integrations.llmOpenaiApiKeyConfigured).toBe(true);
    expect(masked.integrations.llmAnthropicApiKeyConfigured).toBe(true);
    expect(masked.integrations.codexApiKeyConfigured).toBe(true);
    expect(masked.integrations.hanielOrchTokenConfigured).toBe(true);
    expect(masked.workerDefaults.sessionIsolationTestDatabaseUrlConfigured).toBe(true);
    expect("codexApiKey" in masked.integrations).toBe(false);

    const node = createDefaultNodeRuntimeConfig();
    node.hanielDashboardToken = "node-dashboard-secret";
    node.overrides = {
      hanielOrchToken: "node-override-secret",
      workerDefaults: { sessionIsolationTestDatabaseUrl: "postgres://override-secret" },
    };
    const maskedNode = maskNodeRuntimeConfig(node);
    const nodeSerialized = JSON.stringify(maskedNode);
    for (const secret of ["node-dashboard-secret", "node-override-secret", "postgres://override-secret"]) {
      expect(nodeSerialized).not.toContain(secret);
    }
    expect(maskedNode.hanielDashboardTokenConfigured).toBe(true);
    expect("hanielDashboardToken" in maskedNode).toBe(false);
    expect(maskedNode.overrides?.hanielOrchTokenConfigured).toBe(true);
    expect("hanielOrchToken" in (maskedNode.overrides ?? {})).toBe(false);
    expect(maskedNode.overrides?.workerDefaults?.sessionIsolationTestDatabaseUrlConfigured).toBe(true);
  });

  it("rejects invalid enum and negative timeout values", () => {
    const node = createDefaultNodeRuntimeConfig();
    node.sessionIsolationMode = "invalid" as never;
    const central = createDefaultCentralRuntimeConfig();
    central.usageSummary.pollIntervalSeconds = -1;
    expect(() => maskNodeRuntimeConfig(node)).toThrow();
    expect(() => maskCentralRuntimeConfig(central)).toThrow();
  });
});

describe("central and node CAS updates", () => {
  it("preserves omitted secrets, deletes empty secrets, and rejects stale versions through admin routes", async () => {
    const { sql } = database();
    const app = adminApp(sql);

    try {
      const initial = await app.inject({ method: "GET", url: "/api/admin/settings/runtime-config" });
      expect(initial.statusCode).toBe(200);
      expect(initial.json()).toMatchObject({ version: 0, exists: false });

      const created = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/runtime-config",
        payload: {
          expectedVersion: 0,
          config: {
            authBoundary: { allowedEmail: "first@example.com", jwtSecret: "jwt-secret-1" },
            integrations: { typesafeApiKey: "typesafe-1" },
          },
        },
      });
      expect(created.statusCode).toBe(200);
      expect(created.body).not.toContain("jwt-secret-1");
      expect(created.body).not.toContain("typesafe-1");
      expect(created.json()).toMatchObject({
        version: 1,
        exists: true,
        config: {
          authBoundary: { allowedEmail: "first@example.com", jwtSecretConfigured: true },
          integrations: { typesafeApiKeyConfigured: true },
        },
      });
      const stored = await getCentralRuntimeConfig(sql);
      expect(stored.config?.authBoundary.jwtSecret).toBe("jwt-secret-1");
      expect(stored.config?.integrations.typesafeApiKey).toBe("typesafe-1");

      const updated = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/runtime-config",
        payload: {
          expectedVersion: 1,
          config: { authBoundary: { allowedEmail: "second@example.com" } },
        },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toMatchObject({
        version: 2,
        exists: true,
        config: {
          authBoundary: { allowedEmail: "second@example.com", jwtSecretConfigured: true },
          integrations: { typesafeApiKeyConfigured: true },
        },
      });
      const preserved = await getCentralRuntimeConfig(sql);
      expect(preserved.config?.authBoundary.jwtSecret).toBe("jwt-secret-1");
      expect(preserved.config?.integrations.typesafeApiKey).toBe("typesafe-1");

      const stale = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/runtime-config",
        payload: { expectedVersion: 1, config: { authBoundary: { allowedEmail: "stale@example.com" } } },
      });
      expect(stale.statusCode).toBe(409);

      const cleared = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/runtime-config",
        payload: { expectedVersion: 2, config: { authBoundary: { jwtSecret: "" } } },
      });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json()).toMatchObject({
        version: 3,
        exists: true,
        config: { authBoundary: { jwtSecretConfigured: false } },
      });
      expect((await getCentralRuntimeConfig(sql)).config?.authBoundary.jwtSecret).toBe("");
    } finally {
      await app.close();
    }
  });

  it("defaults unit folder sweep to enabled and persists a disabled override", async () => {
    const { sql } = database();
    const app = adminApp(sql);
    const url = "/api/admin/settings/node-runtime-configs/node-a";
    try {
      for (const [expectedVersion, config] of [{}, { unitFolderSweepEnabled: false }].entries()) {
        const result = await app.inject({ method: "PUT", url, payload: { expectedVersion, config } });
        expect(result.statusCode).toBe(200);
        expect((await getNodeRuntimeConfigs(sql)).nodes["node-a"]?.unitFolderSweepEnabled).toBe(expectedVersion === 0);
      }
    } finally {
      await app.close();
    }
  });

  it("handles node config CAS updates, secret preservation, and deletion", async () => {
    const { sql } = database();
    const app = adminApp(sql);
    const url = "/api/admin/settings/node-runtime-configs/node-a";

    try {
      const empty = await app.inject({ method: "GET", url: "/api/admin/settings/node-runtime-configs" });
      expect(empty.json()).toEqual({ version: 0, nodes: {} });

      const created = await app.inject({
        method: "PUT",
        url,
        payload: {
          expectedVersion: 0,
          config: {
            hanielDashboardUrl: "https://haniel.example",
            hanielDashboardToken: "node-dashboard-secret",
            overrides: {
              hanielOrchUrl: "https://orch.example",
              hanielOrchToken: "node-override-secret",
              workerDefaults: { logLevel: "debug" },
            },
          },
        },
      });
      expect(created.statusCode).toBe(200);
      expect(created.body).not.toContain("node-dashboard-secret");
      expect(created.body).not.toContain("node-override-secret");
      expect(created.json()).toMatchObject({
        version: 1,
        nodeId: "node-a",
        config: {
          hanielDashboardUrl: "https://haniel.example",
          hanielDashboardTokenConfigured: true,
          overrides: {
            hanielOrchUrl: "https://orch.example",
            hanielOrchTokenConfigured: true,
            workerDefaults: { logLevel: "debug" },
          },
        },
      });
      expect((await getNodeRuntimeConfigs(sql)).nodes["node-a"]?.hanielDashboardToken).toBe("node-dashboard-secret");

      const updated = await app.inject({
        method: "PUT",
        url,
        payload: {
          expectedVersion: 1,
          config: { overrides: { workerDefaults: { logLevel: "warn" } } },
        },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toMatchObject({
        version: 2,
        nodeId: "node-a",
        config: {
          hanielDashboardTokenConfigured: true,
          overrides: {
            hanielOrchTokenConfigured: true,
            workerDefaults: { logLevel: "warn" },
          },
        },
      });
      const preserved = (await getNodeRuntimeConfigs(sql)).nodes["node-a"];
      expect(preserved?.hanielDashboardToken).toBe("node-dashboard-secret");
      expect(preserved?.overrides?.hanielOrchToken).toBe("node-override-secret");

      const stale = await app.inject({
        method: "PUT",
        url,
        payload: { expectedVersion: 1, config: { worktreeMcpEnabled: true } },
      });
      expect(stale.statusCode).toBe(409);

      const cleared = await app.inject({
        method: "PUT",
        url,
        payload: { expectedVersion: 2, config: { hanielDashboardToken: "" } },
      });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json()).toMatchObject({
        nodeId: "node-a",
        config: { hanielDashboardTokenConfigured: false },
      });

      const staleDelete = await app.inject({
        method: "DELETE",
        url,
        payload: { expectedVersion: 1 },
      });
      expect(staleDelete.statusCode).toBe(409);

      const deleted = await app.inject({
        method: "DELETE",
        url,
        payload: { expectedVersion: 3 },
      });
      expect(deleted.statusCode).toBe(200);
      const after = await app.inject({ method: "GET", url: "/api/admin/settings/node-runtime-configs" });
      expect(after.json()).toEqual({ version: 4, nodes: {} });
    } finally {
      await app.close();
    }
  });

  it("forbids non-admin access and hides unexpected errors", async () => {
    const { sql } = database();
    let admin = false;
    const app = adminApp(sql, { admin: () => admin });
    try {
      const response = await app.inject({ method: "GET", url: "/api/admin/settings/runtime-config" });
      expect(response.statusCode).toBe(403);
      admin = true;
      const ok = await app.inject({ method: "GET", url: "/api/admin/settings/runtime-config" });
      expect(ok.statusCode).toBe(200);
    } finally {
      await app.close();
    }
    expect(CENTRAL_RUNTIME_CONFIG_KEY).toBe("central_runtime_config");
    expect(NODE_RUNTIME_CONFIGS_KEY).toBe("node_runtime_configs");
  });
});

describe("idempotent seeds", () => {
  it("seeds the central config only once and never overwrites an existing row", async () => {
    const { sql, values } = database();
    const seed = createDefaultCentralRuntimeConfig();
    seed.authBoundary.allowedEmail = "seed@example.com";
    expect(await seedCentralRuntimeConfigIfAbsent(sql, seed, "system:env-seed")).toEqual({ seeded: true });
    const changed = createDefaultCentralRuntimeConfig();
    changed.authBoundary.allowedEmail = "changed@example.com";
    expect(await seedCentralRuntimeConfigIfAbsent(sql, changed, "system:env-seed")).toEqual({ seeded: false });
    expect((values.get(CENTRAL_RUNTIME_CONFIG_KEY)?.value as any).authBoundary.allowedEmail).toBe("seed@example.com");
    expect((await getCentralRuntimeConfig(sql)).version).toBe(1);
  });

  it("keeps existing values when filling unset central worker defaults", async () => {
    const { sql } = database();
    const central = createDefaultCentralRuntimeConfig();
    central.workerDefaults.logLevel = "warn";
    await seedCentralRuntimeConfigIfAbsent(sql, central, "system:env-seed");

    const first = await fillUnsetCentralWorkerDefaults(sql, {
      workerDefaults: { logLevel: "debug", claudeSessionRuntimeMaxEntries: 32 },
      atom: { enabled: true, serverUrl: "https://atom.example" },
      integrations: { codexApiKey: "codex-secret" },
    }, "node:node-a");
    expect(first.updated).toBe(true);
    let stored = (await getCentralRuntimeConfig(sql)).config!;
    expect(stored.workerDefaults.logLevel).toBe("warn");
    expect(stored.workerDefaults.claudeSessionRuntimeMaxEntries).toBe(32);
    expect(stored.atom.enabled).toBe(true);
    expect(stored.atom.serverUrl).toBe("https://atom.example");
    expect(stored.integrations.codexApiKey).toBe("codex-secret");

    const second = await fillUnsetCentralWorkerDefaults(sql, {
      workerDefaults: { logLevel: "error", claudeSessionRuntimeMaxEntries: 64 },
      atom: { enabled: false, serverUrl: "https://changed.example" },
      integrations: { codexApiKey: "changed-secret" },
    }, "node:node-b");
    expect(second.updated).toBe(false);
    stored = (await getCentralRuntimeConfig(sql)).config!;
    expect(stored.workerDefaults.logLevel).toBe("warn");
    expect(stored.workerDefaults.claudeSessionRuntimeMaxEntries).toBe(32);
    expect(stored.atom.enabled).toBe(true);
    expect(stored.atom.serverUrl).toBe("https://atom.example");
    expect(stored.integrations.codexApiKey).toBe("codex-secret");
  });

  it("does not overwrite admin-modified central config when a worker seeds", async () => {
    const { sql } = database();
    await seedCentralRuntimeConfigIfAbsent(sql, createDefaultCentralRuntimeConfig(), "system:env-seed");
    const admin = adminApp(sql);
    const worker = workerApp(sql);
    try {
      const adminUpdate = await admin.inject({
        method: "PUT",
        url: "/api/admin/settings/runtime-config",
        payload: {
          expectedVersion: 1,
          config: {
            atom: { enabled: false },
            workerDefaults: { logLevel: "info" },
            integrations: { codexApiKey: "" },
          },
        },
      });
      expect(adminUpdate.statusCode).toBe(200);

      const seeded = await worker.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-a",
          nodeConfig: { worktreeMcpEnabled: true },
          workerDefaults: { logLevel: "debug", claudeSessionRuntimeMaxEntries: 32 },
          atom: { enabled: true, serverUrl: "https://atom.example" },
          integrations: { codexApiKey: "codex-secret" },
        },
      });
      expect(seeded.statusCode).toBe(200);
      expect(seeded.json()).toMatchObject({ nodeId: "node-a", seeded: true, centralFilled: false });
      const stored = (await getCentralRuntimeConfig(sql)).config!;
      expect(stored.atom.enabled).toBe(false);
      expect(stored.atom.serverUrl).toBe("");
      expect(stored.workerDefaults.logLevel).toBe("info");
      expect(stored.workerDefaults.claudeSessionRuntimeMaxEntries).toBe(16);
      expect(stored.integrations.codexApiKey).toBe("");
    } finally {
      await admin.close();
      await worker.close();
    }
  });

  it("seeds node configs and central defaults idempotently through POST /api/worker-config/seed", async () => {
    const { sql } = database();
    const central = createDefaultCentralRuntimeConfig();
    central.workerDefaults.logLevel = "warn";
    await seedCentralRuntimeConfigIfAbsent(sql, central, "system:env-seed");
    const app = workerApp(sql);

    try {
      const first = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-a",
          nodeConfig: {
            soulstreamBackends: ["claude"],
            worktreeMcpEnabled: true,
            hanielDashboardToken: "node-secret",
          },
          workerDefaults: { logLevel: "debug", claudeSessionRuntimeMaxEntries: 32 },
          atom: { enabled: true, serverUrl: "https://atom.example" },
          integrations: { codexApiKey: "codex-secret" },
        },
      });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ nodeId: "node-a", seeded: true, centralFilled: true });
      expect((await getNodeRuntimeConfigs(sql)).nodes["node-a"]).toMatchObject({
        soulstreamBackends: ["claude"],
        worktreeMcpEnabled: true,
        hanielDashboardToken: "node-secret",
      });
      let centralStored = (await getCentralRuntimeConfig(sql)).config!;
      expect(centralStored.workerDefaults.logLevel).toBe("warn");
      expect(centralStored.workerDefaults.claudeSessionRuntimeMaxEntries).toBe(32);
      expect(centralStored.atom.enabled).toBe(true);
      expect(centralStored.integrations.codexApiKey).toBe("codex-secret");

      const second = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-a",
          nodeConfig: {
            soulstreamBackends: ["codex"],
            worktreeMcpEnabled: false,
            hanielDashboardToken: "changed-node-secret",
          },
          workerDefaults: { logLevel: "error", claudeSessionRuntimeMaxEntries: 64 },
          atom: { enabled: false, serverUrl: "https://changed-atom.example" },
          integrations: { codexApiKey: "changed-codex-secret" },
        },
      });
      expect(second.statusCode).toBe(200);
      expect(second.json()).toMatchObject({ nodeId: "node-a", seeded: false, centralFilled: false });
      expect((await getNodeRuntimeConfigs(sql)).nodes["node-a"]).toMatchObject({
        soulstreamBackends: ["claude"],
        worktreeMcpEnabled: true,
        hanielDashboardToken: "node-secret",
      });
      centralStored = (await getCentralRuntimeConfig(sql)).config!;
      expect(centralStored.workerDefaults.logLevel).toBe("warn");
      expect(centralStored.workerDefaults.claudeSessionRuntimeMaxEntries).toBe(32);
      expect(centralStored.atom.enabled).toBe(true);
      expect(centralStored.atom.serverUrl).toBe("https://atom.example");
      expect(centralStored.integrations.codexApiKey).toBe("codex-secret");

      expect(await seedNodeRuntimeConfigIfAbsent(sql, "node-a", { worktreeMcpEnabled: false }, "seed")).toEqual({ seeded: false });
      expect(await seedNodeRuntimeConfigIfAbsent(sql, "node-b", { worktreeMcpEnabled: true }, "seed")).toEqual({ seeded: true });
    } finally {
      await app.close();
    }
  });

  it("records per-node overrides for differing worker defaults, atom, and missing haniel orch", async () => {
    const { sql } = database();
    await seedCentralRuntimeConfigIfAbsent(sql, createDefaultCentralRuntimeConfig(), "system:env-seed");
    const app = workerApp(sql);
    const ruleRootIds = ["11111111-1111-4111-8111-111111111111"];

    try {
      const first = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-a",
          workerDefaults: { logLevel: "debug", claudeSessionRuntimeIdleTtlMs: 600_000 },
          atom: { enabled: true, serverUrl: "https://atom.example", ruleRootIds },
          integrations: { hanielOrchUrl: "https://orch.example", hanielOrchToken: "orch-token" },
          nodeConfig: { worktreeMcpEnabled: true },
        },
      });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ nodeId: "node-a", seeded: true });

      const second = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-b",
          workerDefaults: { logLevel: "error", claudeSessionRuntimeIdleTtlMs: 600_000 },
          atom: { enabled: false, serverUrl: "https://atom.example", ruleRootIds },
          integrations: { hanielOrchUrl: null, hanielOrchToken: "" },
          nodeConfig: { worktreeMcpEnabled: false },
        },
      });
      expect(second.statusCode).toBe(200);
      expect(second.json()).toMatchObject({ nodeId: "node-b", seeded: true });

      const runtime = await app.inject({
        method: "GET",
        url: "/api/worker-config/runtime?node_id=node-b",
      });
      expect(runtime.statusCode).toBe(200);
      expect(runtime.json().config).toMatchObject({
        atom: { enabled: false, serverUrl: "https://atom.example", ruleRootIds },
        integrations: { hanielOrchUrl: null, hanielOrchToken: "" },
        workerDefaults: { logLevel: "error", claudeSessionRuntimeIdleTtlMs: 600_000 },
        node: { worktreeMcpEnabled: false },
      });
      expect((await getNodeRuntimeConfigs(sql)).nodes["node-b"]?.overrides).toEqual({
        atomEnabled: false,
        hanielOrchUrl: null,
        hanielOrchToken: "",
        workerDefaults: { logLevel: "error" },
      });
    } finally {
      await app.close();
    }
  });

  it("keeps a worker's isolation test database URL node-local instead of central defaults", async () => {
    const { sql } = database();
    await seedCentralRuntimeConfigIfAbsent(sql, createDefaultCentralRuntimeConfig(), "system:env-seed");
    const app = workerApp(sql);
    const nodeAUrl = "postgres://tester@127.0.0.1:15432/soulstream_test";

    try {
      const first = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-a",
          workerDefaults: { sessionIsolationTestDatabaseUrl: nodeAUrl },
          nodeConfig: {
            sessionIsolationMode: "enforce",
            sessionIsolationTestDatabase: "15432:15433",
          },
        },
      });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ nodeId: "node-a", seeded: true });
      expect((await getCentralRuntimeConfig(sql)).config?.workerDefaults.sessionIsolationTestDatabaseUrl)
        .toBe("");

      const nodeARuntime = await app.inject({
        method: "GET",
        url: "/api/worker-config/runtime?node_id=node-a",
      });
      expect(nodeARuntime.statusCode).toBe(200);
      expect(nodeARuntime.json().config.workerDefaults.sessionIsolationTestDatabaseUrl).toBe(nodeAUrl);

      const second = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: { nodeId: "node-b", nodeConfig: {} },
      });
      expect(second.statusCode).toBe(200);
      expect(second.json()).toMatchObject({ nodeId: "node-b", seeded: true });

      const nodeBRuntime = await app.inject({
        method: "GET",
        url: "/api/worker-config/runtime?node_id=node-b",
      });
      expect(nodeBRuntime.statusCode).toBe(200);
      expect(nodeBRuntime.json().config.workerDefaults.sessionIsolationTestDatabaseUrl).toBe("");
    } finally {
      await app.close();
    }
  });

  it("fills the global codex key from the first node that sets it and keeps it afterwards", async () => {
    const { sql } = database();
    await seedCentralRuntimeConfigIfAbsent(sql, createDefaultCentralRuntimeConfig(), "system:env-seed");
    const app = workerApp(sql);

    try {
      const first = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-a",
          workerDefaults: { logLevel: "debug" },
          integrations: { codexApiKey: "" },
          nodeConfig: {},
        },
      });
      expect(first.statusCode).toBe(200);
      expect((await getCentralRuntimeConfig(sql)).config?.integrations.codexApiKey).toBe("");

      const second = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-b",
          integrations: { codexApiKey: "node-b-codex" },
          nodeConfig: {},
        },
      });
      expect(second.statusCode).toBe(200);
      expect((await getCentralRuntimeConfig(sql)).config?.integrations.codexApiKey)
        .toBe("node-b-codex");

      const third = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-c",
          integrations: { codexApiKey: "node-c-codex" },
          nodeConfig: {},
        },
      });
      expect(third.statusCode).toBe(200);
      expect((await getCentralRuntimeConfig(sql)).config?.integrations.codexApiKey)
        .toBe("node-b-codex");
    } finally {
      await app.close();
    }
  });

  it("rejects worker-invalid settings on admin save", async () => {
    const { sql } = database();
    const app = adminApp(sql);

    try {
      const observe = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/node-runtime-configs/node-a",
        payload: { expectedVersion: 0, config: { sessionIsolationMode: "observe" } },
      });
      expect(observe.statusCode).toBe(422);

      const backend = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/node-runtime-configs/node-a",
        payload: { expectedVersion: 0, config: { soulstreamBackends: ["unknown"] } },
      });
      expect(backend.statusCode).toBe(422);

      const retention = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/runtime-config",
        payload: {
          expectedVersion: 0,
          config: { workerDefaults: { claudeBackgroundRetentionCapMs: 0 } },
        },
      });
      expect(retention.statusCode).toBe(422);
    } finally {
      await app.close();
    }
  });
});

describe("DB priority merge and bootstrap loading", () => {
  const minimalEnv = {
    ENVIRONMENT: "production",
    HOST: "0.0.0.0",
    PORT: "5200",
    DATABASE_URL: "postgres://test@localhost/test_db",
    AUTH_BEARER_TOKEN: "auth-token",
  };

  it("loads with only bootstrap keys when non-bootstrap validation is deferred", () => {
    expect(() => loadOrchServerEnvironment(minimalEnv)).toThrow();
    const raw = loadOrchServerEnvironment(minimalEnv, { deferNonBootstrapValidation: true });
    expect(raw.host).toBe("0.0.0.0");
    expect(raw.port).toBe(5200);
    expect(raw.database_url).toBe("postgres://test@localhost/test_db");
  });

  it("uses DB values over differing env values and passes production validation", () => {
    const raw = loadOrchServerEnvironment({
      ...minimalEnv,
      SOULSTREAM_PUBLIC_URL: "https://env.example",
      CORS_ALLOWED_ORIGINS: "https://env-cors.example",
      LEGACY_SERVICE_ACCESS: "off",
      ALLOWED_EMAIL: "env@example.com",
      JWT_SECRET: "env-jwt-secret",
      DASHBOARD_ADMIN_PASSWORD: "env-password",
      DASHBOARD_DIR: "/srv/env-dashboard",
      ATOM_ENABLED: "true",
    }, { deferNonBootstrapValidation: true });
    const db = createDefaultCentralRuntimeConfig();
    db.authBoundary.allowedEmail = "db@example.com";
    db.authBoundary.corsAllowedOrigins = ["https://db.example"];
    db.authBoundary.soulstreamPublicUrl = "https://soulstream.example";
    db.authBoundary.legacyServiceAccess = "on";
    db.authBoundary.jwtSecret = "db-jwt-secret";
    db.authBoundary.dashboardAdminPassword = "db-password";
    db.atom.enabled = false;
    db.orchestrator.dashboardDir = "/srv/soulstream/dashboard";
    db.usageSummary.sharedAccounts = [["claude", "node-a", "node-b"]];

    const effective = mergeCentralRuntimeConfigIntoOrchConfig(raw, db);
    expect(effective.environment).toBe("production");
    expect(effective.database_url).toBe(minimalEnv.DATABASE_URL);
    expect(effective.auth_bearer_token).toBe("auth-token");
    expect(effective.allowed_email).toBe("db@example.com");
    expect(effective.cors_allowed_origins).toEqual(["https://db.example"]);
    expect(effective.soulstream_public_url).toBe("https://soulstream.example");
    expect(effective.legacy_service_access).toBe("on");
    expect(effective.jwt_secret).toBe("db-jwt-secret");
    expect(effective.dashboard_admin_password).toBe("db-password");
    expect(effective.atom_enabled).toBe(false);
    expect(effective.dashboard_dir).toBe("/srv/soulstream/dashboard");
    expect(effective.usage_summary_shared_accounts).toEqual([
      { provider: "claude", nodeIds: ["node-a", "node-b"] },
    ]);
  });

  it("keeps DB blanks, empty arrays, nulls, and false authoritative over env", () => {
    const raw = loadOrchServerEnvironment({
      ...minimalEnv,
      SOULSTREAM_PUBLIC_URL: "https://env.example",
      CORS_ALLOWED_ORIGINS: "https://env-cors.example",
      LEGACY_SERVICE_ACCESS: "on",
      ALLOWED_EMAIL: "env@example.com",
      ATOM_ENABLED: "true",
      ATOM_SERVER_URL: "https://env-atom.example",
      ATOM_PUBLIC_URL: "https://env-public.example",
      TYPESAFE_API_KEY: "env-typesafe",
      MCP_ALLOWED_HOSTS: "env-host.example",
      USAGE_SUMMARY_SHARED_ACCOUNTS: "claude:env-node-a,env-node-b",
      SOULSTREAM_INSTALL_LANGUAGE: "ja",
    }, { deferNonBootstrapValidation: true });
    const db = createDefaultCentralRuntimeConfig();
    db.authBoundary.allowedEmail = "";
    db.authBoundary.soulstreamPublicUrl = "https://db.example";
    db.authBoundary.corsAllowedOrigins = ["https://db-cors.example"];
    db.authBoundary.legacyServiceAccess = "off";
    db.atom.enabled = false;
    db.atom.serverUrl = "";
    db.atom.publicUrl = null;
    db.externalIngress.mcpAllowedHosts = [];
    db.usageSummary.sharedAccounts = [];
    db.integrations.typesafeApiKey = "";
    db.orchestrator.installLanguage = null;

    const effective = mergeCentralRuntimeConfigIntoOrchConfig(raw, db);
    expect(effective.allowed_email).toBe("");
    expect(effective.soulstream_public_url).toBe("https://db.example");
    expect(effective.cors_allowed_origins).toEqual(["https://db-cors.example"]);
    expect(effective.legacy_service_access).toBe("off");
    expect(effective.atom_enabled).toBe(false);
    expect(effective.atom_server_url).toBe("");
    expect(effective.atom_public_url).toBeUndefined();
    expect(effective.mcp_allowed_hosts).toEqual([]);
    expect(effective.usage_summary_shared_accounts).toEqual([]);
    expect(effective.typesafe_api_key).toBe("");
    expect(effective.install_language).toBeUndefined();

    const emptyCorsDb = createDefaultCentralRuntimeConfig();
    emptyCorsDb.authBoundary.soulstreamPublicUrl = "https://db.example";
    emptyCorsDb.authBoundary.corsAllowedOrigins = [];
    expect(() => mergeCentralRuntimeConfigIntoOrchConfig(raw, emptyCorsDb))
      .toThrow(/CORS_ALLOWED_ORIGINS/);

  });

  it("fails when login boundary values are missing from DB", () => {
    const raw = loadOrchServerEnvironment(minimalEnv, { deferNonBootstrapValidation: true });
    const db = createDefaultCentralRuntimeConfig();
    expect(() => mergeCentralRuntimeConfigIntoOrchConfig(raw, db)).toThrow(/SOULSTREAM_PUBLIC_URL/);
    db.authBoundary.soulstreamPublicUrl = "https://soulstream.example";
    expect(() => mergeCentralRuntimeConfigIntoOrchConfig(raw, db)).toThrow(/CORS_ALLOWED_ORIGINS/);
  });

  it("extracts a seed draft from the env config", () => {
    const raw = loadOrchServerEnvironment({
      ...minimalEnv,
      SOULSTREAM_PUBLIC_URL: "https://soulstream.example",
      CORS_ALLOWED_ORIGINS: "https://app.example",
      LEGACY_SERVICE_ACCESS: "on",
      ALLOWED_EMAIL: "seed@example.com",
      JWT_SECRET: "jwt-env",
      ATOM_ENABLED: "true",
      ATOM_SERVER_URL: "https://atom.example",
      USAGE_SUMMARY_SHARED_ACCOUNTS: "claude:node-a,node-b",
    });
    const seed = extractCentralRuntimeSeedFromEnv(raw);
    expect(seed.authBoundary).toMatchObject({
      allowedEmail: "seed@example.com",
      soulstreamPublicUrl: "https://soulstream.example",
      corsAllowedOrigins: ["https://app.example"],
      legacyServiceAccess: "on",
      jwtSecret: "jwt-env",
    });
    expect(seed.atom).toMatchObject({ enabled: true, serverUrl: "https://atom.example" });
    expect(seed.usageSummary.sharedAccounts).toEqual([["claude", "node-a", "node-b"]]);
  });
});

describe("worker runtime config and route allowlist", () => {
  it("merges global defaults, node overrides, and the opencode-go-api-key secret", async () => {
    const central = createDefaultCentralRuntimeConfig();
    central.atom.enabled = true;
    central.atom.serverUrl = "https://central-atom.example";
    central.atom.ruleRootIds = ["11111111-1111-4111-8111-111111111111"];
    central.authBoundary.jwtSecret = "central-jwt-secret";
    central.integrations.typesafeApiKey = "typesafe-key";
    central.integrations.turnSummaryOpenaiKey = "turn-key";
    central.integrations.hanielOrchUrl = "https://central-orch.example";
    central.integrations.hanielOrchToken = "central-orch-secret";
    central.workerDefaults.logLevel = "warn";
    central.workerDefaults.mcpAllowedHosts = ["central-host"];
    const node = createDefaultNodeRuntimeConfig();
    node.worktreeMcpEnabled = true;
    node.sessionIsolationMode = "enforce";
    node.hanielDashboardToken = "node-dash-secret";
    node.overrides = {
      atomEnabled: false,
      atomServerUrl: "https://node-atom.example",
      atomRuleRootIds: ["22222222-2222-4222-8222-222222222222"],
      hanielOrchUrl: "https://node-orch.example",
      hanielOrchToken: "node-orch-secret",
      workerDefaults: { logLevel: "debug", claudeSessionRuntimeMaxEntries: 32 },
    };
    const { sql, secrets } = database({
      [CENTRAL_RUNTIME_CONFIG_KEY]: central,
      [NODE_RUNTIME_CONFIGS_KEY]: { nodes: { "node-a": node } },
    });
    secrets.set("opencode-go-api-key", "opencode-secret");
    const app = workerApp(sql);

    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/worker-config/runtime?node_id=node-a",
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toMatchObject({
        version: 1,
        centralVersion: 1,
        nodeConfigsVersion: 1,
        nodeId: "node-a",
        config: {
          nodeId: "node-a",
          atom: {
            enabled: false,
            serverUrl: "https://node-atom.example",
            ruleRootIds: ["22222222-2222-4222-8222-222222222222"],
          },
          authBoundary: { jwtSecret: "central-jwt-secret" },
          integrations: {
            typesafeApiKey: "typesafe-key",
            turnSummaryOpenaiKey: "turn-key",
            hanielOrchUrl: "https://node-orch.example",
            hanielOrchToken: "node-orch-secret",
            opencodeGoApiKey: "opencode-secret",
          },
          workerDefaults: {
            logLevel: "debug",
            claudeSessionRuntimeMaxEntries: 32,
            mcpAllowedHosts: ["central-host"],
          },
          node: {
            worktreeMcpEnabled: true,
            sessionIsolationMode: "enforce",
            hanielDashboardToken: "node-dash-secret",
          },
        },
      });
      const admin = adminApp(sql);
      try {
        const unset = (unsetOverrides: string[]) => admin.inject({
          method: "PUT", url: "/api/admin/settings/node-runtime-configs/node-a",
          payload: { expectedVersion: 1, config: { overrides: { atomServerUrl: "https://ignored.example" } }, unsetOverrides },
        });
        expect((await unset(["workerDefaults.unknown"])).statusCode).toBe(422);
        expect((await getNodeRuntimeConfigs(sql)).nodes["node-a"]?.overrides).toEqual(node.overrides);
        expect((await unset(["atomServerUrl", "workerDefaults.logLevel", "hanielOrchToken"])).statusCode).toBe(200);
        const updated = await app.inject({ method: "GET", url: "/api/worker-config/runtime?node_id=node-a" });
        expect(updated.json().config).toMatchObject({
          atom: { serverUrl: central.atom.serverUrl },
          workerDefaults: { logLevel: central.workerDefaults.logLevel, claudeSessionRuntimeMaxEntries: 32 },
          integrations: { hanielOrchToken: central.integrations.hanielOrchToken },
        });
      } finally {
        await admin.close();
      }
      expect(body.config.integrations).not.toHaveProperty("openaiKey");
    } finally {
      await app.close();
    }
  });

  it("returns 404 for an unseeded node until its seed creates the node config", async () => {
    const { sql } = database();
    await seedCentralRuntimeConfigIfAbsent(sql, createDefaultCentralRuntimeConfig(), "system:env-seed");
    const app = workerApp(sql);

    try {
      const missing = await app.inject({
        method: "GET",
        url: "/api/worker-config/runtime?node_id=node-new",
      });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toMatchObject({
        detail: { error: { code: "RUNTIME_CONFIG_NODE_NOT_FOUND" } },
      });

      const seeded = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        payload: {
          nodeId: "node-new",
          nodeConfig: { sessionIsolationMode: "enforce", worktreeMcpEnabled: true },
        },
      });
      expect(seeded.statusCode).toBe(200);
      expect(seeded.json()).toMatchObject({ nodeId: "node-new", seeded: true });

      const runtime = await app.inject({
        method: "GET",
        url: "/api/worker-config/runtime?node_id=node-new",
      });
      expect(runtime.statusCode).toBe(200);
      expect(runtime.json()).toMatchObject({
        nodeId: "node-new",
        config: { node: { sessionIsolationMode: "enforce", worktreeMcpEnabled: true } },
      });
    } finally {
      await app.close();
    }
  });

  it("enforces node credential matching and registers both worker routes in the allowlist", async () => {
    const central = createDefaultCentralRuntimeConfig();
    const { sql } = database({
      [CENTRAL_RUNTIME_CONFIG_KEY]: central,
      [NODE_RUNTIME_CONFIGS_KEY]: { nodes: { "node-a": createDefaultNodeRuntimeConfig() } },
    });
    const app = workerApp(sql, { node_id: "node-a" });
    try {
      const allowed = await app.inject({
        method: "GET",
        url: "/api/worker-config/runtime?node_id=node-a",
        headers: { authorization: "Bearer node-token" },
      });
      expect(allowed.statusCode).toBe(200);
      const denied = await app.inject({
        method: "GET",
        url: "/api/worker-config/runtime?node_id=node-b",
        headers: { authorization: "Bearer node-token" },
      });
      expect(denied.statusCode).toBe(403);
      const seedDenied = await app.inject({
        method: "POST",
        url: "/api/worker-config/seed",
        headers: { authorization: "Bearer node-token" },
        payload: { nodeId: "node-b", nodeConfig: {} },
      });
      expect(seedDenied.statusCode).toBe(403);
    } finally {
      await app.close();
    }

    expect(nodeCredentialRouteAllowlist).toEqual(expect.arrayContaining([
      { method: "GET", routeUrl: "/api/worker-config/runtime" },
      { method: "POST", routeUrl: "/api/worker-config/seed" },
    ]));
    expect(isNodeCredentialRouteAllowed({ method: "GET", routeUrl: "/api/worker-config/runtime" })).toBe(true);
    expect(isNodeCredentialRouteAllowed({ method: "POST", routeUrl: "/api/worker-config/seed" })).toBe(true);
  });
});

describe("recovery CLI helpers", () => {
  it("parses --set arguments and updates typed nested fields", () => {
    expect(parseRuntimeConfigSetPair("authBoundary.allowedEmail=ops@example.com")).toEqual({
      path: "authBoundary.allowedEmail",
      value: "ops@example.com",
    });
    expect(parseRuntimeConfigRecoveryArgs([
      "--env-file", "/tmp/runtime.env",
      "--set", "authBoundary.allowedEmail=ops@example.com",
      "--set", "authBoundary.tailscaleAuthEnabled=false",
    ])).toEqual({
      show: false,
      envFile: "/tmp/runtime.env",
      sets: [
        { path: "authBoundary.allowedEmail", value: "ops@example.com" },
        { path: "authBoundary.tailscaleAuthEnabled", value: "false" },
      ],
      importEnv: false,
      workerSeedFile: undefined,
      workerSeedStdin: false,
      overwrite: { publicUrl: false, atomPublicUrl: false, tailscale: false, backends: false, adminPassword: false },
    });
    expect(parseRuntimeConfigRecoveryArgs(["--show"])).toMatchObject({ show: true, sets: [] });

    let config = createDefaultCentralRuntimeConfig();
    config = applyCentralRuntimeConfigSet(config, "authBoundary.allowedEmail", "ops@example.com");
    config = applyCentralRuntimeConfigSet(config, "authBoundary.tailscaleAuthEnabled", "true");
    config = applyCentralRuntimeConfigSet(config, "usageSummary.pollIntervalSeconds", "600");
    config = applyCentralRuntimeConfigSet(config, "authBoundary.corsAllowedOrigins", "https://a.example,https://b.example");
    config = applyCentralRuntimeConfigSet(config, "authBoundary.jwtSecret", "recovered-secret");
    expect(config.authBoundary.allowedEmail).toBe("ops@example.com");
    expect(config.authBoundary.tailscaleAuthEnabled).toBe(true);
    expect(config.authBoundary.corsAllowedOrigins).toEqual(["https://a.example", "https://b.example"]);
    expect(config.authBoundary.jwtSecret).toBe("recovered-secret");
    expect(config.usageSummary.pollIntervalSeconds).toBe(600);
    expect(JSON.stringify(maskCentralRuntimeConfig(config))).not.toContain("recovered-secret");
    expect(() => applyCentralRuntimeConfigSet(config, "missing.field", "x")).toThrow();
  });
});

describe("store helper edge cases", () => {
  it("returns defaults through direct store calls and keeps node deletes guarded", async () => {
    const { sql } = database();
    expect(await getCentralRuntimeConfig(sql)).toEqual({ exists: false, version: 0, config: null });
    const saved = await upsertCentralRuntimeConfig(sql, {
      orchestrator: { installLanguage: "ko" },
    }, 0, "admin");
    expect(saved.version).toBe(1);
    expect(saved.config.orchestrator.installLanguage).toBe("ko");
    await expect(upsertCentralRuntimeConfig(sql, {}, 0, "admin")).rejects.toMatchObject({ statusCode: 409 });

    const nodeSaved = await upsertNodeRuntimeConfig(sql, "node-a", { worktreeMcpEnabled: true }, 0, "admin");
    expect(nodeSaved.version).toBe(1);
    await expect(deleteNodeRuntimeConfig(sql, "missing", 1, "admin")).rejects.toMatchObject({ statusCode: 404 });
    await expect(deleteNodeRuntimeConfig(sql, "node-a", 2, "admin")).rejects.toMatchObject({ statusCode: 409 });
    expect(createDefaultNodeRuntimeConfig().sessionIsolationMode).toBe("off");
  });
});

describe("node maxConcurrentSessions runtime config", () => {
  it("defaults to null, accepts a positive limit, fills legacy payloads with null, and rejects zero", () => {
    expect(createDefaultNodeRuntimeConfig().maxConcurrentSessions).toBeNull();

    const configured = { ...createDefaultNodeRuntimeConfig(), maxConcurrentSessions: 4 };
    expect(maskNodeRuntimeConfig(configured).maxConcurrentSessions).toBe(4);

    const { maxConcurrentSessions: _omitted, ...legacy } = createDefaultNodeRuntimeConfig();
    expect(maskNodeRuntimeConfig(legacy as never).maxConcurrentSessions).toBeNull();

    expect(() => maskNodeRuntimeConfig({
      ...createDefaultNodeRuntimeConfig(),
      maxConcurrentSessions: 0,
    })).toThrow();
  });
});
