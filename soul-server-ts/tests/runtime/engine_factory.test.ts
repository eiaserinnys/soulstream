import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseModelCatalogYaml } from "@soulstream/model-catalog";
import pino from "pino";
import { describe, expect, it } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { McpConfigService } from "../../src/mcp_config_service.js";
import { createEngineFactory } from "../../src/runtime/engine_factory.js";

import { fakeCodex } from "../helpers/fake_codex_argv.js";
import { makeTempDirSync } from "../helpers/temp_dir.js";

const logger = pino({ level: "silent" });
const MODEL_CATALOG = parseModelCatalogYaml(readFileSync(
  fileURLToPath(new URL("../../../packages/model-catalog/data/model-catalog.yaml", import.meta.url)),
  "utf-8",
));
const getModelCatalog = () => MODEL_CATALOG;
const factoryEnv = {
  CODEX_ADAPTER_MODE: "sdk" as const,
  CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: 30_000,
  CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: 120_000,
  CODEX_DETACHED_RESULT_RETENTION_MS: 1_800_000,
  CLAUDE_SESSION_RUNTIME_V2_ENABLED: false,
  CLAUDE_ACCOUNT_POOL_ENABLED: false,
  CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: 300_000,
  CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: 16,
  MCP_INTERNAL_PORT: 4206,
  MCP_PATH: "/mcp",
  SOUL_RUNNER_STATE_DIR: "/tmp/soulstream-factory-state",
};

describe("createEngineFactory", () => {
  it("creates different agent engines in one shared workspace without an ownership marker", () => {
    const workspaceDir = makeTempDirSync("shared-agent-workspace-");
    const factory = createEngineFactory({
      env: factoryEnv,
      logger,
      getModelCatalog,
      codexProcessEnv: {},
      antigravityProcessEnv: {},
      buildClaudeProcessEnv: () => ({}),
      mcpConfigService: new McpConfigService({
        agentsConfigPath: join(workspaceDir, "agents.yaml"),
      }),
    });
    const profiles: AgentProfile[] = [
      {
        id: "roselin_codex",
        name: "로젤린 (Codex)",
        backend: "codex",
        model: "gpt-5.6-sol",
        workspace_dir: workspaceDir,
      },
      {
        id: "roselin_kimi",
        name: "로젤린 (Kimi)",
        backend: "claude",
        model: "kimi-for-coding",
        workspace_dir: workspaceDir,
      },
    ];

    try {
      const engines = profiles.map((profile) => factory(profile));

      expect(engines.map((engine) => engine.backendId)).toEqual(["codex", "claude"]);
      expect(engines.every((engine) => engine.workspaceDir === workspaceDir)).toBe(true);
      expect(existsSync(join(workspaceDir, ".local", ".agent_marker"))).toBe(false);
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it("uses a preset backend override without mutating the agent profile", () => {
    const workspaceDir = makeTempDirSync("preset-backend-workspace-");
    const factory = createEngineFactory({
      env: factoryEnv,
      logger,
      getModelCatalog,
      codexProcessEnv: {},
      antigravityProcessEnv: {},
      buildClaudeProcessEnv: () => ({}),
      mcpConfigService: new McpConfigService({
        agentsConfigPath: join(workspaceDir, "agents.yaml"),
      }),
    });
    const profile: AgentProfile = {
      id: "roselin",
      name: "로젤린",
      backend: "codex",
      workspace_dir: workspaceDir,
    };

    try {
      const engine = factory(profile, "claude");

      expect(engine.backendId).toBe("claude");
      expect(profile.backend).toBe("codex");
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  it("injects the host Claude account service into the in-process engine", () => {
    const workspaceDir = makeTempDirSync("claude-account-pool-engine-");
    const claudeAccountTurnPort = {
      select: () => Promise.resolve({
        pool_exhausted: true as const,
        available_count: 0 as const,
        earliest_available_at: null,
      }),
      reject: () => Promise.resolve(),
      reportAuthFailure: () => Promise.resolve(),
      release: () => Promise.resolve(),
    };
    const factory = createEngineFactory({
      env: { ...factoryEnv, CLAUDE_ACCOUNT_POOL_ENABLED: true },
      logger,
      getModelCatalog,
      codexProcessEnv: {},
      antigravityProcessEnv: {},
      buildClaudeProcessEnv: () => ({}),
      claudeAccountTurnPort,
      mcpConfigService: new McpConfigService({
        agentsConfigPath: join(workspaceDir, "agents.yaml"),
      }),
    });
    const engine = factory({
      id: "pool-agent",
      name: "Pool Agent",
      backend: "claude",
      model: "claude-sonnet-4.5",
      workspace_dir: workspaceDir,
    } as AgentProfile) as unknown as {
      claudeAccountTurnPort: unknown;
      trackChildExit: boolean;
    };

    expect(engine.claudeAccountTurnPort).toBe(claudeAccountTurnPort);
    expect(engine.trackChildExit).toBe(true);
  });

  it("attaches the shell hook to a Claude profile that a preset runs on Codex app-server", async () => {
    const workspaceDir = makeTempDirSync("codex-hook-factory-");
    const codex = fakeCodex();
    const factory = createEngineFactory({
      env: {
        ...factoryEnv,
        CODEX_ADAPTER_MODE: "app-server",
        SOUL_RUNNER_STATE_DIR: makeTempDirSync("codex-hook-state-"),
      },
      logger,
      getModelCatalog,
      codexCliPath: { path: codex.path, source: "CODEX_CLI_PATH" },
      codexProcessEnv: { PATH: process.env.PATH },
      antigravityProcessEnv: {},
      buildClaudeProcessEnv: () => ({}),
      mcpConfigService: new McpConfigService({
        agentsConfigPath: join(workspaceDir, "agents.yaml"),
      }),
    });
    const engine = factory({
      id: "seosoyoung-lite",
      name: "Lite",
      backend: "claude",
      workspace_dir: workspaceDir,
      disallowed_tools: ["Bash(gh pr merge:*)"],
    }, "codex", "session-hook");

    try {
      expect(await codex.runHook("gh pr merge 1")).toContain('"permissionDecision":"deny"');
      expect(await codex.runHook("gh pr view 1")).toBe("");
    } finally {
      await engine.close?.();
    }
  });

  it("fails explicitly when a Codex MCP profile is used with the legacy SDK adapter", () => {
    const workspaceDir = makeTempDirSync("codex-mcp-profile-");
    writeFileSync(
      join(workspaceDir, "mcp-profiles.yaml"),
      ["profiles:", "  - id: full", ""].join("\n"),
      "utf-8",
    );
    const factory = createEngineFactory({
      env: factoryEnv,
      logger,
      getModelCatalog,
      codexProcessEnv: {},
      antigravityProcessEnv: {},
      buildClaudeProcessEnv: () => ({}),
      mcpConfigService: new McpConfigService({
        agentsConfigPath: join(workspaceDir, "agents.yaml"),
      }),
    });
    const profile: AgentProfile = {
      id: "roselin_codex",
      name: "로젤린 (Codex)",
      backend: "codex",
      model: "gpt-5.6-sol",
      workspace_dir: workspaceDir,
      mcp_profile: "full",
    };

    try {
      expect(() => factory(profile)).toThrow(
        /mcp_profile requires CODEX_ADAPTER_MODE=app-server/,
      );
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });
});
