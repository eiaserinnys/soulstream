import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentRegistry, readAgentsConfig } from "../src/agent_registry.js";
import { AgentConfigService } from "../src/agent_config_service.js";
import { AgentProfileSource } from "../src/agent_profile_source.js";
import * as profileSource from "../src/agent_profile_source.js";

const directories: string[] = [];
const logger = pino({ level: "silent" });

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "agent-profile-source-"));
  directories.push(directory);
  const agentsConfigPath = join(directory, "agents.yaml");
  const cachePath = join(directory, "cache", "profiles.json");
  await writeFile(agentsConfigPath, `agents:\n  - id: roselin\n    name: YAML Roselin\n    backend: codex\n    workspace_dir: /tmp/roselin\n    default_preset: yaml-preset\n    aliases:\n      - yaml-alias\n    atom_contexts:\n      - node_id: 11111111-2222-3333-4444-555555555555\n        depth: 1\n`, "utf8");
  return { agentsConfigPath, cachePath };
}

function remote(overrides: Record<string, unknown> = {}) {
  return {
    agent_id: "roselin",
    name: "DB Roselin",
    atom_contexts: [{ node_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", depth: 2, mode: "titles" }],
    default_preset: "db-preset",
    aliases: [{ id: "db-alias" }],
    has_portrait: true,
    portrait: { mime: "image/png", size: 4, sha256: "a".repeat(64) },
    version: 3,
    updated_at: "2026-08-07T00:00:00.000Z",
    ...overrides,
  };
}

describe("AgentProfileSource", () => {
  it("T4 uses the current cached snapshot immediately when no central source is configured", async () => {
    const files = await fixture();
    await mkdir(dirname(files.cachePath), { recursive: true });
    await writeFile(files.cachePath, JSON.stringify({ schema_version: 1, fetched_at: "2026-08-07T00:00:00.000Z", profiles: [remote()] }));
    const fetch = vi.fn(async () => { throw new Error("no central source"); });
    vi.stubGlobal("fetch", fetch);
    const source = new AgentProfileSource({ ...files, runtimeUrl: "", logger });
    await source.initialize();
    fetch.mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const start = Date.now();
    expect((await source.resolveForNewSession("roselin", 30_000))?.profile.name).toBe("DB Roselin");
    expect(fetch).not.toHaveBeenCalled();
    expect(Date.now() - start).toBe(0);
  });

  it("T4 fetches the central profile when only the authentication header is missing", async () => {
    const files = await fixture();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ profiles: [remote()] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const source = new AgentProfileSource({ ...files, runtimeUrl: "http://orch/api/agent-profiles/runtime", headers: { "x-soulstream-node-id": "node" }, logger });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const result = await source.resolveForNewSession("roselin", 30_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result?.profile.name).toBe("DB Roselin");
  });

  it("T5 returns the first successful fresh response without a timer delay", async () => {
    const files = await fixture();
    const fetchRuntime = vi.fn(async () => ({ profiles: [remote()] }));
    const source = new AgentProfileSource({ ...files, runtimeUrl: "http://orch/runtime", logger, fetchRuntime });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const start = Date.now();
    const result = await source.resolveForNewSession("roselin", 15_000);
    expect(result?.profile.name).toBe("DB Roselin");
    expect(fetchRuntime).toHaveBeenCalledTimes(1);
    expect(Date.now() - start).toBe(0);
  });

  it("T6 reserves time within the orchestrator command deadline", () => {
    expect(profileSource.LOCAL_NEW_SESSION_PROFILE_WAIT_MS).toBe(30_000);
    expect(profileSource.ORCH_NEW_SESSION_PROFILE_WAIT_MS).toBe(15_000);
    // orch-server-ts/src/node/node_timeouts.ts defines the 30-second default command timeout.
    expect(5_000 + profileSource.ORCH_NEW_SESSION_PROFILE_WAIT_MS).toBeLessThan(30_000);
  });
  it("refreshes profiles on a short TTL without blocking a resolved lookup", async () => {
    const files = await fixture();
    let nowMs = Date.parse("2026-08-01T00:00:00.000Z");
    const fetchRuntime = vi.fn(async () => ({ profiles: [remote()] }));
    const source = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime,
      now: () => new Date(nowMs),
    });

    await source.resolve("roselin");
    await source.resolve("roselin");
    expect(fetchRuntime).toHaveBeenCalledTimes(1);

    nowMs += 60_000;
    await source.resolve("roselin");
    await vi.waitFor(() => expect(fetchRuntime).toHaveBeenCalledTimes(2));
  });

  it("logs the DB identity override once per profile version", async () => {
    const files = await fixture();
    const info = vi.fn();
    let profiles = [remote({ version: 3 })];
    let nowMs = Date.parse("2026-08-01T00:00:00.000Z");
    const source = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger: { info, warn: vi.fn() } as never,
      fetchRuntime: async () => ({ profiles }),
      now: () => new Date(nowMs),
    });
    const overrideLogs = () => info.mock.calls.filter(
      ([, message]) => message === "DB agent profile overrides YAML-owned identity fields",
    );

    await source.initialize();
    source.rebuild();
    source.rebuild();
    expect(overrideLogs()).toHaveLength(1);

    profiles = [remote({ version: 4 })];
    nowMs += 60_000;
    await source.resolve("roselin");
    await vi.waitFor(() => expect(overrideLogs()).toHaveLength(2));
    expect(overrideLogs()[1]![0]).toEqual({ agentId: "roselin", version: 4 });
  });

  it("rebuilds DB overlays after an unrelated YAML profile apply", async () => {
    const files = await fixture();
    const yaml = await readFile(files.agentsConfigPath, "utf8");
    await writeFile(files.agentsConfigPath, `${yaml}  - id: codex-default\n    name: Codex\n    backend: codex\n    workspace_dir: /tmp/codex\n`, "utf8");
    const agentRegistry = new AgentRegistry(readAgentsConfig(files.agentsConfigPath).agents);
    const source = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [remote()] }),
      agentRegistry,
    });
    await source.initialize();

    const service = new AgentConfigService({
      configPath: files.agentsConfigPath,
      agentRegistry,
      profileSource: source,
      isDbIdentityOwnedProfile: source.isDbIdentityOwnedProfile.bind(source),
    });
    await service.replaceProfile({
      id: "codex-default",
      name: "Codex Updated",
      backend: "codex",
      workspace_dir: "/tmp/codex",
    });

    expect(agentRegistry.get("roselin")).toMatchObject({
      name: "DB Roselin",
      default_preset: "db-preset",
      aliases: [{ id: "db-alias" }],
    });
    expect(agentRegistry.get("codex-default")?.name).toBe("Codex Updated");
  });

  it("updates the shared registry so resumed sessions keep the DB overlay", async () => {
    const files = await fixture();
    const agentRegistry = new AgentRegistry(readAgentsConfig(files.agentsConfigPath).agents);
    const sourceOptions = {
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [remote()] }),
      agentRegistry,
    } as ConstructorParameters<typeof AgentProfileSource>[0] & { agentRegistry: AgentRegistry };
    const source = new AgentProfileSource(sourceOptions);

    await source.initialize();

    expect(agentRegistry.get("roselin")).toMatchObject({
      name: "DB Roselin",
      default_preset: "db-preset",
    });
  });

  it("preserves YAML behavior exactly when the DB runtime list is empty", async () => {
    const files = await fixture();
    const source = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [] }),
    });

    const resolved = await source.resolve("yaml-alias");

    expect(resolved?.profile).toMatchObject({
      id: "roselin",
      name: "YAML Roselin",
      workspace_dir: "/tmp/roselin",
      default_preset: "yaml-preset",
    });
    expect(resolved?.source).toBe("yaml");
    expect(source.state()).toMatchObject({ stale: false, counts: { db: 0, yaml: 1 } });
  });

  it("overlays only DB-owned fields and retains YAML execution fields", async () => {
    const files = await fixture();
    const source = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [remote()] }),
    });

    const resolved = await source.resolve("db-alias");

    expect(resolved).toMatchObject({ source: "db", stale: false, hasPortrait: true });
    expect(resolved?.profile).toMatchObject({
      id: "roselin",
      name: "DB Roselin",
      backend: "codex",
      workspace_dir: "/tmp/roselin",
      default_preset: "db-preset",
      aliases: [{ id: "db-alias" }],
    });
  });

  it("preserves DB atom_contexts applies_when for compiler evaluation", async () => {
    const files = await fixture();
    const source = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [remote({
        atom_contexts: [{
          node_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          depth: 2,
          mode: "titles",
          applies_when: { source: ["agent"], future_field: ["future-value"] },
        }],
      })] }),
    });

    const resolved = await source.resolve("roselin");

    expect(resolved?.profile.atom_contexts?.[0]?.applies_when).toEqual({
      source: ["agent"],
      future_field: ["future-value"],
    });
  });

  it("uses an atomic last-known-good overlay and marks it stale on outage", async () => {
    const files = await fixture();
    const online = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [remote()] }),
    });
    await online.resolve("roselin");
    expect(JSON.parse(await readFile(files.cachePath, "utf8"))).toMatchObject({ schema_version: 1 });

    const offline = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => { throw new Error("orch down"); },
    });
    const resolved = await offline.resolve("roselin");

    expect(resolved?.profile.name).toBe("DB Roselin");
    expect(offline.state()).toMatchObject({ stale: true, lastError: "orch down" });
  });

  it("falls back to YAML and stale=true when the cache is corrupt", async () => {
    const files = await fixture();
    await mkdir(dirname(files.cachePath), { recursive: true });
    await writeFile(files.cachePath, "not-json", "utf8");
    const source = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => { throw new Error("orch down"); },
    });

    expect((await source.resolve("roselin"))?.profile.name).toBe("YAML Roselin");
    expect(source.state().stale).toBe(true);
  });

  it("bounds the orchestrator read so an outage cannot block last-known-good startup", async () => {
    const files = await fixture();
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return new Response(JSON.stringify({ profiles: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const source = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      fetchTimeoutMs: 25,
      logger,
    });

    await source.initialize();

    expect(fetchMock).toHaveBeenCalledWith(
      "http://orch/api/agent-profiles/runtime",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("keeps a fresh DB overlay when only cache persistence fails", async () => {
    const files = await fixture();
    const blockedParent = join(dirname(files.cachePath), "blocked");
    await mkdir(dirname(files.cachePath), { recursive: true });
    await writeFile(blockedParent, "not a directory", "utf8");
    const source = new AgentProfileSource({
      ...files,
      cachePath: join(blockedParent, "profiles.json"),
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [remote()] }),
    });

    const resolved = await source.resolve("roselin");

    expect(resolved).toMatchObject({ source: "db", stale: false });
    expect(resolved?.profile.name).toBe("DB Roselin");
  });

  it("promotes only executable merged profiles into the last-known-good cache", async () => {
    const files = await fixture();
    const online = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [remote()] }),
    });
    await online.resolve("roselin");

    const invalid = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({
        profiles: [remote({
          name: "Poisoned DB Roselin",
          atom_contexts: [{ node_id: "not-a-uuid" }],
        })],
      }),
    });

    const resolved = await invalid.resolve("roselin");

    expect(resolved).toMatchObject({ source: "db", stale: true });
    expect(resolved?.profile.name).toBe("DB Roselin");
    expect(JSON.parse(await readFile(files.cachePath, "utf8")))
      .toMatchObject({ profiles: [{ name: "DB Roselin" }] });
  });
});

