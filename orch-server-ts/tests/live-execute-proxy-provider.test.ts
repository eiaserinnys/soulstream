import { describe, expect, it, vi } from "vitest";

import {
  ExecuteProxyRouteError,
  InMemoryNodeRegistry,
  NodeCommandTransportHub,
  RuntimeSessionEventHub,
  SessionCommandRouter,
  SessionCommandTransportBridge,
  createLiveExecuteProxyRouteProvider,
  type ExecuteAttachmentAdmission,
  type ExecuteProxyResult,
} from "../src/index.js";
import {
  ModelPresetAvailabilityError,
  type ModelPresetAvailabilityService,
} from "../src/model/model_preset_availability.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalogStore();

describe("live execute proxy provider", () => {
  it("creates new execute sessions over the websocket command bridge and streams raw events", async () => {
    const harness = createHarness();
    const connectionId = harness.registerNode({
      nodeId: "node-codex",
      agents: [{ id: "codex-agent", backend: "codex" }],
      supportedBackends: ["codex"],
    });
    const sent = harness.attachTransport("node-codex", connectionId, (message) => {
      harness.receive("node-codex", connectionId, {
        type: "session_created",
        requestId: message.requestId,
        agentSessionId: message.agentSessionId,
      });
      harness.receive("node-codex", connectionId, {
        type: "event",
        agentSessionId: message.agentSessionId,
        event: { type: "complete", result: "done", _event_id: 7 },
      });
      harness.receive("node-codex", connectionId, {
        type: "event",
        agentSessionId: message.agentSessionId,
        event: { type: "thinking", content: "after", _event_id: 8 },
      });
    });

    const result = await harness.provider.executeNew({
      prompt: "hello",
      profile: "codex-agent",
      folderId: "folder-a",
      system_prompt: "system",
      model: "gpt-5",
      reasoningEffort: "high",
      allowed_tools: ["Read"],
      disallowed_tools: ["Write"],
      claude_permission_mode: "acceptEdits",
      use_mcp: true,
      caller_info: { source: "execute-proxy" },
      extra_context_items: [{ key: "k", content: "v" }],
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "create_session",
      requestId: "cmd-create_session-1-1700000000000",
      agentSessionId: "generated-session",
      prompt: "hello",
      profile: "codex-agent",
      folderId: "folder-a",
      systemPrompt: "system",
      model: "gpt-5",
      reasoningEffort: "high",
      allowed_tools: ["Read"],
      disallowed_tools: ["Write"],
      claude_permission_mode: "acceptEdits",
      use_mcp: true,
      caller_info: { source: "execute-proxy" },
      extra_context_items: [{ key: "k", content: "v" }],
    });
    expect(sent[0]).not.toHaveProperty("url");
    await expect(resultBody(result)).resolves.toBe(
      'event: init\n' +
        'data: {"type":"init","agent_session_id":"generated-session","node_id":"node-codex"}\n\n' +
        'event: complete\n' +
        'id: 7\n' +
        'data: {"type":"complete","result":"done","_event_id":7}\n\n',
    );
  });

  it("resumes existing execute sessions through intervene and preserves attachment/context payloads", async () => {
    const harness = createHarness();
    const connectionId = harness.registerNode({
      nodeId: "node-a",
      agents: [{ id: "claude-agent", backend: "claude" }],
      supportedBackends: ["claude"],
    });
    harness.registry.sessionCache.upsertFromSessionCreated({
      nodeId: "node-a",
      connectionId,
      message: {
        type: "session_created",
        session: { agent_session_id: "sess-existing", status: "running" },
      },
      nowMs: 1_700_000_000_000,
    });
    const sent = harness.attachTransport("node-a", connectionId, (message) => {
      harness.receive("node-a", connectionId, {
        type: "intervene_ack",
        requestId: message.requestId,
        status: "ok",
        outcome: "queued",
      });
      harness.receive("node-a", connectionId, {
        type: "event",
        agentSessionId: "sess-existing",
        payload: { type: "complete", result: "resumed" },
        eventId: 11,
      });
    });

    const result = await harness.provider.executeResume({
      agent_session_id: "sess-existing",
      prompt: "continue",
      attachment_paths: ["uploads/a.png"],
      caller_info: { source: "slack" },
      extra_context_items: [{ key: "ctx" }],
      delivery_id: "delivery-1",
      delivery_intent: "runtime_followup",
      source: "execute-proxy",
      relation_key: "runtime_task:task-1:done",
      delivery_attempt_token: "runtime:node-a",
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "intervene",
      requestId: "cmd-intervene-1-1700000000000",
      agentSessionId: "sess-existing",
      text: "continue",
      user: "",
      attachment_paths: ["uploads/a.png"],
      caller_info: { source: "slack" },
      extra_context_items: [{ key: "ctx" }],
      delivery_id: "delivery-1",
      delivery_intent: "runtime_followup",
      source: "execute-proxy",
      relation_key: "runtime_task:task-1:done",
      delivery_attempt_token: "runtime:node-a",
    });
    await expect(resultBody(result)).resolves.toBe(
      'event: init\n' +
        'data: {"type":"init","agent_session_id":"sess-existing","node_id":"node-a"}\n\n' +
        'event: complete\n' +
        'id: 11\n' +
        'data: {"type":"complete","result":"resumed"}\n\n',
    );
  });

  it("hands an idle limit-hit PAS resume to the first available cross-node fallback", async () => {
    const updated: unknown[] = [];
    const staticPreset = {
      id: "codex-next", label: "Codex Next", backend: "codex" as const,
      available: true, usage_provider: "codex" as const, model: "gpt-codex-next",
    };
    const harness = createHarness({
      modelPresetAvailability: {
        requireAvailable: vi.fn(),
        resolveStaticForNode: vi.fn(() => staticPreset),
      },
      persistentResume: {
        getSession: async () => ({
          session_id: "sess-handoff", agent_id: "agent", node_id: "node-a",
          status: "error", termination_reason: "limit_hit", model_preset: "claude-old",
          model: "claude-model", reasoning_effort: "high", claude_session_id: "native-old",
          metadata: [
            { type: "persistent_session", value: { enabled: true } },
            { type: "persistent_settings", value: {
              default_model: { model_preset: "claude-old", reasoning_effort: "high" },
              fallback_models: [{ model_preset: "codex-next", reasoning_effort: "high", node_id: "node-b" }],
            } },
            { type: "persistent_generation", value: { number: 4 } },
          ],
        }),
        updateSession: async (input) => { updated.push(input); },
        listAgentProfiles: async () => ({ agent: {} }),
      },
    });
    const nodeA = harness.registerNode({
      nodeId: "node-a", agents: [{ id: "agent", backend: "claude" }], supportedBackends: ["claude"],
    });
    const nodeB = harness.registerNode({
      nodeId: "node-b", agents: [{ id: "agent", backend: "codex" }], supportedBackends: ["codex"],
      modelPresets: [{ ...staticPreset, usage_provider: "codex" }],
    });
    harness.registry.sessionCache.upsertFromSessionCreated({
      nodeId: "node-a", connectionId: nodeA,
      message: { type: "session_created", session: { agent_session_id: "sess-handoff", status: "error" } },
      nowMs: 1_700_000_000_000,
    });
    harness.attachTransport("node-a", nodeA);
    const sent = harness.attachTransport("node-b", nodeB, (message) => {
      harness.receive("node-b", nodeB, {
        type: "intervene_ack", requestId: message.requestId, status: "ok", outcome: "queued",
      });
      harness.receive("node-b", nodeB, {
        type: "event", agentSessionId: "sess-handoff", payload: { type: "complete", result: "retried" }, eventId: 1,
      });
    });

    const result = await harness.provider.executeResume({
      agent_session_id: "sess-handoff", prompt: "continue", source: "execute-proxy",
    });

    expect(sent[0]).toMatchObject({ type: "intervene", agentSessionId: "sess-handoff" });
    expect(updated[0]).toMatchObject({
      nodeId: "node-b", modelPreset: "codex-next", model: "gpt-codex-next", reasoningEffort: "high",
      claudeSessionId: null,
      metadata: expect.arrayContaining([expect.objectContaining({
        type: "persistent_generation",
        value: expect.objectContaining({ number: 4, pending: expect.objectContaining({
          number: 5, reason: "auto:fallback", target_node_id: "node-b", applying_from: "native-old",
        }) }),
      })]),
    });
    expect(await resultBody(result)).toContain('"node_id":"node-b"');
  });

  it("keeps a PAS on its numbered preset when the saved default names the family of that preset", async () => {
    const { updated, sent, harness } = familyResumeHarness({
      row: { status: "completed", termination_reason: null },
      defaultModel: "family-next",
      fallbackModels: [],
    });

    await resultBody(await harness.provider.executeResume({
      agent_session_id: "sess-family", prompt: "continue", source: "execute-proxy",
    }));

    expect(sent[0]).toMatchObject({ type: "intervene", agentSessionId: "sess-family" });
    expect(updated).toEqual([]);
  });

  it("does not reselect a limit-hit preset through its family name and stores the next numbered id", async () => {
    const { updated, harness } = familyResumeHarness({
      row: { status: "error", termination_reason: "limit_hit" },
      defaultModel: "codex-next",
      fallbackModels: ["family-next", "family-third"],
    });

    await resultBody(await harness.provider.executeResume({
      agent_session_id: "sess-family", prompt: "continue", source: "execute-proxy",
    }));

    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      modelPreset: "codex-third",
      metadata: expect.arrayContaining([expect.objectContaining({
        type: "persistent_generation",
        value: expect.objectContaining({ pending: expect.objectContaining({ target_model_preset: "codex-third" }) }),
      })]),
    });
  });

  it("auto-retries a limit_hit when resume starts on the already-selected first candidate", async () => {
    const row: Record<string, unknown> = {
      session_id: "sess-same-candidate", agent_id: "agent", node_id: "node-b",
      status: "completed", termination_reason: null, model_preset: "codex-current",
      model: "gpt-current", reasoning_effort: "high", claude_session_id: "native-current",
      metadata: [
        { type: "persistent_session", value: { enabled: true } },
        { type: "persistent_settings", value: {
          default_model: { model_preset: "codex-current", reasoning_effort: "high", node_id: "node-b" },
          fallback_models: [
            { model_preset: "codex-second", reasoning_effort: "high", node_id: "node-c" },
            { model_preset: "codex-third", reasoning_effort: "high", node_id: "node-d" },
          ],
        } },
        { type: "persistent_generation", value: { number: 7 } },
      ],
    };
    const updated: Array<Record<string, unknown>> = [];
    const presets = new Map([
      ["codex-current", { id: "codex-current", label: "Current", backend: "codex" as const, model: "gpt-current", available: true, usage_provider: "codex" as const }],
      ["codex-third", { id: "codex-third", label: "Third", backend: "codex" as const, model: "gpt-third", available: true, usage_provider: "codex" as const }],
    ]);
    const harness = createHarness({
      modelPresetAvailability: {
        requireAvailable: vi.fn(),
        resolveStaticForNode: vi.fn((_nodeId, presetId) => presets.get(presetId)!),
      },
      persistentResume: {
        getSession: async () => row,
        updateSession: async (input) => {
          updated.push(input);
          Object.assign(row, {
            node_id: input.nodeId,
            model_preset: input.modelPreset,
            model: input.model,
            reasoning_effort: input.reasoningEffort,
            claude_session_id: input.claudeSessionId,
            metadata: input.metadata,
          });
        },
        listAgentProfiles: async (nodeId) => nodeId === "node-c" ? undefined : ({ agent: {} }),
      },
    });
    const nodeB = harness.registerNode({
      nodeId: "node-b", agents: [{ id: "agent", backend: "codex" }], supportedBackends: ["codex"],
      modelPresets: [{ ...presets.get("codex-current")!, usage_provider: "codex" }],
    });
    const nodeD = harness.registerNode({
      nodeId: "node-d", agents: [{ id: "agent", backend: "codex" }], supportedBackends: ["codex"],
      modelPresets: [{ ...presets.get("codex-third")!, usage_provider: "codex" }],
    });
    harness.registry.sessionCache.upsertFromSessionCreated({
      nodeId: "node-b", connectionId: nodeB,
      message: { type: "session_created", session: { agent_session_id: "sess-same-candidate", status: "completed" } },
      nowMs: 1_700_000_000_000,
    });
    const firstAttempt = harness.attachTransport("node-b", nodeB, (message) => {
      harness.receive("node-b", nodeB, { type: "intervene_ack", requestId: message.requestId, status: "ok", outcome: "queued" });
      row.status = "error";
      row.termination_reason = "limit_hit";
      harness.receive("node-b", nodeB, {
        type: "event", agentSessionId: "sess-same-candidate",
        payload: { type: "complete", termination_reason: "limit_hit" }, eventId: 1,
      });
    });
    const retry = harness.attachTransport("node-d", nodeD, (message) => {
      harness.receive("node-d", nodeD, { type: "intervene_ack", requestId: message.requestId, status: "ok", outcome: "queued" });
      harness.receive("node-d", nodeD, {
        type: "event", agentSessionId: "sess-same-candidate",
        payload: { type: "complete", result: "fallback-complete" }, eventId: 2,
      });
    });

    const result = await harness.provider.executeResume({
      agent_session_id: "sess-same-candidate", prompt: "continue", source: "execute-proxy", delivery_id: "delivery-first",
    });

    const body = await resultBody(result);
    expect(firstAttempt[0]).toMatchObject({ type: "intervene", delivery_id: "delivery-first" });
    expect(retry[0]).toMatchObject({ type: "intervene", delivery_id: expect.any(String) });
    expect(retry[0]?.delivery_id).not.toBe("delivery-first");
    expect(updated[0]).toMatchObject({ nodeId: "node-d", modelPreset: "codex-third", model: "gpt-third" });
    expect(body).toContain('"result":"fallback-complete"');
    expect(body).not.toContain('"termination_reason":"limit_hit"');
  });

  it("selects a Codex preset for a base Claude profile and forwards both explicit fields", async () => {
    const requireAvailable = vi.fn(() => ({
      id: "codex-5.6-quebec",
      label: "Codex - 5.6 Quebec",
      backend: "codex" as const,
      available: true,
      reason: null,
      reason_label: null,
      resets_at: null,
      usage_warning: false,
      weekly_headroom: {
        status: "unavailable" as const,
        headroom: null,
        remaining_percent: null,
        window_remaining_percent: null,
        resets_at: null,
        observed_at: null,
        quota_label: null,
        blocking_quota: null,
      },
    }));
    const harness = createHarness({
      modelPresetAvailability: { requireAvailable },
    });
    const connectionId = harness.registerNode({
      nodeId: "node-hybrid",
      agents: [{ id: "base-agent", backend: "claude" }],
      supportedBackends: ["claude", "codex"],
      modelPresets: [{
        id: "codex-5.6-quebec",
        label: "Codex - 5.6 Quebec",
        backend: "codex",
        available: true,
        usage_provider: "codex",
      }],
    });
    const sent = harness.attachTransport("node-hybrid", connectionId, (message) => {
      harness.receive("node-hybrid", connectionId, {
        type: "session_created",
        requestId: message.requestId,
        agentSessionId: message.agentSessionId,
      });
      harness.receive("node-hybrid", connectionId, {
        type: "event",
        agentSessionId: message.agentSessionId,
        event: { type: "complete", result: "done", _event_id: 12 },
      });
    });

    const result = await harness.provider.executeNew({
      prompt: "hello",
      profile: "base-agent",
      model: "literal-model-is-worker-fallback-only",
      model_preset: "codex-5.6-quebec",
      caller_info: { source: "execute-proxy" },
    });

    expect(requireAvailable).toHaveBeenCalledWith("node-hybrid", "codex-5.6-quebec");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "create_session",
      profile: "base-agent",
      model: "literal-model-is-worker-fallback-only",
      model_preset: "codex-5.6-quebec",
    });
    await expect(resultBody(result)).resolves.toContain('"node_id":"node-hybrid"');
  });

  it("reselects the chosen fallback preset and sends its backend preset", async () => {
    const chooseUsablePreset = vi.fn(() => "codex-6.1-quebec");
    const requireAvailable = vi.fn();
    const harness = createHarness({
      modelPresetAvailability: { chooseUsablePreset, requireAvailable },
    });
    const connectionId = harness.registerNode({
      nodeId: "node-mixed",
      agents: [{
        id: "defaulted-agent",
        backend: "claude",
        default_preset: "gemini-4-argon",
      }],
      supportedBackends: ["antigravity", "claude", "codex"],
      modelPresets: [
        { id: "gemini-4-argon", label: "Argon", backend: "antigravity", available: true, usage_provider: "antigravity" },
        { id: "claude-sigma", label: "Opus", backend: "claude", available: true, usage_provider: "claude" },
        { id: "codex-6.1-quebec", label: "Quebec", backend: "codex", available: true, usage_provider: "codex" },
      ],
    });
    const selectNodeForCreate = vi.spyOn(harness.router, "selectNodeForCreate");
    const logInfo = vi.fn();
    const sent = harness.attachTransport("node-mixed", connectionId, (message) => {
      harness.receive("node-mixed", connectionId, {
        type: "session_created",
        requestId: message.requestId,
        agentSessionId: message.agentSessionId,
      });
      harness.receive("node-mixed", connectionId, {
        type: "event",
        agentSessionId: message.agentSessionId,
        event: { type: "complete", result: "done", _event_id: 14 },
      });
    });

    await harness.provider.executeNew({
      prompt: "hello",
      profile: "defaulted-agent",
      model_preset_fallbacks: ["claude-sigma", "codex-6.1-quebec"],
      reasoningEffort: "high",
      caller_info: { source: "execute-proxy" },
    }, { log: { info: logInfo } } as never);

    expect(chooseUsablePreset).toHaveBeenCalledWith(
      "node-mixed",
      ["gemini-4-argon", "claude-sigma", "codex-6.1-quebec"],
    );
    expect(selectNodeForCreate).toHaveBeenCalledTimes(2);
    expect(selectNodeForCreate).toHaveBeenNthCalledWith(2, expect.objectContaining({
      nodeId: "node-mixed",
      profileId: "defaulted-agent",
      modelPresetId: "codex-6.1-quebec",
    }));
    expect(selectNodeForCreate.mock.results[1]?.value.backend).toBe("codex");
    expect(requireAvailable).toHaveBeenCalledWith("node-mixed", "codex-6.1-quebec");
    expect(sent[0]).toMatchObject({
      type: "create_session",
      profile: "defaulted-agent",
      model_preset: "codex-6.1-quebec",
      initial_model_preset: "gemini-4-argon",
      model_preset_fallbacks: ["claude-sigma", "codex-6.1-quebec"],
    });
    expect(sent[0]).not.toHaveProperty("reasoningEffort");
    expect(logInfo).toHaveBeenCalledWith(expect.objectContaining({
      nodeId: "node-mixed",
      firstPresetId: "gemini-4-argon",
      chosenPresetId: "codex-6.1-quebec",
      skippedReason: expect.any(String),
    }), "Execute model preset fallback selected");
  });

  it("keeps the requested preset and reasoning effort when the primary preset is usable", async () => {
    const chooseUsablePreset = vi.fn(() => "gemini-4-argon");
    const requireAvailable = vi.fn();
    const harness = createHarness({
      modelPresetAvailability: { chooseUsablePreset, requireAvailable },
    });
    const connectionId = harness.registerNode({
      nodeId: "node-mixed",
      agents: [{
        id: "defaulted-agent",
        backend: "claude",
        default_preset: "gemini-4-argon",
      }],
      supportedBackends: ["antigravity", "claude"],
      modelPresets: [
        { id: "gemini-4-argon", label: "Argon", backend: "antigravity", available: true, usage_provider: "antigravity" },
        { id: "claude-sigma", label: "Opus", backend: "claude", available: true, usage_provider: "claude" },
      ],
    });
    const sent = harness.attachTransport("node-mixed", connectionId, (message) => {
      harness.receive("node-mixed", connectionId, {
        type: "session_created",
        requestId: message.requestId,
        agentSessionId: message.agentSessionId,
      });
      harness.receive("node-mixed", connectionId, {
        type: "event",
        agentSessionId: message.agentSessionId,
        event: { type: "complete", result: "done", _event_id: 15 },
      });
    });

    await harness.provider.executeNew({
      prompt: "hello",
      profile: "defaulted-agent",
      model_preset_fallbacks: ["claude-sigma"],
      reasoningEffort: "high",
      caller_info: { source: "execute-proxy" },
    });

    expect(requireAvailable).toHaveBeenCalledWith("node-mixed", "gemini-4-argon");
    expect(sent[0]).toMatchObject({
      type: "create_session",
      model_preset: "gemini-4-argon",
      initial_model_preset: "gemini-4-argon",
      model_preset_fallbacks: ["claude-sigma"],
      reasoningEffort: "high",
    });
  });

  it("closes a new execute stream when a session error update arrives", async () => {
    const harness = createHarness();
    const connectionId = harness.registerNode({
      nodeId: "node-codex",
      agents: [{ id: "codex-agent", backend: "codex" }],
      supportedBackends: ["codex"],
    });
    harness.attachTransport("node-codex", connectionId, (message) => {
      harness.receive("node-codex", connectionId, {
        type: "session_created",
        requestId: message.requestId,
        agentSessionId: message.agentSessionId,
      });
      harness.receive("node-codex", connectionId, {
        type: "session_updated",
        session: {
          agent_session_id: "generated-session",
          status: "error",
          terminationReason: "error_aborted",
          terminationDetail: "Codex app-server request timed out after 30000ms: initialize",
        },
      });
    });

    const result = await harness.provider.executeNew({
      prompt: "hello",
      profile: "codex-agent",
      caller_info: { source: "execute-proxy" },
    });

    await expect(resultBody(result)).resolves.toBe(
      'event: init\n' +
        'data: {"type":"init","agent_session_id":"generated-session","node_id":"node-codex"}\n\n' +
        'event: error\n' +
        'data: {"type":"error","code":"error_aborted","message":"Codex app-server request timed out after 30000ms: initialize"}\n\n',
    );
  });

  it("keeps a legacy model override from selecting the profile default preset", async () => {
    const requireAvailable = vi.fn();
    const harness = createHarness({
      modelPresetAvailability: { requireAvailable },
    });
    const connectionId = harness.registerNode({
      nodeId: "node-hybrid",
      agents: [{
        id: "defaulted-agent",
        backend: "claude",
        default_preset: "codex-5.6-quebec",
      }],
      supportedBackends: ["claude", "codex"],
      modelPresets: [{
        id: "codex-5.6-quebec",
        label: "Codex - 5.6 Quebec",
        backend: "codex",
        available: true,
        usage_provider: "codex",
      }],
    });
    const sent = harness.attachTransport("node-hybrid", connectionId, (message) => {
      harness.receive("node-hybrid", connectionId, {
        type: "session_created",
        requestId: message.requestId,
        agentSessionId: message.agentSessionId,
      });
      harness.receive("node-hybrid", connectionId, {
        type: "event",
        agentSessionId: message.agentSessionId,
        event: { type: "complete", result: "done", _event_id: 13 },
      });
    });

    const result = await harness.provider.executeNew({
      prompt: "hello",
      profile: "defaulted-agent",
      model: "legacy-model",
      caller_info: { source: "execute-proxy" },
    });

    expect(requireAvailable).not.toHaveBeenCalled();
    expect(sent[0]).toMatchObject({ model: "legacy-model" });
    expect(sent[0]).not.toHaveProperty("model_preset");
    await expect(resultBody(result)).resolves.toContain('"node_id":"node-hybrid"');
  });

  it.each(["", "   "])(
    "treats blank model %j as unset before checking the profile default preset",
    async (model) => {
      const requireAvailable = vi.fn(() => {
        throw new ModelPresetAvailabilityError(
          "MODEL_PRESET_UNAVAILABLE",
          "Model preset 'codex-5.6-quebec' is unavailable on node node-hybrid: 미인증",
        );
      });
      const harness = createHarness({
        modelPresetAvailability: { requireAvailable },
      });
      const connectionId = harness.registerNode({
        nodeId: "node-hybrid",
        agents: [{
          id: "defaulted-agent",
          backend: "claude",
          default_preset: "codex-5.6-quebec",
        }],
        supportedBackends: ["claude", "codex"],
        modelPresets: [{
          id: "codex-5.6-quebec",
          label: "Codex - 5.6 Quebec",
          backend: "codex",
          available: true,
          usage_provider: "codex",
        }],
      });
      const sent = harness.attachTransport("node-hybrid", connectionId);

      await expect(harness.provider.executeNew({
        prompt: "hello",
        profile: "defaulted-agent",
        model,
        caller_info: { source: "execute-proxy" },
      })).rejects.toMatchObject({
        statusCode: 400,
        detail: {
          error: {
            code: "MODEL_PRESET_UNAVAILABLE",
            message: expect.stringContaining("미인증"),
          },
        },
      });
      expect(requireAvailable).toHaveBeenCalledWith("node-hybrid", "codex-5.6-quebec");
      expect(sent).toEqual([]);
    },
  );

  it.each([
    ["unavailable", "키 미설정"],
    ["not authenticated", "미인증"],
    ["quota exhausted", "7일 사용량 제한"],
  ])("blocks %s presets before sending a command", async (_case, reason) => {
    const requireAvailable = vi.fn(() => {
      throw new ModelPresetAvailabilityError(
        "MODEL_PRESET_UNAVAILABLE",
        `Model preset 'codex-5.6-quebec' is unavailable on node node-hybrid: ${reason}`,
      );
    });
    const harness = createHarness({
      modelPresetAvailability: { requireAvailable },
    });
    const connectionId = harness.registerNode({
      nodeId: "node-hybrid",
      agents: [{ id: "base-agent", backend: "claude" }],
      supportedBackends: ["claude", "codex"],
      modelPresets: [{
        id: "codex-5.6-quebec",
        label: "Codex - 5.6 Quebec",
        backend: "codex",
        available: true,
        usage_provider: "codex",
      }],
    });
    const sent = harness.attachTransport("node-hybrid", connectionId);

    await expect(harness.provider.executeNew({
      prompt: "hello",
      profile: "base-agent",
      model_preset: "codex-5.6-quebec",
      caller_info: { source: "execute-proxy" },
    })).rejects.toMatchObject({
      statusCode: 400,
      detail: {
        error: {
          code: "MODEL_PRESET_UNAVAILABLE",
          message: expect.stringContaining(reason),
        },
      },
    });
    expect(sent).toEqual([]);
  });

  it("maps unavailable execute targets to route errors before sending commands", async () => {
    const harness = createHarness();

    await expect(
      harness.provider.executeNew({
        prompt: "hello",
        profile: "missing-agent",
        caller_info: { source: "execute-proxy" },
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      detail: "No nodes available",
    });

    const connectionId = harness.registerNode({
      nodeId: "node-claude",
      agents: [{ id: "claude-agent", backend: "claude" }],
      supportedBackends: ["claude"],
    });
    const sent = harness.attachTransport("node-claude", connectionId);

    await expect(
      harness.provider.executeNew({
        prompt: "hello",
        nodeId: "node-claude",
        profile: "missing-agent",
        caller_info: { source: "execute-proxy" },
      }),
    ).rejects.toBeInstanceOf(ExecuteProxyRouteError);
    expect(sent).toEqual([]);
  });

  it("returns the already-subscribed stream when a timed-out create is durably registered", async () => {
    const findRescuableSessionOwnerNodeId = vi.fn(async () => "node-codex");
    const harness = createHarness({
      timeoutMs: 1,
      createSessionReconcileTimeoutMs: 50,
      findRescuableSessionOwnerNodeId,
    });
    const connectionId = harness.registerNode({
      nodeId: "node-codex",
      agents: [{ id: "codex-agent", backend: "codex" }],
      supportedBackends: ["codex"],
    });
    const sent = harness.attachTransport("node-codex", connectionId);

    const result = await harness.provider.executeNew({
      prompt: "hello",
      profile: "codex-agent",
      caller_info: { source: "execute-proxy" },
    });
    expect(sent).toHaveLength(1);
    expect(findRescuableSessionOwnerNodeId).toHaveBeenCalledWith("generated-session");

    harness.receive("node-codex", connectionId, {
      type: "event",
      agentSessionId: "generated-session",
      event: { type: "complete", result: "rescued", _event_id: 17 },
    });
    await expect(resultBody(result)).resolves.toBe(
      'event: init\n' +
        'data: {"type":"init","agent_session_id":"generated-session","node_id":"node-codex"}\n\n' +
        'event: complete\n' +
        'id: 17\n' +
        'data: {"type":"complete","result":"rescued","_event_id":17}\n\n',
    );
  });

  it("keeps NODE_COMMAND_TIMEOUT when durable registration is absent or on another node", async () => {
    for (const durableOwner of [null, "other-node"] as const) {
      const harness = createHarness({
        timeoutMs: 1,
        createSessionReconcileTimeoutMs: 1,
        findRescuableSessionOwnerNodeId: async () => durableOwner,
      });
      const connectionId = harness.registerNode({
        nodeId: "node-codex",
        agents: [{ id: "codex-agent", backend: "codex" }],
        supportedBackends: ["codex"],
      });
      harness.attachTransport("node-codex", connectionId);

      await expect(harness.provider.executeNew({
        prompt: "hello",
        profile: "codex-agent",
        caller_info: { source: "execute-proxy" },
      })).rejects.toMatchObject({
        statusCode: 503,
        detail: {
          error: { code: "NODE_COMMAND_TIMEOUT" },
        },
      });
    }
  });

  it("bounds a stalled DB rescue and unsubscribes the abandoned stream", async () => {
    vi.useFakeTimers();
    try {
      const harness = createHarness({
        timeoutMs: 30_000,
        createSessionReconcileTimeoutMs: 5_000,
        findRescuableSessionOwnerNodeId: async () =>
          await new Promise<string | null>(() => undefined),
      });
      const unsubscribe = observeUnsubscribe(harness.sessionEventHub);
      const connectionId = harness.registerNode({
        nodeId: "node-codex",
        agents: [{ id: "codex-agent", backend: "codex" }],
        supportedBackends: ["codex"],
      });
      harness.attachTransport("node-codex", connectionId);

      const outcome = Promise.resolve(
        harness.provider.executeNew({
          prompt: "hello",
          profile: "codex-agent",
          caller_info: { source: "execute-proxy" },
        }),
      ).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(34_999);
      expect(unsubscribe).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      await expect(outcome).resolves.toMatchObject({
        statusCode: 503,
        detail: { error: { code: "NODE_COMMAND_TIMEOUT" } },
      });
      expect(unsubscribe).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not rescue an owner-only initializing row when metadata failure ACK is late", async () => {
    vi.useFakeTimers();
    try {
      const findSessionOwnerNodeId = vi.fn(async () => "node-codex");
      const findRescuableSessionOwnerNodeId = vi.fn(async () => null);
      const harness = createHarness({
        timeoutMs: 30_000,
        createSessionReconcileTimeoutMs: 5_000,
        findSessionOwnerNodeId,
        findRescuableSessionOwnerNodeId,
      });
      const unsubscribe = observeUnsubscribe(harness.sessionEventHub);
      const connectionId = harness.registerNode({
        nodeId: "node-codex",
        agents: [{ id: "codex-agent", backend: "codex" }],
        supportedBackends: ["codex"],
      });
      harness.attachTransport("node-codex", connectionId, (message) => {
        setTimeout(() => {
          harness.receive("node-codex", connectionId, {
            type: "error",
            requestId: message.requestId,
            command_type: "create_session",
            message: "Handler error: metadata durability failed",
          });
        }, 30_001);
      });

      const outcome = Promise.resolve(
        harness.provider.executeNew({
          prompt: "hello",
          profile: "codex-agent",
          caller_info: { source: "execute-proxy" },
        }),
      ).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(35_000);

      await expect(outcome).resolves.toMatchObject({
        statusCode: 503,
        detail: { error: { code: "NODE_COMMAND_TIMEOUT" } },
      });
      expect(findSessionOwnerNodeId).not.toHaveBeenCalled();
      expect(findRescuableSessionOwnerNodeId).toHaveBeenCalledWith("generated-session");
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(harness.registry.getConnectedNode("node-codex")).toMatchObject({
        pendingCommandCount: 0,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  describe("attachment input admission for new sessions", () => {
    type Admit = ExecuteAttachmentAdmission;
    const binding = { attachment_id: "att-9", node_id: "node-codex", path: "/incoming/pending/a.png" };

    function codexHarness(admit?: Admit) {
      const harness = createHarness({ admitAttachmentInput: admit });
      const connectionId = harness.registerNode({
        nodeId: "node-codex",
        agents: [{ id: "codex-agent", backend: "codex" }],
        supportedBackends: ["codex"],
      });
      const sent = harness.attachTransport("node-codex", connectionId, (message) => {
        harness.receive("node-codex", connectionId, {
          type: "session_created", requestId: message.requestId, agentSessionId: message.agentSessionId,
        });
        harness.receive("node-codex", connectionId, {
          type: "event", agentSessionId: message.agentSessionId, event: { type: "complete", result: "done" },
        });
      });
      return { ...harness, sent };
    }

    const base = { prompt: "", profile: "codex-agent", caller_info: { source: "execute-proxy", user_id: "owner" } };

    it("admits ids on the selected node before the command and sends ids without empty keys", async () => {
      const admit = vi.fn<Admit>(async () =>
        ({ attachment_ids: ["att-1"], attachment_paths: [], attachment_bindings: [] }));
      const { provider, sent } = codexHarness(admit);
      const request = { id: "request-1" } as never;

      const result = await provider.executeNew({ ...base, attachment_ids: ["att-1"] }, request);

      expect(admit).toHaveBeenCalledWith(request, { sessionId: "generated-session", nodeId: "node-codex", attachmentIds: ["att-1"] });
      expect(sent[0]).toMatchObject({ type: "create_session", prompt: "", attachment_ids: ["att-1"] });
      expect(sent[0]).not.toHaveProperty("attachment_bindings");
      expect(sent[0]).not.toHaveProperty("attachment_paths");
      await expect(resultBody(result)).resolves.toContain('"agent_session_id":"generated-session"');
    });

    it("keeps the original paths and carries the resolved id and binding", async () => {
      const admit: Admit = async () => ({
        attachment_ids: ["att-9"], attachment_paths: [binding.path], attachment_bindings: [binding],
      });
      const { provider, sent } = codexHarness(admit);

      await provider.executeNew({ ...base, attachment_paths: [binding.path] });

      expect(sent[0]).toMatchObject({
        attachment_paths: [binding.path], attachment_ids: ["att-9"], attachment_bindings: [binding],
      });
    });

    it("forwards unresolved legacy paths without ids when the callback finds no alias", async () => {
      const admit: Admit = async () => ({ attachment_ids: [], attachment_paths: [binding.path], attachment_bindings: [] });
      const { provider, sent } = codexHarness(admit);

      await provider.executeNew({ ...base, attachment_paths: [binding.path] });

      expect(sent[0]!.attachment_paths).toEqual([binding.path]);
      expect(sent[0]).not.toHaveProperty("attachment_ids");
      expect(sent[0]).not.toHaveProperty("attachment_bindings");
    });

    it("forwards paths for a legacy caller and omits the attachment keys without attachments", async () => {
      const { provider, sent } = codexHarness();

      await provider.executeNew({ ...base, attachment_paths: [binding.path] });
      await provider.executeNew({ ...base });

      expect(sent[0]!.attachment_paths).toEqual([binding.path]);
      expect(sent[1]).not.toHaveProperty("attachment_paths");
      expect(sent[1]).not.toHaveProperty("attachment_ids");
    });

    it("rejects with the admission status and code without creating a node command", async () => {
      const admit: Admit = async () => {
        throw Object.assign(new Error("Attachment not found"), { code: "ATTACHMENT_NOT_FOUND", statusCode: 404 });
      };
      const { provider, sent, registry, sessionEventHub } = codexHarness(admit);
      const createCommand = vi.spyOn(registry, "createCommand");
      const unsubscribe = observeUnsubscribe(sessionEventHub);

      await expect(provider.executeNew({ ...base, attachment_ids: ["missing"] })).rejects.toMatchObject({
        statusCode: 404,
        detail: { error: { code: "ATTACHMENT_NOT_FOUND", message: "Attachment not found" } },
      });
      expect(createCommand).not.toHaveBeenCalled();
      expect(sent).toHaveLength(0);
      expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it("passes an undefined request through so the callback can answer 401 for a direct call", async () => {
      const admit: Admit = async (request) => {
        if (request === undefined) {
          throw Object.assign(new Error("Attachment actor is required"), { code: "ATTACHMENT_UNAUTHENTICATED", statusCode: 401 });
        }
        return { attachment_ids: ["att-1"], attachment_paths: [], attachment_bindings: [] };
      };
      const { provider, sent } = codexHarness(admit);

      await expect(provider.executeNew({ ...base, attachment_ids: ["att-1"] })).rejects.toMatchObject({
        statusCode: 401,
        detail: { error: { code: "ATTACHMENT_UNAUTHENTICATED" } },
      });
      expect(sent).toHaveLength(0);
    });

    it("answers 503 for ids without a callback", async () => {
      const { provider, sent } = codexHarness();

      await expect(provider.executeNew({ ...base, attachment_ids: ["att-1"] })).rejects.toMatchObject({
        statusCode: 503,
        detail: { error: { code: "ATTACHMENT_INPUT_UNAVAILABLE" } },
      });
      expect(sent).toHaveLength(0);
    });
  });

  describe("attachment input admission for resumed sessions", () => {
    type Admit = ExecuteAttachmentAdmission;
    const binding = { attachment_id: "att-9", node_id: "node-a", path: "/incoming/pending/a.png" };

    function resumeHarness(
      admit?: Admit,
      extra: { findSessionOwnerNodeId?: (id: string) => Promise<string | null>; seedOwner?: boolean } = {},
    ) {
      const harness = createHarness({
        admitAttachmentInput: admit,
        findSessionOwnerNodeId: extra.findSessionOwnerNodeId,
      });
      const connectionId = harness.registerNode({
        nodeId: "node-a",
        agents: [{ id: "claude-agent", backend: "claude" }],
        supportedBackends: ["claude"],
      });
      if (extra.seedOwner !== false) {
        harness.registry.sessionCache.upsertFromSessionCreated({
          nodeId: "node-a",
          connectionId,
          message: { type: "session_created", session: { agent_session_id: "sess-existing", status: "running" } },
          nowMs: 1_700_000_000_000,
        });
      }
      const sent = harness.attachTransport("node-a", connectionId, (message) => {
        harness.receive("node-a", connectionId, {
          type: "intervene_ack", requestId: message.requestId, status: "ok", outcome: "queued",
        });
        harness.receive("node-a", connectionId, {
          type: "event", agentSessionId: "sess-existing", payload: { type: "complete", result: "resumed" }, eventId: 11,
        });
      });
      return { ...harness, sent };
    }

    const base = { agent_session_id: "sess-existing", prompt: "" };

    it("admits ids against the owner node and carries them in the intervene command", async () => {
      const admit = vi.fn<Admit>(async () =>
        ({ attachment_ids: ["att-1"], attachment_paths: [], attachment_bindings: [] }));
      const { provider, sent } = resumeHarness(admit);
      const request = { id: "request-1" } as never;

      const result = await provider.executeResume({ ...base, attachment_ids: ["att-1"] }, request);

      expect(admit).toHaveBeenCalledWith(request, { sessionId: "sess-existing", nodeId: "node-a", attachmentIds: ["att-1"] });
      expect(sent[0]).toMatchObject({ type: "intervene", text: "", attachment_ids: ["att-1"] });
      expect(sent[0]).not.toHaveProperty("attachment_bindings");
      expect(sent[0]).not.toHaveProperty("attachment_paths");
      await expect(resultBody(result)).resolves.toContain('"node_id":"node-a"');
    });

    it("keeps the original paths and carries the resolved id and binding", async () => {
      const admit: Admit = async () => ({
        attachment_ids: ["att-9"], attachment_paths: [binding.path], attachment_bindings: [binding],
      });
      const { provider, sent } = resumeHarness(admit);

      await provider.executeResume({ ...base, attachment_paths: [binding.path] });

      expect(sent[0]).toMatchObject({
        attachment_paths: [binding.path], attachment_ids: ["att-9"], attachment_bindings: [binding],
      });
    });

    it("rejects with the admission status and code without creating a node command", async () => {
      const admit: Admit = async () => {
        throw Object.assign(new Error("Attachment upload is not committed"), { code: "ATTACHMENT_NOT_COMMITTED", statusCode: 409 });
      };
      const { provider, sent, registry, sessionEventHub } = resumeHarness(admit);
      const createCommand = vi.spyOn(registry, "createCommand");
      const unsubscribe = observeUnsubscribe(sessionEventHub);

      await expect(provider.executeResume({ ...base, attachment_ids: ["att-1"] })).rejects.toMatchObject({
        statusCode: 409,
        detail: { error: { code: "ATTACHMENT_NOT_COMMITTED" } },
      });
      expect(createCommand).not.toHaveBeenCalled();
      expect(sent).toHaveLength(0);
      expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it("passes an undefined request through so the callback can answer 401 for a direct call", async () => {
      const admit: Admit = async (request) => {
        if (request === undefined) {
          throw Object.assign(new Error("Attachment actor is required"), { code: "ATTACHMENT_UNAUTHENTICATED", statusCode: 401 });
        }
        return { attachment_ids: [], attachment_paths: [], attachment_bindings: [] };
      };
      const { provider, sent } = resumeHarness(admit);

      await expect(provider.executeResume({ ...base, attachment_ids: ["att-1"] })).rejects.toMatchObject({
        statusCode: 401,
        detail: { error: { code: "ATTACHMENT_UNAUTHENTICATED" } },
      });
      expect(sent).toHaveLength(0);
    });

    it("answers 503 for ids without a callback and keeps legacy paths unchanged", async () => {
      const { provider, sent } = resumeHarness();

      await expect(provider.executeResume({ ...base, attachment_ids: ["att-1"] })).rejects.toMatchObject({
        statusCode: 503,
        detail: { error: { code: "ATTACHMENT_INPUT_UNAVAILABLE" } },
      });
      expect(sent).toHaveLength(0);

      await provider.executeResume({ ...base, attachment_paths: [binding.path] });
      expect(sent[0]).toMatchObject({ type: "intervene", attachment_paths: [binding.path] });
      expect(sent[0]).not.toHaveProperty("attachment_ids");
    });

    it("does not call the callback without attachments", async () => {
      const admit = vi.fn<Admit>();
      const { provider, sent } = resumeHarness(admit);

      await provider.executeResume({ ...base, prompt: "continue" });

      expect(admit).not.toHaveBeenCalled();
      expect(sent[0]).toMatchObject({ type: "intervene", text: "continue" });
    });

    it("keeps the missing-owner response and never reaches the callback", async () => {
      const admit = vi.fn<Admit>();
      const { provider, sent } = resumeHarness(admit, { seedOwner: false, findSessionOwnerNodeId: async () => null });

      await expect(provider.executeResume({ ...base, attachment_ids: ["att-1"] })).rejects.toMatchObject({
        statusCode: 404,
        detail: { error: { code: "SESSION_OWNER_MISSING" } },
      });
      expect(admit).not.toHaveBeenCalled();
      expect(sent).toHaveLength(0);
    });
  });
});

/** A resting PAS on `codex-next`; `family-next` and `family-third` are advertised family names. */
function familyResumeHarness(options: {
  row: { status: string; termination_reason: string | null };
  defaultModel: string;
  fallbackModels: string[];
}) {
  const preset = (id: string, alias_of?: string) => ({
    id, label: id, backend: "codex" as const, available: true, usage_provider: "codex" as const,
    model: `gpt-${alias_of ?? id}`, ...(alias_of === undefined ? {} : { alias_of }),
  });
  const presets = [
    preset("family-next", "codex-next"), preset("family-third", "codex-third"),
    preset("codex-next"), preset("codex-third"),
  ];
  const updated: unknown[] = [];
  const harness = createHarness({
    modelPresetAvailability: {
      requireAvailable: vi.fn(),
      resolveStaticForNode: vi.fn((_nodeId: string, id: string) => presets.find((entry) => entry.id === id)!),
    },
    persistentResume: {
      getSession: async () => ({
        session_id: "sess-family", agent_id: "agent", node_id: "node-b", ...options.row,
        model_preset: "codex-next", model: "gpt-codex-next", reasoning_effort: "high",
        claude_session_id: "native-family",
        metadata: [
          { type: "persistent_session", value: { enabled: true } },
          { type: "persistent_settings", value: {
            default_model: { model_preset: options.defaultModel, reasoning_effort: "high" },
            fallback_models: options.fallbackModels.map((model_preset) => ({ model_preset, reasoning_effort: "high" })),
          } },
        ],
      }),
      updateSession: async (input) => { updated.push(input); },
      listAgentProfiles: async () => ({ agent: {} }),
    },
  });
  const connectionId = harness.registerNode({
    nodeId: "node-b", agents: [{ id: "agent", backend: "codex" }], supportedBackends: ["codex"],
    modelPresets: presets,
  });
  harness.registry.sessionCache.upsertFromSessionCreated({
    nodeId: "node-b", connectionId,
    message: { type: "session_created", session: { agent_session_id: "sess-family", status: "completed" } },
    nowMs: 1_700_000_000_000,
  });
  const sent = harness.attachTransport("node-b", connectionId, (message) => {
    harness.receive("node-b", connectionId, {
      type: "intervene_ack", requestId: message.requestId, status: "ok", outcome: "queued",
    });
    harness.receive("node-b", connectionId, {
      type: "event", agentSessionId: "sess-family", payload: { type: "complete", result: "done" }, eventId: 1,
    });
  });
  return { updated, sent, harness };
}

function createHarness(options: {
  admitAttachmentInput?: ExecuteAttachmentAdmission;
  timeoutMs?: number;
  createSessionReconcileTimeoutMs?: number;
  findSessionOwnerNodeId?: (agentSessionId: string) => Promise<string | null>;
  findRescuableSessionOwnerNodeId?: (agentSessionId: string) => Promise<string | null>;
  modelPresetAvailability?: Pick<ModelPresetAvailabilityService, "requireAvailable">
    & Partial<Pick<ModelPresetAvailabilityService, "chooseUsablePreset" | "resolveStaticForNode">>;
  persistentResume?: {
    getSession(sessionId: string): Promise<Record<string, unknown> | null>;
    updateSession(input: {
      sessionId: string; nodeId: string; modelPreset: string; model: string;
      reasoningEffort: string | null; claudeSessionId: string | null; metadata: unknown;
    }): Promise<void>;
    listAgentProfiles(nodeId: string): Promise<Record<string, unknown> | undefined>;
  };
} = {}) {
  const registry = new InMemoryNodeRegistry({
    nowMs: () => 1_700_000_000_000,
    requestIdGenerator: ({ sequence, commandType, nowMs }) =>
      `cmd-${commandType}-${sequence}-${nowMs}`,
  });
  const transports = new NodeCommandTransportHub();
  const router = new SessionCommandRouter({
    registry,
    findSessionOwnerNodeId: options.findSessionOwnerNodeId,
    findRescuableSessionOwnerNodeId: options.findRescuableSessionOwnerNodeId,
  });
  const bridge = new SessionCommandTransportBridge({ registry, transports });
  const sessionEventHub = new RuntimeSessionEventHub();
  const provider = createLiveExecuteProxyRouteProvider({
    modelCatalog: catalog,
    registry,
    router,
    bridge,
    sessionEventHub,
    timeoutMs: options.timeoutMs,
    createSessionReconcileTimeoutMs: options.createSessionReconcileTimeoutMs,
    generateSessionId: () => "generated-session",
    modelPresetAvailability: options.modelPresetAvailability,
    persistentResume: options.persistentResume,
    admitAttachmentInput: options.admitAttachmentInput,
  });

  return {
    registry,
    router,
    provider,
    sessionEventHub,
    registerNode: (input: {
      nodeId: string;
      agents: unknown[];
      supportedBackends: string[];
      modelPresets?: unknown[];
    }) => {
      const connectionId = registry.registerNode({
        type: "node_register",
        node_id: input.nodeId,
        host: "127.0.0.1",
        port: 4105,
        agents: input.agents,
        capabilities: { max_concurrent: 8, runner_inventory_v1: true },
        supported_backends: input.supportedBackends,
        model_presets: input.modelPresets,
      }).node.connectionId;
      registry.receiveNodeMessage(input.nodeId, {
        type: "runner_inventory",
        running_session_ids: [],
      });
      return connectionId;
    },
    attachTransport: (
      nodeId: string,
      connectionId: string,
      onMessage?: (message: Record<string, unknown>) => void,
    ) => {
      const sent: Record<string, unknown>[] = [];
      transports.attach({
        nodeId,
        connectionId,
        transport: {
          send: (data) => {
            const message = JSON.parse(data) as Record<string, unknown>;
            sent.push(message);
            onMessage?.(message);
          },
        },
      });
      return sent;
    },
    receive: (
      nodeId: string,
      connectionId: string,
      message: Record<string, unknown>,
    ) => {
      sessionEventHub.dispatchNodeRegistryEvents(
        registry.receiveNodeMessage({ nodeId, connectionId }, message),
      );
    },
  };
}

function observeUnsubscribe(sessionEventHub: RuntimeSessionEventHub) {
  const unsubscribeObserved = vi.fn();
  const subscribe = sessionEventHub.subscribe.bind(sessionEventHub);
  vi.spyOn(sessionEventHub, "subscribe").mockImplementation((sessionId, listener) => {
    const unsubscribe = subscribe(sessionId, listener);
    return () => {
      unsubscribeObserved();
      unsubscribe();
    };
  });
  return unsubscribeObserved;
}

async function resultBody(result: ExecuteProxyResult): Promise<string> {
  if (!("body" in result)) throw new Error("expected text execute result");
  if (typeof result.body === "string") return result.body;
  const chunks: Buffer[] = [];
  for await (const chunk of result.body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}
