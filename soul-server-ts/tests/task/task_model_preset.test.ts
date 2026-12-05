import { describe, expect, it, vi } from "vitest";

import {
  AgentRegistry,
} from "../../src/agent_registry.js";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { UnknownModelPresetError, type ModelCatalogConfig, type ModelPreset } from "@soulstream/model-catalog";
import {
  resolveExecutionSecurityDecision,
  type ExecutionSecurityPolicyPorts,
} from "../../src/security/session_execution_policy.js";
import {
  applyModelPresetRuntime,
  assertTrustedExecutionPresets,
  effectiveTaskBackend,
  resolveEffectiveTurnPreset,
  resolveModelPresetSelection,
  resolveOpenCodeMcpToolAllowlist,
  UntrustedExecutionPresetError,
} from "../../src/task/task_model_preset.js";
import type { Task } from "../../src/task/task_models.js";

const agent: AgentProfile = {
  id: "agent-q",
  name: "라온빈",
  backend: "codex",
  workspace_dir: "/tmp/agent-q",
  default_preset: "codex-sol",
};

describe("trusted execution profile", () => {
  const presets: ModelPreset[] = [
    { id: "claude-tango", label: "Sonnet", backend: "claude", model: "sonnet" },
    { id: "codex-6.2-quebec", label: "Quebec", backend: "codex", model: "sol", trusted_execution: true },
    { id: "claude-sigma", label: "Opus", backend: "claude", model: "opus", trusted_execution: true },
  ];
  const modelCatalog = {
    resolve: (id: string) => {
      const preset = presets.find((item) => item.id === id);
      if (!preset) throw new UnknownModelPresetError(id);
      return preset;
    },
    snapshot: () => ({ presets }) as ModelCatalogConfig,
  };
  const requiredAgent = { ...agent, requires_trusted_execution: true };
  const input = {
    agent: requiredAgent,
    presetId: "claude-tango",
    fallbackPresetIds: [],
    platform: "linux" as const,
    modelCatalog,
  };

  it("rejects an untrusted preset and lists trusted choices", () => {
    expect(() => assertTrustedExecutionPresets(input)).toThrow(UntrustedExecutionPresetError);
    expect(() => assertTrustedExecutionPresets(input)).toThrow(/claude-tango.*codex-6\.2-quebec.*claude-sigma/);
  });

  it("accepts a trusted preset and trusted fallback", () => {
    expect(() => assertTrustedExecutionPresets({
      ...input, presetId: "codex-6.2-quebec", fallbackPresetIds: ["claude-sigma"],
    })).not.toThrow();
  });

  it("rejects an untrusted fallback", () => {
    expect(() => assertTrustedExecutionPresets({
      ...input, presetId: "codex-6.2-quebec", fallbackPresetIds: ["claude-tango"],
    })).toThrow(UntrustedExecutionPresetError);
  });

  it("allows an unflagged profile", () => {
    expect(() => assertTrustedExecutionPresets({ ...input, agent })).not.toThrow();
  });

  it("allows an untrusted preset on Windows", () => {
    expect(() => assertTrustedExecutionPresets({ ...input, platform: "win32" })).not.toThrow();
  });
});

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    agentSessionId: "sess-model-preset",
    prompt: "hi",
    status: "running",
    createdAt: new Date(),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
    ...overrides,
  };
}

const kimiPreset: ModelPreset = {
  id: "kimi-victor",
  label: "Kimi - 2",
  backend: "claude",
  model: "kimi-for-coding",
  env: {
    ANTHROPIC_API_KEY: "${KIMI_API_KEY}",
    ANTHROPIC_BASE_URL: "https://api.moonshot.cn/anthropic",
  },
};

