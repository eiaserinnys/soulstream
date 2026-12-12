import { parseModelCatalogYaml, type ModelCatalogConfig } from "@soulstream/model-catalog";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import { AgentRegistry } from "../src/agent_registry.js";
import { ModelCatalog, subscribeModelCatalogReannounce } from "../src/model_catalog.js";
import { TaskEngineTurnRunner } from "../src/task/task_engine_turn_runner.js";
import type { Task } from "../src/task/task_models.js";
import { CommandDispatcher } from "../src/upstream/dispatcher.js";
import { buildRegistrationMsg } from "../src/upstream/registration.js";

const SECRET_VALUE = "plain-value-of-secret-a";

const catalogDocument = parseModelCatalogYaml(`
schema_version: 1
groups: []
presets:
  - id: preset-a
    label: Preset A
    backend: claude
    model: model-a
    env:
      CUSTOM_TOKEN: "{{secret:secret-a}}"
  - id: preset-b
    label: Preset B
    backend: claude
    model: model-b
    env:
      CUSTOM_TOKEN: "\${CUSTOM_SOURCE_B}"
models:
  - provider: claude
    model: model-a
    aliases: []
    display_name: Model A
    rates: { input: 2, cache_read: 1, cache_write_5m: 3, cache_write_1h: 4, output: 5 }
price_snapshot:
  price_version: price-a
  rate_compatible_price_versions: []
  as_of: "2025-01-01"
  checked_at: "2025-01-01"
  currency: USD
  unit: per-million
  model_mapping_version: mapping-a
  refreshed_model_rows: {}
  sources: {}
  assumptions: []
persistent_defaults: { model_preset: preset-a, fallback_models: [] }
task_defaults:
  turn_summary: { model_preset: preset-a }
  turn_story: { model_preset: preset-a }
  instruction_extraction: { model_preset: preset-a }
provider_model_prefixes: []
`);

const agent: AgentProfile = {
  id: "agent-a",
  name: "Agent A",
  backend: "claude",
  workspace_dir: "/tmp/agent-a",
};

function claudeTask(catalog: ModelCatalog, presetId: string): Task {
  return {
    agentSessionId: `session-${presetId}`,
    prompt: "prompt",
    status: "running",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
    modelPreset: presetId,
    modelPresetBackend: "claude",
    modelPresetEnv: catalog.resolve(presetId).env,
  };
}

function setup() {
  const catalog = new ModelCatalog({ snapshot: (): ModelCatalogConfig => catalogDocument } as never);
  const logger = pino({ enabled: false });
  const announced: string[] = [];
  const responses: unknown[] = [];
  const announce = () => buildRegistrationMsg({
    nodeId: "node-a",
    host: "127.0.0.1",
    port: 1,
    userName: "",
    agentRegistry: new AgentRegistry([agent]),
    modelCatalog: catalog,
  });
  const reannounceAgentCatalog = vi.fn(async () => { announced.push(JSON.stringify(announce())); });
  subscribeModelCatalogReannounce({
    store: catalog.presetSecrets,
    currentAdapter: () => ({ reannounceAgentCatalog }),
  });
  const dispatcher = new CommandDispatcher({
    send: async (message) => { responses.push(message); },
    logger,
    nodeId: "node-a",
    agentRegistry: new AgentRegistry([agent]),
    taskManager: {} as never,
    taskExecutor: {} as never,
    modelCatalog: catalog,
  });
  const receive = (requestId: string) => dispatcher.dispatch({
    type: "model_preset_secrets_sync",
    requestId,
    secrets: { "secret-a": SECRET_VALUE },
  });
  const turnEnv = (presetId: string) => new TaskEngineTurnRunner({ modelCatalog: catalog })
    .buildCompactExecuteParams(claudeTask(catalog, presetId), agent).extraEnv;
  const availability = () => catalog.advertise({ CUSTOM_SOURCE_B: "value-b" })
    .map(({ id, available, reason }) => ({ id, available, reason }));
  return { announce, announced, responses, reannounceAgentCatalog, receive, turnEnv, availability };
}

describe("model preset central secrets", () => {
  it("resolves a received secret for advertisement and the next turn without exposing it", async () => {
    const node = setup();
    expect(node.announce().capabilities).toMatchObject({ model_preset_secrets_v1: true });
    expect(node.availability()).toEqual([
      { id: "preset-a", available: false, reason: "env_unresolved" },
      { id: "preset-b", available: true, reason: undefined },
    ]);

    await node.receive("request-1");

    expect(node.responses).toEqual([
      { type: "model_preset_secrets_sync", requestId: "request-1", success: true },
    ]);
    expect(node.availability()[0]).toEqual({ id: "preset-a", available: true, reason: undefined });
    expect(node.reannounceAgentCatalog).toHaveBeenCalledTimes(1);
    expect(node.announced[0]).toContain("\"id\":\"preset-a\"");
    expect(node.announced[0]).not.toContain(SECRET_VALUE);
    expect(node.turnEnv("preset-a")).toEqual({ CUSTOM_TOKEN: SECRET_VALUE });

    await node.receive("request-2");

    expect(node.responses).toHaveLength(2);
    expect(node.reannounceAgentCatalog).toHaveBeenCalledTimes(1);
  });

  it("keeps process env references as they were", async () => {
    vi.stubEnv("CUSTOM_SOURCE_B", "value-b");
    try {
      const node = setup();
      expect(node.turnEnv("preset-b")).toEqual({ CUSTOM_TOKEN: "value-b" });
      await node.receive("request-1");
      expect(node.turnEnv("preset-b")).toEqual({ CUSTOM_TOKEN: "value-b" });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
