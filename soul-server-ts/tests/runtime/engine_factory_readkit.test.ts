import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { appendReadkitMcpServer, resolveReadkitRunnerEntry } from "../../src/readkit/mcp_config.js";
import * as readkitRg from "../../src/readkit/rg_path.js";
import { createEngineFactory } from "../../src/runtime/engine_factory.js";
import { makeTempDirSync } from "../helpers/temp_dir.js";

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("../../src/engine/claude_adapter.js", () => ({
  ClaudeEngineAdapter: class { constructor(options: unknown) { capture("claude", options); } },
}));
vi.mock("../../src/engine/codex_app_server/index.js", () => ({
  CodexAppServerEngineAdapter: class { constructor(options: unknown) { capture("codex", options); } },
}));
vi.mock("../../src/engine/antigravity/adapter.js", () => ({
  AntigravityEngineAdapter: class { constructor(options: unknown) { capture("antigravity", options); } },
}));
vi.mock("../../src/engine/opencode/adapter.js", () => ({
  OpenCodeEngineAdapter: class { constructor(options: unknown) { capture("opencode", options); } },
}));

const dirs: string[] = [];
const existing = { type: "stdio" as const, name: "other", command: "other" };

afterEach(() => {
  vi.restoreAllMocks();
  capture.mockClear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runEngine(backend: AgentProfile["backend"], options: { profile?: boolean; setting?: string; bundle?: boolean } = {}) {
  const root = makeTempDirSync("in-process-readkit-");
  dirs.push(root);
  const artifacts = join(root, "runner");
  const entry = join(artifacts, "runner_entry.js");
  if (options.bundle !== false) {
    mkdirSync(artifacts);
    writeFileSync(entry, "");
  }
  const factory = createEngineFactory({
    env: {
      CODEX_ADAPTER_MODE: "app-server", CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: 30_000,
      CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: 120_000, CODEX_DETACHED_RESULT_RETENTION_MS: 1_800_000,
      CLAUDE_SESSION_RUNTIME_V2_ENABLED: false, CLAUDE_ACCOUNT_POOL_ENABLED: false,
      CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: 60_000, CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: 1,
      MCP_INTERNAL_PORT: 4206, MCP_PATH: "/mcp", SOUL_RUNNER_STATE_DIR: root,
      SOUL_RUNNER_ARTIFACT_DIR: artifacts, SOUL_READKIT_MCP: options.setting,
    },
    logger: pino({ level: "silent" }), getModelCatalog: () => ({}) as never,
    codexProcessEnv: {}, antigravityProcessEnv: {}, buildClaudeProcessEnv: () => ({}),
    mcpConfigService: { resolveMcpProfile: () => options.profile === false ? null : { mcp_servers: [existing] } } as never,
  });
  factory({ id: "agent", name: "Agent", backend, workspace_dir: root } as AgentProfile);
  const [engine, config] = capture.mock.calls.at(-1)! as [string, { resolvedMcpServers?: unknown[] }];
  expect(engine).toBe(backend);
  return { entry, servers: config.resolvedMcpServers };
}

describe("in-process readkit", () => {
  it.each(["claude", "codex", "antigravity", "opencode"] as const)(
    "appends readkit to the %s engine profile", (backend) => {
      vi.spyOn(readkitRg, "hostReadkitRg").mockReturnValue("/host/bin/rg");
      const { entry, servers } = runEngine(backend);
      expect(servers).toEqual([existing, {
        type: "stdio", name: "readkit", command: process.execPath,
        args: [entry, "--readkit-mcp", "--rg", "/host/bin/rg"],
      }]);
    },
  );

  it("keeps no-profile, disabled, and missing-bundle sessions unchanged", () => {
    expect(runEngine("claude", { profile: false }).servers).toBeUndefined();
    expect(runEngine("claude", { setting: "off" }).servers).toEqual([existing]);
    expect(runEngine("claude", { bundle: false }).servers).toEqual([existing]);
  });

  it("preserves Windows runner and rg paths as arguments", () => {
    vi.spyOn(readkitRg, "hostReadkitRg").mockReturnValue("C:\\tools\\rg.exe");
    expect(appendReadkitMcpServer([existing], undefined, "C:\\soul\\runner\\runner_entry.js")).toEqual([
      existing, { type: "stdio", name: "readkit", command: process.execPath,
        args: ["C:\\soul\\runner\\runner_entry.js", "--readkit-mcp", "--rg", "C:\\tools\\rg.exe"] },
    ]);
  });

  it("finds runner build artifacts beside the host bundle or in the configured directory", () => {
    const root = makeTempDirSync("readkit-build-path-");
    dirs.push(root);
    const main = pathToFileURL(join(root, "dist", "main.js")).href;
    const source = pathToFileURL(join(root, "src", "runtime", "engine_factory.ts")).href;
    const entry = join(root, "dist", "runner", "runner_entry.js");
    expect(resolveReadkitRunnerEntry(undefined, main)).toBe(entry);
    expect(resolveReadkitRunnerEntry(undefined, source)).toBe(entry);
    expect(resolveReadkitRunnerEntry(join(root, "artifacts"), main))
      .toBe(join(root, "artifacts", "runner_entry.js"));
  });
});
