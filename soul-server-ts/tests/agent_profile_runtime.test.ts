import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeProfiles } from "../src/agent_profile_merge.js";
import { AgentProfileSource } from "../src/agent_profile_source.js";
import { loadAgentRegistry } from "../src/agent_registry.js";
import { RuntimeAgentProfileSchema } from "../src/agent_profile_schema.js";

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
  const agentRegistry = loadAgentRegistry(agentsConfigPath);
  const fetchRuntime = vi.fn(async () => ({ profiles }));
  const source = new AgentProfileSource({ agentsConfigPath, cachePath, agentRegistry,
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
  it("starts without YAML and loads a bound central-only profile", async () => {
    const f = await fixture([]);
    expect(f.agentRegistry.list()).toEqual([]);
    await f.source.initialize();
    expect(await f.source.list()).toEqual([]);
    f.fetchRuntime.mockResolvedValue({ profiles: [remote()] });
    await vi.waitFor(() => expect(f.agentRegistry.get("agent-a")).toMatchObject({ workspace_dir: "/workspace/a", backend: "codex" }));
    await vi.waitFor(async () => expect(JSON.parse(await readFile(f.cachePath, "utf8")).profiles).toHaveLength(1));
    f.source.close();
    const offline = new AgentProfileSource({ agentsConfigPath: f.agentsConfigPath, cachePath: f.cachePath,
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
    const merged = mergeProfiles([], [RuntimeAgentProfileSchema.parse(remote({ node_binding: null }))], logger, new Map());
    expect(merged.profiles).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("warns about a bound central-only profile that has no backend", () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const merged = mergeProfiles([], [RuntimeAgentProfileSchema.parse(remote({ backend: null }))], logger, new Map());
    expect(merged.profiles).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith({ agentId: "agent-a" }, expect.any(String));
  });

  it("overlays execution fields and keeps YAML for null fields", async () => {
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
});
