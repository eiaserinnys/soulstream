import { describe, expect, it } from "vitest";

import { knownModelPresets } from "../src/model/model_catalog_source.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { ModelCatalogSettings } from "../src/settings/model_catalog_settings.js";
import { PersistentDefaultsSettings } from "../src/settings/persistent_defaults_settings.js";
import { modelCatalogSqlHarness, syntheticModelCatalog } from "./helpers/model_catalog.js";

const actor = "tester@example.test";

function setup() {
  const registry = new InMemoryNodeRegistry();
  const catalogSql = modelCatalogSqlHarness();
  const catalog = new ModelCatalogSettings(async () => catalogSql as never, { snapshot: syntheticModelCatalog },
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

  it("uses a stored document that references an id missing from its presets", async () => {
    const f = setup();
    const document = { ...syntheticModelCatalog(), persistent_defaults: { model_preset: "preset-b", fallback_models: [] } };
    await f.catalogSql`INSERT ${document}`;
    await f.catalog.start();

    expect(f.catalog.snapshot().persistent_defaults.model_preset).toBe("preset-b");
    expect(f.catalog.runtime()).toMatchObject({ version: 1, value: { persistent_defaults: { model_preset: "preset-b" } } });
    f.catalog.close();
  });
});
