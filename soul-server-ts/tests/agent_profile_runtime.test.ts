import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { profilesFromCentral } from "../src/agent_profile_merge.js";
import { AgentProfileSource } from "../src/agent_profile_source.js";
import { AgentRegistry } from "../src/agent_registry.js";
import { RuntimeAgentProfileSchema } from "../src/agent_profile_schema.js";
import { buildCallerInfoFromCallerSession } from "../src/caller_info.js";
import { prepareRecoveredTask } from "../src/runner/runner_recovery_task.js";
import type { Task } from "../src/task/task_models.js";
import type { RunnerRegistration } from "../src/runner/runner_process_registry.js";

const directories: string[] = [];
const sources: AgentProfileSource[] = [];
afterEach(async () => {
  for (const source of sources.splice(0)) source.close();
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture(profiles: Record<string, unknown>[]) {
  const directory = await mkdtemp(join(tmpdir(), "agent-profile-runtime-"));
  directories.push(directory);
  const agentsConfigPath = join(directory, "agents.yaml");
  const cachePath = join(directory, "profiles.json");
  const agentRegistry = new AgentRegistry([]);
  const fetchRuntime = vi.fn(async () => ({ profiles }));
  const source = new AgentProfileSource({ cachePath, agentRegistry,
    runtimeUrl: "http://localhost/runtime", logger: pino({ level: "silent" }), fetchRuntime, refreshIntervalMs: 30 });
  sources.push(source);
  return { agentsConfigPath, cachePath, agentRegistry, fetchRuntime, source };
}

function remote(overrides: Record<string, unknown> = {}) {
  return { agent_id: "agent-a", name: "Agent A", atom_contexts: [], default_preset: null,
    aliases: [], has_portrait: false, version: 1, updated_at: "2026-01-01T00:00:00Z",
    backend: "codex", node_binding: { workspace_dir: "/workspace/a" }, ...overrides };
}

describe("central profile execution", () => {
  it("ignores conflicting and extra local YAML profiles", async () => {
    const f = await fixture([remote({ name: "Central Agent", model: null })]);
    await writeFile(f.agentsConfigPath, "agents:\n  - id: agent-a\n    name: Local Agent\n    backend: claude\n    workspace_dir: /virtual/local\n    model: local-model\n  - id: agent-only-local\n    name: Local Only\n    backend: codex\n    workspace_dir: /virtual/other\n");
    await f.source.initialize();
    expect(f.agentRegistry.list()).toHaveLength(1);
    expect(f.agentRegistry.get("agent-a")).toMatchObject({ name: "Central Agent", backend: "codex", workspace_dir: "/workspace/a" });
    expect(f.agentRegistry.get("agent-a")?.model).toBeUndefined();
    expect(f.agentRegistry.get("agent-only-local")).toBeUndefined();
  });

  it("excludes even locally defined profiles without a central binding or backend", async () => {
    const f = await fixture([remote({ node_binding: null }), remote({ agent_id: "agent-b", backend: null })]);
    await writeFile(f.agentsConfigPath, "agents:\n  - id: agent-a\n    name: Local A\n    backend: codex\n    workspace_dir: /virtual/a\n  - id: agent-b\n    name: Local B\n    backend: codex\n    workspace_dir: /virtual/b\n");
    await f.source.initialize();
    expect(f.agentRegistry.list()).toEqual([]);
  });

  it.each([true, false])("uses central portrait state in caller info after recovery (portrait=%s)", async (hasPortrait) => {
    const f = await fixture([remote({ has_portrait: hasPortrait })]);
    await f.source.initialize();
    const profile = f.agentRegistry.get("agent-a")!;
    const task = { profileId: profile.id, agentProfileHasDbPortrait: hasPortrait } as Task;
    const callerInfo = () => buildCallerInfoFromCallerSession({
      nodeId: "node-a", taskManager: { getTask: () => task }, agentRegistry: f.agentRegistry, agentProfileSource: f.source,
    }, "session-a");
    const expected = hasPortrait ? "/api/agents/agent-a/portrait" : null;
    expect(callerInfo().avatar_url).toBe(expected);
    const recovered = { profileId: profile.id } as Task;
    prepareRecoveredTask(recovered, { config: { agent: profile } } as RunnerRegistration);
    const afterRestart = buildCallerInfoFromCallerSession({
      nodeId: "node-a", taskManager: { getTask: () => recovered }, agentRegistry: f.agentRegistry, agentProfileSource: f.source,
    }, "session-a");
    expect(afterRestart.avatar_url).toBe(expected);
  });
  it("starts without YAML and loads a bound central-only profile", async () => {
    const f = await fixture([]);
    expect(f.agentRegistry.list()).toEqual([]);
    await f.source.initialize();
    expect(await f.source.list()).toEqual([]);
    f.fetchRuntime.mockResolvedValue({ profiles: [remote()] });
    await vi.waitFor(() => expect(f.agentRegistry.get("agent-a")).toMatchObject({ workspace_dir: "/workspace/a", backend: "codex" }));
    await vi.waitFor(async () => expect(JSON.parse(await readFile(f.cachePath, "utf8")).profiles).toHaveLength(1));
    f.source.close();
    const offline = new AgentProfileSource({ cachePath: f.cachePath,
      runtimeUrl: "http://localhost/runtime", logger: pino({ level: "silent" }),
      fetchRuntime: async () => { throw new Error("offline"); } });
    sources.push(offline);
    await offline.initialize();
    expect((await offline.list())[0]?.profile).toMatchObject({ id: "agent-a", workspace_dir: "/workspace/a", backend: "codex" });
  });

  it("excludes central-only profiles without a binding or backend", async () => {
    const f = await fixture([remote({ node_binding: null }), remote({ agent_id: "agent-b", backend: null })]);
    await f.source.initialize();
    expect(f.agentRegistry.list()).toEqual([]);
  });

  it("skips a central-only profile bound to no node here without a warning", () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const merged = profilesFromCentral([RuntimeAgentProfileSchema.parse(remote({ node_binding: null }))], logger);
    expect(merged.profiles).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("warns about a bound central-only profile that has no backend", () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const merged = profilesFromCentral([RuntimeAgentProfileSchema.parse(remote({ backend: null }))], logger);
    expect(merged.profiles).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith({ agentId: "agent-a" }, expect.any(String));
  });

  it("uses central execution fields despite local YAML", async () => {
    const f = await fixture([remote({ model: "model-x", max_turns: 12, context_scope: "focused", dedicated_purpose: "card_orchestration_decision",
      env: { VARIABLE_A: "central" }, mcp_profile: "profile-a", claude_auto_memory_enabled: false,
      requires_trusted_execution: true })]);
    await writeFile(f.agentsConfigPath, "agents:\n  - id: agent-a\n    name: Agent A\n    backend: codex\n    workspace_dir: /workspace/yaml\n    model: model-y\n    max_turns: 4\n    context_scope: minimal\n");
    await f.source.initialize();
    expect(f.agentRegistry.get("agent-a")).toMatchObject({ model: "model-x", max_turns: 12, context_scope: "focused", dedicated_purpose: "card_orchestration_decision",
      workspace_dir: "/workspace/a", env: { VARIABLE_A: "central" }, mcp_profile: "profile-a",
      claude_auto_memory_enabled: false, requires_trusted_execution: true });
  });

  it("keeps the last successful profiles in memory when refresh fails without a cache", async () => {
    const f = await fixture([remote()]);
    await f.source.initialize();
    await rm(f.cachePath);
    f.fetchRuntime.mockRejectedValue(new Error("offline"));
    await vi.waitFor(() => expect(f.source.state().stale).toBe(true));
    expect(f.agentRegistry.get("agent-a")).toMatchObject({ workspace_dir: "/workspace/a" });
  });

  it("announces a changed periodic snapshot once and ignores unchanged refreshes", async () => {
    const profiles = [remote({ node_binding: null })];
    const f = await fixture(profiles);
    await f.source.initialize();
    const listener = vi.fn();
    f.source.subscribe(listener);
    profiles[0] = remote();
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    expect(f.agentRegistry.get("agent-a")?.workspace_dir).toBe("/workspace/a");
    await vi.waitFor(() => expect(f.fetchRuntime.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("announces a portrait change and exposes the new value", async () => {
    const profiles = [remote({ has_portrait: false })];
    const f = await fixture(profiles);
    await f.source.initialize();
    const listener = vi.fn();
    f.source.subscribe(listener);
    profiles[0] = remote({ has_portrait: true });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    expect(f.source.hasPortrait("agent-a")).toBe(true);
  });
});
