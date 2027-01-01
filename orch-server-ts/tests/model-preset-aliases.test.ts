import { describe, expect, it, vi } from "vitest";

import { ModelCatalogSchema } from "@soulstream/model-catalog";

import { resolveCardTarget } from "../src/cards/card_target_resolution.js";
import type { CardRow } from "../src/cards/control_plane/card_types.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import { ConversationCatalog } from "../src/conversation/conversation_catalog.js";
import { ModelPresetAvailabilityService } from "../src/model/model_preset_availability.js";
import { executeNodeAgentProfileRoute } from "../src/node/node_agent_profile_routes.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { SessionCommandRouter } from "../src/session/session_command_router.js";
import { SummarySettings } from "../src/settings/summary_settings.js";

const catalog = ModelCatalogSchema.parse({
  schema_version: 1,
  groups: [],
  presets: [
    { id: "codex-6.1-quebec", label: "Quebec 6.1", backend: "codex", model: "model-q1" },
    { id: "claude-6.1-sigma", label: "Sigma 6.1", backend: "claude", model: "model-s1" },
  ],
  preset_aliases: [{ id: "codex-quebec", target: "codex-6.1-quebec", label: "Quebec" }],
  models: [],
  price_snapshot: { price_version: "price-a", as_of: "2025-01-01", checked_at: "2025-01-01", currency: "USD",
    unit: "per-million", model_mapping_version: "mapping-a", refreshed_model_rows: {}, sources: {}, assumptions: [] },
  persistent_defaults: { fallback_models: [] },
  task_defaults: { turn_summary: {}, turn_story: {}, instruction_extraction: {} },
  provider_model_prefixes: [],
});

function setup() {
  const registry = new InMemoryNodeRegistry();
  registry.registerNode({
    type: "node_register",
    node_id: "node-a",
    agents: [{ id: "agent-q", backend: "claude" }],
    supported_backends: ["claude", "codex"],
    model_presets: [
      { id: "codex-quebec", alias_of: "codex-6.1-quebec", label: "Quebec", backend: "codex", model: "model-q1", available: true, usage_provider: "codex" },
      { id: "codex-6.1-quebec", label: "Quebec 6.1", backend: "codex", model: "model-q1", available: true, usage_provider: "codex" },
      { id: "claude-6.1-sigma", label: "Sigma 6.1", backend: "claude", model: "model-s1", available: true, usage_provider: "claude" },
    ],
  });
  const router = new SessionCommandRouter({ registry });
  const availability = new ModelPresetAvailabilityService(registry, {
    getSummary: () => ({ generatedAt: "", collectedAt: null, nodes: [] }),
    getLimitRejection: () => null,
    getClaudePoolAccountsForAvailability: (_nodeId, accounts) => accounts,
  }, { snapshot: () => catalog });
  return { registry, router, availability };
}