describe("AgentProfileSource tool restriction fields", () => {
  const yamlRestrictions = { allowed_tools: ["Read"], disallowed_tools: ["Bash"], claude_permission_mode: "plan" };

  async function restrictedFixture() {
    const files = await fixture();
    const yaml = await readFile(files.agentsConfigPath, "utf8");
    await writeFile(files.agentsConfigPath, `${yaml}    allowed_tools: [Read]\n    disallowed_tools: [Bash]\n    claude_permission_mode: plan\n`, "utf8");
    return { ...files, runtimeUrl: "http://orch/api/agent-profiles/runtime", logger };
  }

  it.each([
    [{ allowed_tools: null, disallowed_tools: null, claude_permission_mode: null }, yamlRestrictions],
    [{ allowed_tools: [], disallowed_tools: [], claude_permission_mode: null }, { allowed_tools: [], disallowed_tools: [], claude_permission_mode: "plan" }],
    [{ allowed_tools: null, disallowed_tools: ["Write"], claude_permission_mode: "dontAsk" }, { allowed_tools: ["Read"], disallowed_tools: ["Write"], claude_permission_mode: "dontAsk" }],
    [{}, yamlRestrictions],
  ])("merges central %o per field over YAML", async (central, expected) => {
    const options = await restrictedFixture();
    const source = new AgentProfileSource({ ...options, fetchRuntime: async () => ({ profiles: [remote(central)] }) });

    const resolved = await source.resolve("roselin");

    expect(resolved).toMatchObject({ source: "db", stale: false });
    expect(resolved?.profile).toMatchObject(expected);
  });

  it("reads central values and an old cache without the fields from disk", async () => {
    const options = await restrictedFixture();
    const offline = () => new AgentProfileSource({
      ...options,
      fetchRuntime: async () => { throw new Error("orch down"); },
    });
    await mkdir(dirname(options.cachePath), { recursive: true });
    const writeCacheFile = (profile: unknown) => writeFile(options.cachePath, JSON.stringify({
      schema_version: 1, fetched_at: "2026-08-07T00:00:00.000Z", profiles: [profile],
    }), "utf8");

    await writeCacheFile(remote());
    const old = await offline().resolve("roselin");
    expect(old).toMatchObject({ source: "db", stale: true });
    expect(old?.profile).toMatchObject(yamlRestrictions);

    await writeCacheFile(remote({ allowed_tools: [] }));
    expect((await offline().resolve("roselin"))?.profile.allowed_tools).toEqual([]);
  });
});
