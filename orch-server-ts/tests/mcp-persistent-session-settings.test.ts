import { SERVICE_CALLER } from "../src/auth/service_caller.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { SessionResourceAccessError } from "../src/session/session_resource_access.js";
import { PersistentSessionSettingsService } from "../src/session/persistent_session_settings_service.js";
import { ModelPresetAvailabilityError } from "../src/model/model_preset_availability.js";
import { describe, expect, it, vi } from "vitest";
import type { CallToolResult } from "@soulstream/mcp-contract";
import {
  buildPersistentSettingsMetadataEntry,
  readStoredPersistentSettings,
  type PersistentSessionSettings,
} from "@soulstream/wire-schema/persistent-session-settings";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalogStore();
const CATALOG = catalog.snapshot();


const currentSettings: PersistentSessionSettings = {
  default_model: { model_preset: "claude-sigma", reasoning_effort: "high" },
  fallback_models: [{ model_preset: "codex-6.1-quebec", reasoning_effort: "high" }],
  show_generation_separator: true,
  show_character: true,
  show_jev_candidates: true,
  turn_usage_mode: "collapsed",
  show_turn_usage: true,
  animate_character: true,
  show_work_details: true,
  notify_node_connected: true,
};

function setup(modelCatalog: { snapshot: () => typeof CATALOG } = catalog) {
  const rows = new Map<string, Record<string, unknown>>();
  const accessCalls: unknown[] = [];
  const commandPayloads: Record<string, unknown>[] = [];
  const modelChanges: string[] = [];
  let callerEmail = "owner@example.com";
  let limitRejected = false;
  const nodesWithoutProfile = new Set<string>();
  const requireAvailable = vi.fn((_nodeId: string, _presetId: string, options?: { allowLimitRejected?: boolean }) => {
    if (limitRejected && options?.allowLimitRejected !== true) {
      throw new ModelPresetAvailabilityError("MODEL_PRESET_UNAVAILABLE", "provider rejected the preset");
    }
  });
  const makeRow = (sessionId: string, persistent = true) => ({
    session_id: sessionId,
    session_type: "claude",
    node_id: "node-1",
    agent_id: "agent-1",
    display_name: "Persistent session",
    folder_id: "folder-1",
    model_preset: "claude-sigma",
    model: "claude-opus-model",
    reasoning_effort: "high",
    metadata: [
      { type: "persistent_session", value: { enabled: persistent } },
      buildPersistentSettingsMetadataEntry(currentSettings),
    ],
  });
  const service = new PersistentSessionSettingsService({ defaultExecutionNodeId:()=>"node-a", connectedNodeIds: () => ["node-m"],
    reads: async () => ({
      getSession: async (id: string) => rows.get(id) ?? null,
      listPersistentSessions: async () => [],
    }),
    access: {
      resolveAccess: async () => ({ restricted: false, allowedFolderIds: [] }) as never,
      requireSessionAccess: async (input: { request: unknown; sessionId: string; verifiedAccess?: { restricted: boolean; allowedFolderIds?: readonly string[] } }) => {
        accessCalls.push(input);
        const accessInput = input as { request: unknown; verifiedAccess?: { restricted: boolean; allowedFolderIds?: readonly string[] } };
        if (accessInput.request === SERVICE_CALLER && accessInput.verifiedAccess?.allowedFolderIds?.includes("folder-1") !== true) {
          throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Folder access denied", 403);
        }
      },
      requireFolderAccess: async () => undefined,
    },
    catalog: { renameSession: async () => undefined },
    commands: {
      router: { routeExistingSessionPendingCommand: async (payload: Record<string, unknown>) => payload as never },
      bridge: {
        sendPendingCommand: async (payload: Record<string, unknown>) => {
          commandPayloads.push(payload);
          const row = rows.get(String(payload.agentSessionId))!;
          const previous = readStoredPersistentSettings(row.metadata, CATALOG.persistent_defaults.fallback_models)
            ?? currentSettings;
          const patch = (payload.settings ?? {}) as Record<string, unknown>;
          const turnUsageMode = typeof patch.turn_usage_mode === "string"
            ? patch.turn_usage_mode
            : patch.show_turn_usage === undefined
              ? previous.turn_usage_mode
              : patch.show_turn_usage ? "collapsed" : "hidden";
          const next = {
            ...previous,
            ...patch,
            turn_usage_mode: turnUsageMode,
            show_turn_usage: turnUsageMode !== "hidden",
          } as PersistentSessionSettings;
          row.metadata = [
            ...(row.metadata as Array<Record<string, unknown>>).filter(entry => entry.type !== "persistent_settings"),
            buildPersistentSettingsMetadataEntry(next),
          ];
          const modelChanged = (patch.default_model as { model_preset?: string } | undefined)?.model_preset
            !== undefined && (patch.default_model as { model_preset: string }).model_preset !== previous.default_model?.model_preset;
          const modelChange = modelChanged ? "next_execution_start" : "none";
          modelChanges.push(modelChange);
          return { persistent: true, modelChange };
        },
      },
      timeoutMs: 1_000,
    } as never,
    createSession: async () => ({ status: 201, body: {} }),
    modelCatalog,
    presets: {
      resolveStaticForNode: (_nodeId: string, id: string) => ({
        id,
        backend: id.startsWith("claude-")
          ? "claude"
          : id === "gemini-4-argon"
            ? "antigravity"
            : id.startsWith("opencode-") ? "opencode" : "codex",
        available: true,
        supported_efforts: ["high", "medium"],
        default_effort: "high",
      }),
      requireAvailable,
    } as never,
    profiles: { listAgentProfiles: async (nodeId: string) => nodesWithoutProfile.has(nodeId) ? {} : { "agent-1": { name: "Agent One" } } },
  } as never);
  const resolveSessionOwner = vi.fn(async (id: string) => id === "caller-session"
    ? { ownerEmail: callerEmail, callerInfo: { email: callerEmail }, access: callerEmail === "owner@example.com" ? { restricted: true, allowedFolderIds: ["folder-1"] } : { restricted: true, allowedFolderIds: [] } }
    : null);
  const options = { persistentSessionSettings: service, resolveSessionOwner } as unknown as McpHostOptions;
  const call = (args: Record<string, unknown>, callerSessionId: string | null = "caller-session") =>
    executeMcpTool(options, "update_persistent_session_settings" as never, args, {
      principal: "internal", callerSessionId, nodeId: "node-1",
    }) as Promise<CallToolResult>;
  return { rows, accessCalls, commandPayloads, modelChanges, makeRow, service, resolveSessionOwner, call,
    requireAvailable,
    setLimitRejected: (value: boolean) => { limitRejected = value; },
    removeProfileFrom: (nodeId: string) => { nodesWithoutProfile.add(nodeId); },
    setCallerEmail: (email: string) => { callerEmail = email; } };
}