describe("family-name presets in the orchestrator", () => {
  it("selects the node for a session created by family name and hands the node the numbered preset", () => {
    const { router } = setup();
    const routed = router.createSession({
      type: "create_session", agentSessionId: "sess-1", prompt: "hello",
      nodeId: "node-a", profile: "agent-q", model_preset: "codex-quebec",
    });
    expect(routed.node.nodeId).toBe("node-a");
    expect(routed.command.message).toMatchObject({ model_preset: "codex-6.1-quebec" });
  });

  it("lists the family-name entry for list_node_model_presets without reporting it unknown", async () => {
    const { availability } = setup();
    const result = await executeMcpTool({ cluster: { sessions: { router: { waitForNode: vi.fn(async () => {}) } }, nodeAgentProfiles: {
      provider: { listAgentProfiles: vi.fn(async () => ({})) },
      modelPresetProvider: { listForNode: (nodeId: string) => availability.listForNode(nodeId), isRetiredPreset: () => false },
    } } } as never, "list_node_model_presets", { node_id: "node-a", preset_ids: ["codex-quebec"] },
    { principal: "internal", callerSessionId: "caller", nodeId: "node-a" } as never);

    const content = (result as unknown as { structuredContent: { model_presets: unknown[]; unknown_preset_ids?: string[] } }).structuredContent;
    expect(content.model_presets).toEqual([expect.objectContaining({ id: "codex-quebec", alias_of: "codex-6.1-quebec" })]);
    expect(content.unknown_preset_ids ?? []).toEqual([]);
  });

  it("accepts a family name as an agent profile default preset and still rejects an unknown name", async () => {
    const save = (preset: string) => executeMcpTool({ cluster: { centralAgentProfiles: {
      repository: { get: async () => null, put: async (input: object) => ({ ...input, version: 1, createdAt: "", updatedAt: "" }) },
      bundleRepository: { list: async () => [] },
      modelCatalog: { snapshot: () => catalog },
    } } } as never, "update_central_agent_profile",
    { agent_id: "agent-a", name: "Agent A", expected_version: null, default_preset: preset },
    { principal: "internal", callerSessionId: "caller", nodeId: "node-a" } as never);

    expect(await save("codex-quebec")).toMatchObject({ structuredContent: { default_preset: "codex-quebec" } });
    expect(await save("codex-missing")).toMatchObject({ isError: true, structuredContent: { code: "MODEL_PRESET_NOT_FOUND" } });
  });

  it("resolves a card that names a family name to the numbered preset", () => {
    const { router, availability } = setup();
    const card = { id: "card-1", node_id: "node-a", assignee_agent_id: "agent-q", model_preset: "codex-quebec" } as CardRow;
    const target = resolveCardTarget({ router, availability, defaultExecutionNodeId: () => "node-a", warn: vi.fn() }, card);
    expect(target).toMatchObject({ nodeId: "node-a", agentId: "agent-q", modelPreset: "codex-6.1-quebec", available: true });
  });

  it("omits retired alias names from chooser lists while still resolving them by name", async () => {
    const retiredCatalog = ModelCatalogSchema.parse({
      ...catalog,
      preset_aliases: [
        ...(catalog.preset_aliases ?? []),
        { id: "old-sol", target: "codex-6.1-quebec", label: "Old Sol", retired_model: "gpt-old-sol" },
      ],
    });
    const registry = new InMemoryNodeRegistry();
    registry.registerNode({
      type: "node_register",
      node_id: "node-a",
      agents: [{ id: "agent-q", backend: "claude" }],
      supported_backends: ["claude", "codex"],
      model_presets: [
        { id: "old-sol", alias_of: "codex-6.1-quebec", label: "Old Sol", backend: "codex", model: "model-q1", available: true, usage_provider: "codex" },
        { id: "codex-quebec", alias_of: "codex-6.1-quebec", label: "Quebec", backend: "codex", model: "model-q1", available: true, usage_provider: "codex" },
        { id: "codex-6.1-quebec", label: "Quebec 6.1", backend: "codex", model: "model-q1", available: true, usage_provider: "codex" },
        { id: "claude-6.1-sigma", label: "Sigma 6.1", backend: "claude", model: "model-s1", available: true, usage_provider: "claude" },
      ],
    });
    const availability = new ModelPresetAvailabilityService(registry, {
      getSummary: () => ({ generatedAt: "", collectedAt: null, nodes: [] }),
      getLimitRejection: () => null,
      getClaudePoolAccountsForAvailability: (_nodeId, accounts) => accounts,
    }, { snapshot: () => retiredCatalog });

    const route = await executeNodeAgentProfileRoute({
      provider: {
        listAgentProfiles: async () => ({}),
        getUserPortrait: async () => ({ status: "missing" }),
        previewAgentContext: async () => ({}),
      },
      modelPresetProvider: availability,
    }, "model-presets", "node-a");
    expect(route.status).toBe(200);
    const routeIds = (route.body as { model_presets: { id: string }[] }).model_presets.map((preset) => preset.id);
    expect(routeIds).toContain("codex-quebec");
    expect(routeIds).not.toContain("old-sol");

    const conversation = new ConversationCatalog({
      defaultNodeId: "node-a",
      modelCatalog: { snapshot: () => retiredCatalog },
      listNodes: () => [{ nodeId: "node-a", connected: true }],
      listKnownForNode: (nodeId, viewer) => availability.listKnownForNode(nodeId, viewer),
      listAgentProfiles: async () => ({ "agent-q": { name: "Q" } }),
    });
    const modelIds = (await conversation.models("agent-q")).models.map((model) => model.id);
    expect(modelIds).toContain("codex-quebec");
    expect(modelIds).not.toContain("old-sol");

    expect(availability.resolveStaticForNode("node-a", "old-sol")).toMatchObject({
      id: "old-sol",
      alias_of: "codex-6.1-quebec",
    });

    const summary = new SummarySettings(async () => ({} as never), { snapshot: () => retiredCatalog }, () => {});
    const { selectable_preset_ids } = await summary.get();
    expect(selectable_preset_ids).toContain("codex-quebec");
    expect(selectable_preset_ids).not.toContain("old-sol");
  });
});
