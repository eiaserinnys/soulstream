
import pino from "pino";
import { expect, it } from "vitest";
import { AgentBackendSchema } from "@soulstream/model-catalog";
import { sampleModelCatalog, sampleModelCatalogStore } from "../../helpers/model_catalog.js";
import { ModelCatalog, nodeEffortCapabilities } from "../../../src/model_catalog.js";
import { createEngineFactory } from "../../../src/runtime/engine_factory.js";
import { createRunnerChildEngine } from "../../../src/runner/runner_child_engine_factory.js";
import { parseRunnerChildConfig } from "../../../src/runner/runner_child_config.js";
import { runnerProcessPaths } from "../../../src/runner/runner_process_paths.js";
import { McpConfigService } from "../../../src/mcp_config_service.js";
import { join } from "node:path";
import { makeTempDirSync } from "../../helpers/temp_dir.js";

it("uses the shared backend schema at catalog, frame and child-config boundaries", () => {
  expect(AgentBackendSchema.parse("antigravity")).toBe("antigravity");
  expect(AgentBackendSchema.parse("opencode")).toBe("opencode");
});
const MODEL_CATALOG = sampleModelCatalog();

it("advertises configured efforts and the Antigravity usage provider", () => {
  const catalog = new ModelCatalog(sampleModelCatalogStore());
  expect(catalog.list().find((p) => p.id === "preset-d")).toMatchObject({ backend: "antigravity", model: "antigravity-model-d", default_effort: "high", supported_efforts: ["low", "medium", "high"] });
  expect(catalog.advertise().find((p) => p.id === "preset-d")?.usage_provider).toBe("antigravity");
  expect(nodeEffortCapabilities("sdk").antigravity).toEqual(["low", "medium", "high", "xhigh", "max"]);
});
it("creates Antigravity through both factories without checking or spawning an installed CLI", () => {
  const workspaceDir=makeTempDirSync("agy-factories-");
  const stateDirectory=join(workspaceDir,"state");
  const agent={ id:"test",name:"시험",backend:"claude" as const,workspace_dir:workspaceDir };
  const logger=pino({level:"silent"});
  const factory=createEngineFactory({env:{CODEX_ADAPTER_MODE:"sdk",CODEX_APP_SERVER_REQUEST_TIMEOUT_MS:30000,CODEX_APP_SERVER_STARTUP_TIMEOUT_MS:120000,CODEX_DETACHED_RESULT_RETENTION_MS:1800000,CLAUDE_SESSION_RUNTIME_V2_ENABLED:false,CLAUDE_ACCOUNT_POOL_ENABLED:false,CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS:60000,CLAUDE_SESSION_RUNTIME_MAX_ENTRIES:1,MCP_INTERNAL_PORT:4206,MCP_PATH:"/mcp",SOUL_RUNNER_STATE_DIR:stateDirectory},logger,codexProcessEnv:{},antigravityProcessEnv:{},buildClaudeProcessEnv:()=>({}),mcpConfigService:new McpConfigService({agentsConfigPath:join(workspaceDir,"agents.yaml")}),
    getModelCatalog:()=>MODEL_CATALOG,
  });
  expect(factory(agent,"antigravity").backendId).toBe("antigravity");
  const config=parseRunnerChildConfig({schemaVersion:1,sessionId:"test",backend:"antigravity",agent,paths:runnerProcessPaths(stateDirectory,"test"),codeSha:"test",snapshotPath:workspaceDir,codexAdapterMode:"sdk",antigravityCliPath:"/test/agy",claudeRuntimeV2Enabled:false,claudeRuntimeIdleTtlMs:60000,claudeRuntimeMaxEntries:1,claudeRuntimeTurnTimeoutMs:60000,internalMcpUrl:"http://127.0.0.1:4206/mcp",codexHome:null,rolloutRoot:null});
  expect(config.antigravityCliPath).toBe("/test/agy");
  expect(createRunnerChildEngine(config,{} as never,logger).backendId).toBe("antigravity");
  expect(()=>createRunnerChildEngine({...config,backend:"unknown" as never},{} as never,logger)).toThrow(/Unsupported backend/);
});

it("creates OpenCode through host and child factories and preserves its CLI path", () => {
  const workspaceDir = makeTempDirSync("opencode-factories-");
  const stateDirectory = join(workspaceDir, "state");
  const agent = { id: "test", name: "시험", backend: "claude" as const, workspace_dir: workspaceDir };
  const logger = pino({ level: "silent" });
  const factory = createEngineFactory({
    env: {
      CODEX_ADAPTER_MODE: "sdk",
      CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: 30_000,
      CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: 120_000,
      CODEX_DETACHED_RESULT_RETENTION_MS: 1_800_000,
      CLAUDE_SESSION_RUNTIME_V2_ENABLED: false,
      CLAUDE_ACCOUNT_POOL_ENABLED: false,
      CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: 60_000,
      CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: 1,
      MCP_INTERNAL_PORT: 4206,
      MCP_PATH: "/mcp",
      SOUL_RUNNER_STATE_DIR: stateDirectory,
      OPENCODE_CLI_PATH: "/test/opencode",
    },
    logger,
    codexProcessEnv: {},
    antigravityProcessEnv: {},
    buildClaudeProcessEnv: () => ({}),
    mcpConfigService: new McpConfigService({ agentsConfigPath: join(workspaceDir, "agents.yaml") }),
    getModelCatalog: () => MODEL_CATALOG,
  });
  expect(factory(agent, "opencode").backendId).toBe("opencode");

  const config = parseRunnerChildConfig({
    schemaVersion: 1,
    sessionId: "test",
    backend: "opencode",
    agent,
    paths: runnerProcessPaths(stateDirectory, "test"),
    codeSha: "test",
    snapshotPath: workspaceDir,
    codexAdapterMode: "sdk",
    opencodeCliPath: "/test/opencode",
    claudeRuntimeV2Enabled: false,
    claudeRuntimeIdleTtlMs: 60_000,
    claudeRuntimeMaxEntries: 1,
    claudeRuntimeTurnTimeoutMs: 60_000,
    internalMcpUrl: "http://127.0.0.1:4206/mcp",
    codexHome: null,
    rolloutRoot: null,
  });
  expect(config.opencodeCliPath).toBe("/test/opencode");
  expect(createRunnerChildEngine(config, {} as never, logger).backendId).toBe("opencode");
});
