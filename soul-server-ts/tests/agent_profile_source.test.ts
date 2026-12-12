import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentRegistry } from "../src/agent_registry.js";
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
  await writeFile(agentsConfigPath, `agents:\n  - id: agent-q\n    name: YAML Rowan\n    backend: codex\n    workspace_dir: /tmp/agent-q\n    default_preset: yaml-preset\n    aliases:\n      - yaml-alias\n    atom_contexts:\n      - node_id: 11111111-2222-3333-4444-555555555555\n        depth: 1\n`, "utf8");
  return { agentsConfigPath, cachePath };
}

function remote(overrides: Record<string, unknown> = {}) {
  return {
    backend: "codex",
    node_binding: { workspace_dir: "/virtual/agent-q" },
    agent_id: "agent-q",
    name: "DB Rowan",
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
    expect((await source.resolveForNewSession("agent-q", 30_000))?.profile.name).toBe("DB Rowan");
    expect(fetch).not.toHaveBeenCalled();
    expect(Date.now() - start).toBe(0);
  });

  it("T4 fetches the central profile when only the authentication header is missing", async () => {
    const files = await fixture();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ profiles: [remote()] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const source = new AgentProfileSource({ ...files, runtimeUrl: "http://orch/api/agent-profiles/runtime", headers: { "x-soulstream-node-id": "node" }, logger });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const result = await source.resolveForNewSession("agent-q", 30_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result?.profile.name).toBe("DB Rowan");
  });

  it("T5 returns the first successful fresh response without a timer delay", async () => {
    const files = await fixture();
    const fetchRuntime = vi.fn(async () => ({ profiles: [remote()] }));
    const source = new AgentProfileSource({ ...files, runtimeUrl: "http://orch/runtime", logger, fetchRuntime });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const start = Date.now();
    const result = await source.resolveForNewSession("agent-q", 15_000);
    expect(result?.profile.name).toBe("DB Rowan");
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

    await source.resolve("agent-q");
    await source.resolve("agent-q");
    expect(fetchRuntime).toHaveBeenCalledTimes(1);

    nowMs += 60_000;
    await source.resolve("agent-q");
    await vi.waitFor(() => expect(fetchRuntime).toHaveBeenCalledTimes(2));
  });

  it("updates the shared registry so resumed sessions keep the DB overlay", async () => {
    const files = await fixture();
    const agentRegistry = new AgentRegistry([]);
    const sourceOptions = {
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [remote()] }),
      agentRegistry,
    } as ConstructorParameters<typeof AgentProfileSource>[0] & { agentRegistry: AgentRegistry };
    const source = new AgentProfileSource(sourceOptions);

    await source.initialize();

    expect(agentRegistry.get("agent-q")).toMatchObject({
      name: "DB Rowan",
      default_preset: "db-preset",
    });
  });

  it("uses only central profiles even when local YAML exists", async () => {
    const files = await fixture();
    const source = new AgentProfileSource({ ...files, runtimeUrl: "http://orch/runtime", logger,
      fetchRuntime: async () => ({ profiles: [remote()] }) });
    expect((await source.resolve("agent-q"))?.profile).toMatchObject({ name: "DB Rowan", backend: "codex", workspace_dir: "/virtual/agent-q" });
    expect(await source.resolve("yaml-alias")).toBeUndefined();
    expect(source.state()).toMatchObject({ stale: false, counts: { db: 1 } });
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

    const resolved = await source.resolve("agent-q");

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
    await online.resolve("agent-q");
    expect(JSON.parse(await readFile(files.cachePath, "utf8"))).toMatchObject({ schema_version: 1 });

    const offline = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => { throw new Error("orch down"); },
    });
    const resolved = await offline.resolve("agent-q");

    expect(resolved?.profile.name).toBe("DB Rowan");
    expect(offline.state()).toMatchObject({ stale: true, lastError: "orch down" });
  });

  it("returns no profile and stale=true when the cache is corrupt", async () => {
    const files = await fixture();
    await mkdir(dirname(files.cachePath), { recursive: true });
    await writeFile(files.cachePath, "not-json", "utf8");
    const source = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => { throw new Error("orch down"); },
    });

    expect(await source.resolve("agent-q")).toBeUndefined();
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

    const resolved = await source.resolve("agent-q");

    expect(resolved).toMatchObject({ source: "db", stale: false });
    expect(resolved?.profile.name).toBe("DB Rowan");
  });

  it("promotes only executable merged profiles into the last-known-good cache", async () => {
    const files = await fixture();
    const online = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({ profiles: [remote()] }),
    });
    await online.resolve("agent-q");

    const invalid = new AgentProfileSource({
      ...files,
      runtimeUrl: "http://orch/api/agent-profiles/runtime",
      logger,
      fetchRuntime: async () => ({
        profiles: [remote({
          name: "Poisoned DB Rowan",
          atom_contexts: [{ node_id: "not-a-uuid" }],
        })],
      }),
    });

    const resolved = await invalid.resolve("agent-q");

    expect(resolved).toMatchObject({ source: "db", stale: true });
    expect(resolved?.profile.name).toBe("DB Rowan");
    expect(JSON.parse(await readFile(files.cachePath, "utf8")))
      .toMatchObject({ profiles: [{ name: "DB Rowan" }] });
  });
});

describe("AgentProfileSource tool restriction fields", () => {
  it.each([
    [{ allowed_tools: null, disallowed_tools: null, claude_permission_mode: null }, {}],
    [{ allowed_tools: [], disallowed_tools: [], claude_permission_mode: null }, { allowed_tools: [], disallowed_tools: [] }],
    [{ allowed_tools: ["Read"], disallowed_tools: ["Write"], claude_permission_mode: "dontAsk" }, { allowed_tools: ["Read"], disallowed_tools: ["Write"], claude_permission_mode: "dontAsk" }],
  ])("uses central restrictions %o", async (central, expected) => {
    const files = await fixture();
    const source = new AgentProfileSource({ ...files, runtimeUrl: "http://orch/runtime", logger,
      fetchRuntime: async () => ({ profiles: [remote(central)] }) });
    expect((await source.resolve("agent-q"))?.profile).toMatchObject(expected);
  });
  it.each([
    [{ always_load_tools: null }, {}],
    [{ always_load_tools: [] }, { always_load_tools: [] }],
    [{ always_load_tools: ["mcp__soulstream__load_skill"] }, { always_load_tools: ["mcp__soulstream__load_skill"] }],
  ])("uses central always_load_tools %o", async (central, expected) => {
    const files = await fixture();
    const source = new AgentProfileSource({ ...files, runtimeUrl: "http://orch/runtime", logger,
      fetchRuntime: async () => ({ profiles: [remote(central)] }) });
    const profile = (await source.resolve("agent-q"))?.profile;
    expect(profile).toMatchObject(expected);
    if (central.always_load_tools === null) expect(profile).not.toHaveProperty("always_load_tools");
  });
  it("uses restrictions from the cached central profile when offline", async () => {
    const files = await fixture();
    await mkdir(dirname(files.cachePath), { recursive: true });
    await writeFile(files.cachePath, JSON.stringify({ schema_version: 1, fetched_at: "2000-01-01T00:00:00Z",
      profiles: [remote({ allowed_tools: [], disallowed_tools: ["Write"] })] }));
    const source = new AgentProfileSource({ ...files, runtimeUrl: "http://orch/runtime", logger,
      fetchRuntime: async () => { throw new Error("offline"); } });
    expect((await source.resolve("agent-q"))?.profile).toMatchObject({ allowed_tools: [], disallowed_tools: ["Write"] });
  });
});
