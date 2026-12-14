import { describe, expect, it } from "vitest";

import { knownModelPresets } from "../src/model/model_catalog_source.js";
import { sessionListQueryHandlers } from "../src/mcp/session_list_query_handlers.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { ModelCatalogSettings } from "../src/settings/model_catalog_settings.js";
import { PersistentDefaultsSettings } from "../src/settings/persistent_defaults_settings.js";
import { modelCatalogSqlHarness, syntheticModelCatalog } from "./helpers/model_catalog.js";

const actor = "tester@example.test";

function setup(initial = syntheticModelCatalog()) {
  const registry = new InMemoryNodeRegistry();
  const catalogSql = modelCatalogSqlHarness(initial);
  const catalog = new ModelCatalogSettings(async () => catalogSql as never,
    () => {}, () => registry.listAdvertisedModelPresets());
  const defaultsSql = modelCatalogSqlHarness();
  const defaults = new PersistentDefaultsSettings(async () => defaultsSql as never, catalog, () => {});
  const advertise = () => {
    const { node } = registry.registerNode({ type: "node_register", node_id: "node-a", model_presets: [
      { id: "preset-b", label: "Preset B", backend: "codex", model: "model-b", available: true, usage_provider: "codex" },
    ] });
    registry.disconnectNode(node.nodeId, { connectionId: node.connectionId, reason: "closed" });
  };
  return { catalog, catalogSql, defaults, advertise };
}

function saveAgentPreset(source: PersistentDefaultsSettings) {
  const repository = { get: async () => null, put: async (input: object) => ({ ...input, version: 1, createdAt: "", updatedAt: "" }) };
  return executeMcpTool({ cluster: { centralAgentProfiles: {
    repository, bundleRepository: { list: async () => [] }, modelCatalog: source,
  } } } as never, "update_central_agent_profile",
  { agent_id: "agent-a", name: "Agent A", expected_version: null, default_preset: "preset-b" }, { principal: "internal", callerSessionId: "session-a", nodeId: "node-a" } as never);
}

describe("node-advertised model presets", () => {
  it("accepts persistent defaults and an agent default preset only once a node has advertised the id", async () => {
    const f = setup();
    await f.catalog.start();
    const value = { model_preset: "preset-b", reasoning_effort: null, fallback_models: [] };
    const put = () => f.defaults.put({ value, expectedVersion: 0, updatedBy: actor });

    await expect(put()).rejects.toMatchObject({ statusCode: 422 });
    expect(await saveAgentPreset(f.defaults)).toMatchObject({ isError: true, structuredContent: { code: "MODEL_PRESET_NOT_FOUND" } });

    f.advertise();

    expect(await put()).toMatchObject({ version: 1, value });
    expect(f.defaults.snapshot().persistent_defaults.model_preset).toBe("preset-b");
    expect(await saveAgentPreset(f.defaults)).toMatchObject({ structuredContent: { default_preset: "preset-b" } });
    expect(knownModelPresets(f.defaults).map((preset) => preset.id)).toEqual(["preset-a", "preset-b"]);
  });

  it("reports the backend of a stored session whose preset only a node advertised", async () => {
    const f = setup();
    f.advertise();
    const sessions = [{ session_id: "session-b", model_preset: "preset-b", created_at: new Date(), updated_at: new Date() }];
    const result = await sessionListQueryHandlers.list_sessions({
      cards: { resolveAccess: () => ({ restricted: false, allowedFolderIds: [] }) },
      sessions: { repositoryProvider: async () => ({ sessionReads: {
        listSessionsSummary: async () => ({ sessions, total: sessions.length }),
      } }) },
      cluster: { centralAgentProfiles: { modelCatalog: f.defaults } },
    } as never, {}, { principal: "internal", callerSessionId: null, nodeId: "node-a" } as never);

    expect(result.structuredContent?.sessions).toEqual([
      expect.objectContaining({ session_id: "session-b", model_preset: "preset-b", backend: "codex" }),
    ]);
  });

  it("uses a stored document that references an id missing from its presets", async () => {
    const document = { ...syntheticModelCatalog(), persistent_defaults: { model_preset: "preset-b", fallback_models: [] } };
    const f = setup(document);
    await f.catalog.start();

    expect(f.catalog.snapshot().persistent_defaults.model_preset).toBe("preset-b");
    expect(f.catalog.runtime()).toMatchObject({ version: 1, value: { persistent_defaults: { model_preset: "preset-b" } } });
    f.catalog.close();
  });
});
