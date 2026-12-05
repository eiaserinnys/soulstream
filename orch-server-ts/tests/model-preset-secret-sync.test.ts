import { describe, expect, it, vi } from "vitest";

import type { ModelCatalogConfig } from "@soulstream/model-catalog";
import {
  InMemoryNodeRegistry,
  NodeCommandTransportHub,
  SessionCommandTransportBridge,
  createApp,
  parseOrchServerConfig,
  type NodeRegistrationPayload,
} from "../src/index.js";
import { createMcpCentralService } from "../src/mcp_central/service.js";
import { ModelPresetSecretSyncService } from "../src/model/model_preset_secret_sync_service.js";
import { syntheticModelCatalog } from "./helpers/model_catalog.js";

const secretRef = (name: string) => `{{secret:${name}}}`;

function catalog(): ModelCatalogConfig {
  const base = syntheticModelCatalog();
  const preset = base.presets[0]!;
  return {
    ...base,
    presets: [
      { ...preset, env: { TOKEN: secretRef("secret-a"), PREFIXED: `x-${secretRef("secret-partial")}` } },
      { ...preset, id: "preset-b", env: { TOKEN: secretRef("secret-b") } },
    ],
  };
}

/** mcp_secrets와 설정 판만 가진 SQL 대역. 서버 정의와 프로필은 MCP 전용 비밀 하나를 참조한다. */
function secretSql() {
  const secrets = new Map<string, string>([
    ["secret-a", "value-a"],
    ["secret-b", "value-b"],
    ["secret-partial", "value-partial"],
    ["secret-mcp", "value-mcp"],
  ]);
  let revision = 0;
  const run = async (strings: TemplateStringsArray, ...args: unknown[]): Promise<unknown[]> => {
    const query = strings.join("?");
    if (query.includes("mcp_config_state")) return [{ current_revision: ++revision }];
    if (query.includes("INSERT INTO mcp_secrets")) {
      secrets.set(args[0] as string, args[1] as string);
      return [];
    }
    if (query.includes("DELETE FROM mcp_secrets")) {
      return secrets.delete(args[0] as string) ? [{ name: args[0] }] : [];
    }
    if (query.includes("SELECT name, value FROM mcp_secrets")) {
      return (args[0] as string[]).flatMap((name) =>
        secrets.has(name) ? [{ name, value: secrets.get(name) }] : []);
    }
    if (query.includes("FROM mcp_secrets")) {
      return [...secrets.keys()].map((name) => ({ name, updated_at: null }));
    }
    if (query.includes("FROM mcp_servers")) {
      return [{ id: "server-a", name: null, type: "stdio", version: 1, node_scope: [], node_overrides: {}, icon: null,
        config: { command: "run", env: { TOKEN: secretRef("secret-mcp") } } }];
    }
    if (query.includes("FROM mcp_profiles")) return [];
    throw new Error(query);
  };
  const sql = Object.assign(run, { begin: async <T>(work: (tx: unknown) => Promise<T>) => work(sql) });
  return { sql: sql as never, secrets };
}

function harness(options: { capable?: boolean } = {}) {
  const registry = new InMemoryNodeRegistry({
    requestIdGenerator: ({ sequence, commandType }) => `${commandType}-${sequence}`,
  });
  const transports = new NodeCommandTransportHub();
  const sent: Array<Record<string, unknown>> = [];
  const registration: NodeRegistrationPayload = {
    type: "node_register",
    node_id: "node-a",
    capabilities: options.capable === false ? {} : { model_preset_secrets_v1: true },
    model_presets: [{ id: "preset-a", label: "Preset A", backend: "claude", available: false }],
  };
  const registered = registry.registerNode(registration);
  const source = { nodeId: "node-a", connectionId: registered.node.connectionId };
  transports.attach({
    ...source,
    transport: {
      send: (data) => {
        const message = JSON.parse(data) as Record<string, unknown>;
        sent.push(message);
        registry.receiveNodeMessage(source, {
          type: "model_preset_secrets_sync", requestId: message.requestId, success: true,
        });
      },
    },
  });
  const database = secretSql();
  const onWarning = vi.fn();
  const sync = new ModelPresetSecretSyncService({
    registry,
    bridge: new SessionCommandTransportBridge({ registry, transports }),
    modelCatalog: { snapshot: catalog },
    resolveSql: async () => database.sql,
    onWarning,
  });
  return { registry, registered, source, sync, sent, database, onWarning };
}

const sentSecrets = (sent: Array<Record<string, unknown>>) => sent.map((message) => message.secrets);

describe("model preset secret sync", () => {
  it("sends only the references of presets the node advertised", async () => {
    const node = harness();
    node.sync.acceptNodeEvents(node.registered.events);
    await vi.waitFor(() => expect(node.sent).toHaveLength(1));
    expect(node.sent[0]).toMatchObject({ type: "model_preset_secrets_sync" });
    expect(sentSecrets(node.sent)).toEqual([{ "secret-a": "value-a" }]);

    node.sync.acceptNodeEvents(node.registry.refreshNodeRegistration(node.source, {
      type: "node_register",
      node_id: "node-a",
      model_presets: [{ id: "preset-a" }, { id: "preset-b" }],
    }));
    await vi.waitFor(() => expect(node.sent).toHaveLength(2));
    expect(sentSecrets(node.sent)[1]).toEqual({ "secret-a": "value-a", "secret-b": "value-b" });
    expect(node.onWarning).not.toHaveBeenCalled();
  });

  it("sends nothing to a node without the capability", async () => {
    const node = harness({ capable: false });
    node.sync.acceptNodeEvents(node.registered.events);
    await node.sync.sendAll();
    expect(node.sent).toEqual([]);
  });

  it("resends after a secret is saved and refuses to delete a referenced one", async () => {
    const node = harness();
    const service = createMcpCentralService({
      resolveSql: async () => node.database.sql,
      modelCatalog: { snapshot: catalog },
    });
    const app = createApp({
      config: parseOrchServerConfig({ environment: "test", databaseUrl: "postgres://soulstream_test@localhost/soulstream_test", authBearerToken: "test-token" }),
      mcpCentralRoutes: {
        service,
        provider: { currentEmail: () => "admin@example.com", isAdminEmail: () => true },
        onConfigWritten: () => { void node.sync.sendAll(); },
      },
    });
    try {
      const saved = await app.inject({ method: "PUT", url: "/api/mcp/secrets/secret-a", payload: { value: "value-a-next" } });
      expect(saved.statusCode).toBe(200);
      await vi.waitFor(() => expect(sentSecrets(node.sent)).toEqual([{ "secret-a": "value-a-next" }]));

      const refused = await app.inject({ method: "DELETE", url: "/api/mcp/secrets/secret-b" });
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ code: "MCP_SECRET_INUSE" });
      expect(refused.body).not.toContain("value-b");
      expect(node.database.secrets.has("secret-b")).toBe(true);
    } finally {
      await app.close();
    }
  });
});