describe("task model preset runtime", () => {
  it("uses the recorded backend when the preset is missing and the catalog backend when available", () => {
    const claude = { ...agent, backend: "claude" as const };
    const task = makeTask({ modelPreset: "gemini", model: "gemini", recordedModelBackend: "antigravity" });
    const missing = { resolve: () => { throw new UnknownModelPresetError("gemini"); } };
    expect(applyModelPresetRuntime(task, claude, missing)).toBe("preset_unavailable");
    expect(effectiveTaskBackend(task, claude)).toBe("antigravity");
    expect(task.modelPresetEnv).toBeUndefined();
    expect(applyModelPresetRuntime(task, claude, { resolve: () => kimiPreset })).toBe("applied");
    expect(effectiveTaskBackend(task, claude)).toBe("claude");
    expect(task.modelPresetEnv).toEqual(kimiPreset.env);
  });
  it("resolves the current agent allowlist only for an OpenCode backend", () => {
    const allowlist = { soulstream: ["get_session_name"], serendipity: [] };
    const resolve = vi.fn().mockReturnValue({
      id: "opencode-test",
      label: "OpenCode Test",
      backend: "opencode",
      model: "opencode/test",
      mcp_tool_allowlist: { "agent-q": allowlist, other: { soulstream: ["list_sessions"] } },
    } satisfies ModelPreset);
    const catalog = { resolve };
    const task = makeTask({ modelPreset: "opencode-test", modelPresetBackend: "opencode" });

    expect(resolveOpenCodeMcpToolAllowlist(task, agent, catalog)).toEqual(allowlist);
    expect(resolve).toHaveBeenCalledWith("opencode-test");
    expect(task).not.toHaveProperty("mcp_tool_allowlist");
    expect(resolveOpenCodeMcpToolAllowlist(task, { ...agent, id: "other" }, catalog)).toEqual({
      soulstream: ["list_sessions"],
    });
  });

  it.each(["claude", "codex"] as const)(
    "does not resolve or forward the allowlist for the %s backend",
    (backend) => {
      const resolve = vi.fn();
      const task = makeTask({ modelPreset: "opencode-test", modelPresetBackend: backend });

      expect(resolveOpenCodeMcpToolAllowlist(task, agent, { resolve })).toBeUndefined();
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it("returns no allowlist when the selected profile has no entry", () => {
    const resolve = vi.fn().mockReturnValue({
      id: "opencode-test",
      label: "OpenCode Test",
      backend: "opencode",
      model: "opencode/test",
      mcp_tool_allowlist: { other: { soulstream: ["list_sessions"] } },
    } satisfies ModelPreset);
    const task = makeTask({ modelPreset: "opencode-test", modelPresetBackend: "opencode" });

    expect(resolveOpenCodeMcpToolAllowlist(task, agent, { resolve })).toBeUndefined();
  });

  it("restores backend and env from a persisted preset while preserving the persisted model", () => {
    const task = makeTask({
      modelPreset: "kimi-victor",
      model: "persisted-kimi-model",
    });
    const resolve = vi.fn().mockReturnValue(kimiPreset);

    applyModelPresetRuntime(task, agent, { resolve });

    expect(resolve).toHaveBeenCalledWith("kimi-victor");
    expect(task).toMatchObject({
      modelPreset: "kimi-victor",
      model: "persisted-kimi-model",
      modelPresetBackend: "claude",
      modelPresetEnv: kimiPreset.env,
    });
    expect(effectiveTaskBackend(task, agent)).toBe("claude");
  });

  it("resolves the agent default only when no legacy task model was specified", () => {
    const defaultPreset: ModelPreset = {
      id: "codex-sol",
      label: "Codex - 5.6 Quebec",
      backend: "codex",
      model: "gpt-5.6-sol",
    };
    const resolve = vi.fn().mockReturnValue(defaultPreset);
    const defaultTask = makeTask();
    const legacyTask = makeTask({ model: "legacy-model" });

    applyModelPresetRuntime(defaultTask, agent, { resolve });
    applyModelPresetRuntime(legacyTask, agent, { resolve });

    expect(defaultTask).toMatchObject({
      modelPreset: "codex-sol",
      model: "gpt-5.6-sol",
      modelPresetBackend: "codex",
    });
    expect(legacyTask.modelPreset).toBeUndefined();
    expect(effectiveTaskBackend(legacyTask, agent)).toBe("codex");
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("restores an alias-specific preset for a legacy session without model_preset", () => {
    const aliasAgent = new AgentRegistry([{
      ...agent,
      aliases: [{ id: "agent-q-opus", default_preset: "claude-sigma" }],
    }]).get("agent-q-opus");
    expect(aliasAgent).toBeDefined();
    const task = makeTask({ profileId: "agent-q-opus", modelPreset: null });
    const resolve = vi.fn().mockReturnValue({
      id: "claude-sigma",
      label: "Claude Opus",
      backend: "claude",
      model: "claude-opus-4-6",
    } satisfies ModelPreset);

    applyModelPresetRuntime(task, aliasAgent!, { resolve });

    expect(resolve).toHaveBeenCalledWith("claude-sigma");
    expect(task).toMatchObject({
      profileId: "agent-q-opus",
      modelPreset: "claude-sigma",
      model: "claude-opus-4-6",
      modelPresetBackend: "claude",
    });
  });

  it("keeps the persisted model and degrades to the profile backend when the preset was removed", () => {
    const task = makeTask({
      modelPreset: "removed-preset",
      model: "persisted-model",
    });
    const resolve = vi.fn(() => {
      throw new UnknownModelPresetError("removed-preset");
    });

    expect(applyModelPresetRuntime(task, agent, { resolve })).toBe(
      "preset_unavailable",
    );
    expect(task).toMatchObject({
      modelPreset: "removed-preset",
      model: "persisted-model",
    });
    expect(task.modelPresetBackend).toBeUndefined();
    expect(effectiveTaskBackend(task, agent)).toBe("codex");
  });
});

describe("effective turn preset", () => {
  const claudeOpus: ModelPreset = {
    id: "claude-sigma",
    label: "Claude - Opus",
    backend: "claude",
    model: "opus",
    trusted_execution: true,
  };
  const codex61: ModelPreset = {
    id: "codex-6.1-quebec",
    label: "Codex - 6.1 Quebec",
    backend: "codex",
    model: "gpt-6.1-sol",
    trusted_execution: true,
  };
  const deepseek: ModelPreset = {
    id: "deepseek-uniform-4.1",
    label: "DeepSeek - Flash 4.1",
    backend: "claude",
    model: "deepseek-v4.1-flash",
  };
  const presets: Record<string, ModelPreset> = {
    "claude-sigma": claudeOpus,
    "codex-6.1-quebec": codex61,
    "deepseek-uniform-4.1": deepseek,
    "codex-sol": {
      id: "codex-sol",
      label: "Codex - 5.6 Quebec",
      backend: "codex",
      model: "gpt-5.6-sol",
    },
  };
  const catalog = { resolve: (id: string) => presets[id]! };
  const agentS: AgentProfile = {
    ...agent,
    id: "agent-s",
    name: "새마음",
    backend: "claude",
    default_preset: "claude-sigma",
  };

  it("returns the same preset as the existing execution path for an explicit request", () => {
    const request = { model: null, modelPreset: "codex-6.1-quebec" };

    expect(resolveEffectiveTurnPreset({ request }, agent, catalog)).toEqual(
      resolveModelPresetSelection(request, agent, catalog),
    );
  });

  it("uses the stored preset when the request omits a selection", () => {
    const stored = { model: "gpt-6.1-sol", modelPreset: "codex-6.1-quebec" };

    expect(
      resolveEffectiveTurnPreset({ stored }, agent, catalog),
    ).toEqual(resolveModelPresetSelection(stored, agent, catalog));
  });

  it("keeps the agent-s claude-sigma default path when nothing is selected", () => {
    expect(
      resolveEffectiveTurnPreset(
        { request: { model: null, modelPreset: null }, stored: { model: null, modelPreset: null } },
        agentS,
        catalog,
      )?.id,
    ).toBe("claude-sigma");
    expect(resolveEffectiveTurnPreset({}, agentS, catalog)?.id).toBe("claude-sigma");
  });

  it("does not treat a stored raw model as a preset selection", () => {
    expect(
      resolveEffectiveTurnPreset(
        { stored: { model: "opus", modelPreset: null } },
        agentS,
        catalog,
      ),
    ).toBeUndefined();
  });

  it("does not let a request raw model fall through to the stored preset", () => {
    expect(
      resolveEffectiveTurnPreset(
        {
          request: { model: "raw-model", modelPreset: null },
          stored: { model: "gpt-6.1-sol", modelPreset: "codex-6.1-quebec" },
        },
        agent,
        catalog,
      ),
    ).toBeUndefined();
  });

  it("drops a removed stored preset to no selection", () => {
    const resolve = vi.fn(() => {
      throw new UnknownModelPresetError("removed-preset");
    });

    expect(
      resolveEffectiveTurnPreset(
        { stored: { model: "persisted-model", modelPreset: "removed-preset" } },
        agent,
        { resolve },
      ),
    ).toBeUndefined();
  });

  it("keeps the existing unknown-preset error for an explicit request", () => {
    expect(() =>
      resolveEffectiveTurnPreset(
        { request: { model: null, modelPreset: "removed-preset" } },
        agent,
        {
          resolve: () => {
            throw new UnknownModelPresetError("removed-preset");
          },
        },
      ),
    ).toThrow(UnknownModelPresetError);
  });

  it("returns no preset when request, stored value, and agent default are absent", () => {
    expect(
      resolveEffectiveTurnPreset(
        { request: { model: null, modelPreset: null }, stored: { model: null, modelPreset: null } },
        { ...agent, default_preset: undefined },
        catalog,
      ),
    ).toBeUndefined();
  });

  it("judges the agent-s default claude-sigma path full", async () => {
    const preset = resolveEffectiveTurnPreset(
      {
        request: { model: null, modelPreset: null },
        stored: { model: null, modelPreset: null },
      },
      agentS,
      catalog,
    );

    const decision = await resolveExecutionSecurityDecision(
      "music-recommendation",
      preset?.id,
      {
        platform: "linux",
        readSession: async (sessionId) => ({
          root: {
            session_id: sessionId,
            caller_session_id: null,
            model_preset: null,
            model: null,
            agent_id: null,
          },
          ancestors: [],
        }),
        readNodePreset: () => null,
        isTrustedPreset: (presetId) =>
          catalog.resolve(presetId).trusted_execution === true,
      } satisfies ExecutionSecurityPolicyPorts,
    );

    expect(decision).toMatchObject({
      tier: "full",
      reason: "trusted",
      presetId: "claude-sigma",
    });
  });
});