describe("update_persistent_session_settings MCP tool", () => {
  it("allows a rejected preset for an existing default change but not for new PAS creation", async () => {
    const h = setup();
    h.rows.set("mcp-session", h.makeRow("mcp-session"));
    h.setLimitRejected(true);

    const updated = await h.service.update({} as never, "mcp-session", {
      settings: { default_model: { model_preset: "codex-6.1-quebec", reasoning_effort: "high" } },
    });
    expect(updated.model_change).toBe("next_execution_start");
    expect(h.commandPayloads).toHaveLength(1);
    expect(h.requireAvailable).toHaveBeenNthCalledWith(1, "node-1", "codex-6.1-quebec", { allowLimitRejected: true });

    await expect(h.service.create({} as never, {
      display_name: "New PAS",
      agent_id: "agent-1",
      settings: { default_model: { model_preset: "codex-6.1-quebec", reasoning_effort: "high" } },
    }, { warn: vi.fn() })).rejects.toMatchObject({ statusCode: 422, code: "INVALID_MODEL_PRESET" });
    expect(h.requireAvailable).toHaveBeenNthCalledWith(2, "node-m", "codex-6.1-quebec");
  });

  it("keeps the stored target node when a save without a node changes only the effort", async () => {
    const h = setup();
    const row = h.makeRow("mcp-session");
    row.metadata = [
      { type: "persistent_session", value: { enabled: true } },
      buildPersistentSettingsMetadataEntry({ ...currentSettings, default_model: { model_preset: "claude-sigma", reasoning_effort: "high", node_id: "alternate-node" } }),
    ];
    h.rows.set("mcp-session", row);

    await h.service.update({} as never, "mcp-session", {
      settings: { default_model: { model_preset: "claude-sigma", reasoning_effort: "medium" } },
    });
    expect(h.commandPayloads.at(-1)?.settings).toMatchObject({
      default_model: { model_preset: "claude-sigma", reasoning_effort: "medium", node_id: "alternate-node" },
    });

    await h.service.update({} as never, "mcp-session", {
      settings: { default_model: { model_preset: "codex-6.1-quebec", reasoning_effort: "high" } },
    });
    expect((h.commandPayloads.at(-1)?.settings as { default_model: Record<string, unknown> }).default_model)
      .not.toHaveProperty("node_id");
  });

  it("starts the same model on another node from that node's default effort", async () => {
    const h = setup();
    const row = h.makeRow("mcp-session");
    row.metadata = [
      { type: "persistent_session", value: { enabled: true } },
      buildPersistentSettingsMetadataEntry({ ...currentSettings, default_model: { model_preset: "claude-sigma", reasoning_effort: "medium", node_id: "alternate-node" } }),
    ];
    h.rows.set("mcp-session", row);

    // The screens show the preset default for a choice on another node and send no effort for it.
    await h.service.update({} as never, "mcp-session", {
      settings: { default_model: { model_preset: "claude-sigma", reasoning_effort: null, node_id: "node-1" } },
    });
    expect(h.commandPayloads.at(-1)?.settings).toMatchObject({
      default_model: { model_preset: "claude-sigma", reasoning_effort: "high", node_id: "node-1" },
    });
    expect(h.requireAvailable).toHaveBeenLastCalledWith("node-1", "claude-sigma", { allowLimitRejected: true });
  });

  it("refuses a run node where the session's agent profile is not installed", async () => {
    const h = setup();
    const row = h.makeRow("mcp-session");
    row.metadata = [
      { type: "persistent_session", value: { enabled: true } },
      buildPersistentSettingsMetadataEntry({ ...currentSettings, default_model: { model_preset: "claude-sigma", reasoning_effort: "high", node_id: "alternate-node" } }),
    ];
    h.rows.set("mcp-session", row);
    h.removeProfileFrom("bare-node");

    await expect(h.service.update({} as never, "mcp-session", {
      settings: { default_model: { model_preset: "claude-sigma", reasoning_effort: null, node_id: "bare-node" } },
    })).rejects.toMatchObject({ statusCode: 422, code: "INVALID_MODEL_NODE" });
    expect(h.commandPayloads).toHaveLength(0);

    // Only a change of node is checked: the stored node keeps taking effort changes after its profile goes.
    h.removeProfileFrom("alternate-node");
    await h.service.update({} as never, "mcp-session", {
      settings: { default_model: { model_preset: "claude-sigma", reasoning_effort: "medium", node_id: "alternate-node" } },
    });
    expect(h.commandPayloads.at(-1)?.settings).toMatchObject({
      default_model: { model_preset: "claude-sigma", reasoning_effort: "medium", node_id: "alternate-node" },
    });
  });

  it("keeps a session that works in a worktree on its own node", async () => {
    const h = setup();
    h.rows.set("worktree-session", { ...h.makeRow("worktree-session"), worktree_id: "worktree-1" });

    await expect(h.service.update({} as never, "worktree-session", {
      settings: { default_model: { model_preset: "claude-sigma", reasoning_effort: null, node_id: "alternate-node" } },
    })).rejects.toMatchObject({ statusCode: 422, code: "INVALID_MODEL_NODE" });
    expect(h.commandPayloads).toHaveLength(0);

    await h.service.update({} as never, "worktree-session", {
      settings: { default_model: { model_preset: "claude-sigma", reasoning_effort: "medium", node_id: "node-1" } },
    });
    expect(h.commandPayloads.at(-1)?.settings).toMatchObject({
      default_model: { model_preset: "claude-sigma", reasoning_effort: "medium" },
    });
  });

  it("sends global fallbacks only when enabling without supplied or stored fallbacks", async () => {
    const configuredFallbacks = [{ model_preset: "opencode-example", reasoning_effort: null }];
    const h = setup({ snapshot: () => ({ ...CATALOG, persistent_defaults: {
      ...CATALOG.persistent_defaults, fallback_models: configuredFallbacks,
    } }) });
    const row = h.makeRow("enable", false);
    row.metadata = [{ type: "persistent_session", value: { enabled: false } },
      { type: "persistent_settings", value: {} }] as typeof row.metadata;
    h.rows.set("enable", row);
    await h.service.update({} as never, "enable", { enabled: true });
    expect(h.commandPayloads[0]).toMatchObject({ enabled: true, settings: { fallback_models: configuredFallbacks } });
    const stored = h.makeRow("stored", false);
    h.rows.set("stored", stored);
    await h.service.update({} as never, "stored", { enabled: true });
    expect(h.commandPayloads[1]!.settings).toBeUndefined();
    const supplied = h.makeRow("supplied", false);
    supplied.metadata = row.metadata;
    h.rows.set("supplied", supplied);
    await h.service.update({} as never, "supplied", { enabled: true, settings: { show_character: false } });
    expect(h.commandPayloads[2]).toMatchObject({ settings: { show_character: false } });
    expect(h.commandPayloads[2]!.settings).not.toHaveProperty("fallback_models");
    const fresh = h.makeRow("fresh", false);
    fresh.metadata = [{ type: "persistent_session", value: { enabled: false } }] as typeof fresh.metadata;
    h.rows.set("fresh", fresh);
    await h.service.update({} as never, "fresh", { enabled: true });
    expect(h.commandPayloads[3]).toMatchObject({ settings: { fallback_models: configuredFallbacks } });
  });

  it("saves ordered fallback ranks through MCP and returns them on read", async () => {
    const h = setup();
    h.rows.set("mcp-session", h.makeRow("mcp-session"));
    const fallbacks = [
      { model_preset: "gemini-4-argon", reasoning_effort: "high" },
      { model_preset: "codex-6.1-quebec", reasoning_effort: "high" },
    ];

    const updated = await h.call({ session_id: "mcp-session", fallback_models: fallbacks });
    const reloaded = await h.service.get({} as never, "mcp-session");

    expect(updated.isError).not.toBe(true);
    expect(h.commandPayloads[0]).toMatchObject({ settings: { fallback_models: fallbacks } });
    expect((updated.structuredContent as { settings: unknown }).settings).toMatchObject({
      fallback_models: fallbacks,
    });
    expect(reloaded.session.settings.fallback_models).toEqual(fallbacks);
  });

  it("rejects unsupported backends in fallback ranks with 422", async () => {
    const h = setup();
    h.rows.set("mcp-session", h.makeRow("mcp-session"));

    await expect(h.service.update({} as never, "mcp-session", {
      settings: {
        fallback_models: [{ model_preset: "opencode-unsupported", reasoning_effort: "high" }],
      },
    })).rejects.toMatchObject({ statusCode: 422, code: "INVALID_MODEL_PRESET" });
  });

  it("reads legacy single fallback metadata and null as a list", () => {
    const legacySelection = { model_preset: "codex-6.1-quebec", reasoning_effort: "high" };
    const legacy = readStoredPersistentSettings([{
      type: "persistent_settings",
      value: { default_model: legacySelection, fallback_model: legacySelection },
    }], CATALOG.persistent_defaults.fallback_models);
    const legacyNull = readStoredPersistentSettings([{
      type: "persistent_settings",
      value: { default_model: legacySelection, fallback_model: null },
    }], CATALOG.persistent_defaults.fallback_models);

    expect(legacy?.fallback_models).toEqual([legacySelection]);
    expect(legacyNull?.fallback_models).toEqual([]);
  });

  it("uses the PUT service update path, verifies caller access, and returns the stored settings", async () => {
    const h = setup();
    const putRow = h.makeRow("put-session");
    const mcpRow = h.makeRow("mcp-session");
    h.rows.set("put-session", putRow);
    h.rows.set("mcp-session", mcpRow);
    const patch = { default_model: { model_preset: "codex-6.1-quebec", reasoning_effort: "high" } };

    const putResult = await h.service.update({} as never, "put-session", { settings: patch });
    const mcpResult = await h.call({ session_id: "mcp-session", ...patch });

    expect(mcpResult.isError).not.toBe(true);
    expect(mcpResult.structuredContent).toEqual({
      session_id: "mcp-session",
      settings: putResult.session.settings,
    });
    expect(putResult.model_change).toBe("next_execution_start");
    expect(h.modelChanges).toEqual(["next_execution_start", "next_execution_start"]);
    expect(h.commandPayloads).toHaveLength(2);
    expect(h.commandPayloads[1]).toMatchObject({
      type: "set_persistent_session_settings",
      agentSessionId: "mcp-session",
      settings: patch,
    });
    expect(h.accessCalls.at(-1)).toMatchObject({
      request: SERVICE_CALLER,
      sessionId: "mcp-session",
      action: "edit",
      verifiedAccess: { restricted: true, allowedFolderIds: ["folder-1"] },
    });
    expect(h.resolveSessionOwner).toHaveBeenCalledWith("caller-session");
  });

  it("does not request a generation rollover for a display-only patch", async () => {
    const h = setup();
    h.rows.set("mcp-session", h.makeRow("mcp-session"));

    const result = await h.call({ session_id: "mcp-session", show_turn_usage: false });

    expect(result.isError).not.toBe(true);
    expect(h.commandPayloads).toHaveLength(1);
    expect(h.commandPayloads[0]).toMatchObject({ settings: { show_turn_usage: false } });
    expect(h.commandPayloads[0]!.settings).not.toHaveProperty("default_model");
    expect(h.modelChanges).toEqual(["none"]);
    expect(result.structuredContent).toMatchObject({
      settings: { turn_usage_mode: "hidden", show_turn_usage: false },
    });
  });

  it("saves show_work_details through the MCP contract and keeps it on a partial save", async () => {
    const h = setup();
    h.rows.set("mcp-session", h.makeRow("mcp-session"));

    const off = await h.call({ session_id: "mcp-session", show_work_details: false });
    expect(off.isError).not.toBe(true);
    expect(h.commandPayloads[0]).toMatchObject({ settings: { show_work_details: false } });
    expect(h.commandPayloads[0]!.settings).not.toHaveProperty("default_model");
    expect(off.structuredContent).toMatchObject({ settings: { show_work_details: false } });

    const partial = await h.call({ session_id: "mcp-session", show_character: false });
    expect(partial.structuredContent).toMatchObject({
      settings: { show_work_details: false, show_character: false },
    });
  });

  it("reads an unset notify_node_connected as off for a non-default PAS and on for the default PAS", async () => {
    const h = setup();
    h.rows.set("mcp-session", h.makeRow("mcp-session"));
    const { notify_node_connected: _unset, ...beforeTheKey } = currentSettings;
    const unsetMetadata = [
      { type: "persistent_session", value: { enabled: true } },
      { type: "persistent_settings", value: beforeTheKey },
    ];
    h.rows.set("untouched-session", { ...h.makeRow("untouched-session"), metadata: unsetMetadata });
    h.rows.set("default-pas-session", {
      ...h.makeRow("default-pas-session"),
      agent_id: CATALOG.persistent_defaults.agent_id,
      metadata: unsetMetadata,
    });

    const off = await h.call({ session_id: "mcp-session", notify_node_connected: false });
    expect(off.isError).not.toBe(true);
    expect(h.commandPayloads[0]).toMatchObject({ settings: { notify_node_connected: false } });
    expect(off.structuredContent).toMatchObject({ settings: { notify_node_connected: false } });

    const untouched = await h.service.get({} as never, "untouched-session");
    expect(untouched.session.settings).toMatchObject({ notify_node_connected: false });
    const defaultPas = await h.service.get({} as never, "default-pas-session");
    expect(defaultPas.session.settings).toMatchObject({ notify_node_connected: true });

    const on = await h.call({ session_id: "untouched-session", notify_node_connected: true });
    expect(on.structuredContent).toMatchObject({ settings: { notify_node_connected: true } });
    const saved = await h.service.get({} as never, "untouched-session");
    expect(saved.session.settings).toMatchObject({ notify_node_connected: true });
  });

  it("accepts the canonical usage mode through the MCP settings contract", async () => {
    const h = setup();
    h.rows.set("mcp-session", h.makeRow("mcp-session"));

    const result = await h.call({ session_id: "mcp-session", turn_usage_mode: "expanded" });

    expect(result.isError).not.toBe(true);
    expect(h.commandPayloads[0]).toMatchObject({ settings: { turn_usage_mode: "expanded" } });
    expect(h.commandPayloads[0]!.settings).not.toHaveProperty("show_turn_usage");
    expect(result.structuredContent).toMatchObject({
      settings: { turn_usage_mode: "expanded", show_turn_usage: true },
    });
  });

  it("rejects unknown fields, invalid settings, missing/nonpersistent sessions, and unauthorized callers", async () => {
    const h = setup();
    h.rows.set("mcp-session", h.makeRow("mcp-session"));
    h.rows.set("ordinary", h.makeRow("ordinary", false));

    expect(await h.call({ session_id: "mcp-session", future_setting: true })).toMatchObject({ isError: true });
    expect(await h.call({ session_id: "mcp-session", show_character: "yes" })).toMatchObject({ isError: true });
    expect(await h.call({ session_id: "mcp-session", default_model: { model_preset: "claude-sigma", reasoning_effort: "ultra" } })).toMatchObject({ isError: true });
    expect(await h.call({ session_id: "missing", show_character: false })).toMatchObject({ isError: true });
    expect(await h.call({ session_id: "ordinary", show_character: false })).toMatchObject({ isError: true });
    h.setCallerEmail("other@example.com");
    expect(await h.call({ session_id: "mcp-session", show_character: false })).toMatchObject({ isError: true });
    expect(h.commandPayloads).toHaveLength(0);
  });
});
