import { isPortableMcpNode, resolveMcpCentralModePath } from "./mcp_central/state.js";
import dotenv from "dotenv";
import { ZodError } from "zod";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadAgentRegistry } from "./agent_registry.js";
import { AgentProfileSource } from "./agent_profile_source.js";
import { startNodeModelDiscovery } from "./model_discovery/node_discovery.js";
import { DiscoveredModelStore } from "./model_discovery/store.js";
import { ModelCatalogCentralSource } from "./model_catalog_central_source.js";
import { parseEnv } from "./config.js";
import { resolveAntigravityCliPath, resolveCodexCliPath } from "@soulstream/executable-path";
import { createLogger } from "./logger.js";
import { McpConfigService } from "./mcp_config_service.js";
import {
  ModelCatalog,
  assertCatalogDefaultsDeliverable,
  nodeEffortCapabilities,
} from "./model_catalog.js";
import { parseModelCatalogGroups } from "@soulstream/model-catalog";
import {
  openModelCatalogFile,
  type ModelCatalogFileStore,
} from "@soulstream/model-catalog/file-loader";
import { composeWorkerRuntime } from "./runtime/worker_composition.js";
import { configureWorkerClaudeExecutable, startWorkerRuntime } from "./runtime/worker_startup.js";
import { startNodeStallMonitor } from "./runtime/node_stall_monitor.js";
import { installProcessErrorHandlers } from "./runtime/process_error_handlers.js";
import { assertRunnerNodeRuntime } from "./runner/runner_node_runtime_preflight.js";
import { startInternalMcpServer, startServer } from "./server.js";
import { buildOrchProxyConfig } from "./mcp/orch_proxy.js";
import { ReleaseActivationState } from "./release/release_activation_state.js";
import {
  loadAndVerifyReleaseManifest,
  modelCatalogPathForStartup,
} from "./release/release_runtime.js";

// Haniel cwd는 ./services/soulstream — install.configs.soul-server-ts-env path와 정합.
// legacy `.env`와 분리하여 SOULSTREAM_NODE_ID 충돌을 막는다.
const DOTENV_PATH = ".env.soul-server-ts";
const dotenvResult = dotenv.config({ path: DOTENV_PATH, override: true });
if (dotenvResult.error) {
  console.warn(
    `[soul-server-ts] dotenv: "${DOTENV_PATH}" not loaded from cwd=${process.cwd()}: ${dotenvResult.error.message}`,
  );
}
// Release env identity is bound to this declared document, never to the surrounding
// process env: the release is built in a clean environment whose PATH/HOME/credentials
// differ from the live service, so an ambient digest can never match at startup.
const declaredDeploymentEnv = dotenvResult.parsed ?? {};

async function main(): Promise<void> {
  let env;
  try {
    env = parseEnv(process.env);
  } catch (err) {
    if (err instanceof ZodError) {
      console.error("Environment validation failed:");
      for (const issue of err.issues) {
        console.error(`  - ${issue.path.join(".")}: ${issue.message}`);
      }
    } else {
      console.error("Environment parse threw:", err);
    }
    process.exit(1);
  }

  await assertRunnerNodeRuntime({
    runnerProcessEnabled: env.SOUL_RUNNER_PROCESS_ENABLED,
    nodeVersion: process.versions.node,
  });

  const logger = createLogger(env.LOG_LEVEL);
  installProcessErrorHandlers({ component: "soul-server", logger });
  const nodeStallMonitor = startNodeStallMonitor({ logger });

  const hostBundleDirectory = dirname(fileURLToPath(import.meta.url));
  const releaseManifest = await loadAndVerifyReleaseManifest({
    manifestPath: join(hostBundleDirectory, "release-manifest.json"),
    hostBundleDirectory,
    runnerArtifactDirectory:
      env.SOUL_RUNNER_ARTIFACT_DIR ?? join(hostBundleDirectory, "runner"),
    env,
    declaredEnv: declaredDeploymentEnv,
  });
  const releaseActivationState = new ReleaseActivationState(releaseManifest);
  const isPortableNode = isPortableMcpNode(process.env, releaseManifest);

  // Portable bind records the catalogue absolute path it was bound with; a
  // repository checkout derives it from the entry module location.
  const modelCatalogSourcePath = modelCatalogPathForStartup(releaseManifest, import.meta.url);
  const nodeDataDirectory = dirname(resolve(env.AGENT_PROFILE_CACHE_PATH));
  const modelCatalogPath = join(nodeDataDirectory, "model-catalog.json");
  const discoveredModels = new DiscoveredModelStore(join(nodeDataDirectory, "discovered-models.json"), logger);
  const orchProxyConfig = buildOrchProxyConfig(env);
  const effortCapabilities = nodeEffortCapabilities(env.CODEX_ADAPTER_MODE);
  const modelCatalogSource = new ModelCatalogCentralSource({
    sourcePath: modelCatalogSourcePath, effectivePath: modelCatalogPath,
    runtimeUrl: `${orchProxyConfig.baseUrl}/api/model-catalog/runtime`, headers: orchProxyConfig.headers,
    enabledGroups: env.MODEL_CATALOG_GROUPS, effortCapabilities, logger,
    discovered: () => discoveredModels.models(),
  });
  discoveredModels.subscribe(() => modelCatalogSource.applyDiscovered());
  let modelCatalogStore: ModelCatalogFileStore;
  let modelCatalog: ModelCatalog;
  try {
    await discoveredModels.load();
    await modelCatalogSource.initialize();
    modelCatalogStore = openModelCatalogFile({
      path: modelCatalogPath,
      logger,
      validate: (catalog) => assertCatalogDefaultsDeliverable(catalog, effortCapabilities),
    });
    modelCatalog = new ModelCatalog(modelCatalogStore, {
      logger,
      effortCapabilities,
      enabledBackends: env.SOULSTREAM_BACKENDS,
      enabledGroups: parseModelCatalogGroups(
        env.MODEL_CATALOG_GROUPS,
        modelCatalogStore.snapshot(),
      ),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `Failed to load model catalog from "${modelCatalogPath}": ${message}`,
    );
    process.exit(1);
  }
  const mcpConfigService = new McpConfigService({
    agentsConfigPath: env.AGENTS_CONFIG_PATH,
    isPortableNode,
    processEnv: process.env,
    modePath: resolveMcpCentralModePath(env),
  });
  let agentRegistry;
  try {
    agentRegistry = loadAgentRegistry(env.AGENTS_CONFIG_PATH, {
      profileResolver: (profiles) => mcpConfigService.resolveProfilesIsolated(profiles, logger),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Failed to load agent registry from "${env.AGENTS_CONFIG_PATH}": ${message}`);
    console.error(
      "Hint: AGENTS_CONFIG_PATH env or Haniel install.configs.soul-server-ts-env may be missing.",
    );
    process.exit(1);
  }
  for (const profile of agentRegistry.list()) {
    if (profile.model) {
      logger.warn(
        { agentId: profile.id },
        "agent.model is deprecated; move the model to model-catalog.yaml and use default_preset",
      );
    }
    if (!profile.default_preset) {
      logger.warn(
        { agentId: profile.id, backend: profile.backend },
        "agent.backend still selects the default model path; configure default_preset",
      );
    }
  }
  const agentProfileSource = new AgentProfileSource({
    agentsConfigPath: env.AGENTS_CONFIG_PATH,
    cachePath: env.AGENT_PROFILE_CACHE_PATH,
    runtimeUrl: `${orchProxyConfig.baseUrl}/api/agent-profiles/runtime`,
    headers: orchProxyConfig.headers,
    logger,
    profileResolver: (profiles) =>
      profiles.map((profile) => mcpConfigService.resolveAgentProfile(profile)),
    agentRegistry,
  });
  await agentProfileSource.initialize();

  logger.info(
    {
      nodeId: env.SOULSTREAM_NODE_ID,
      upstreamUrl: env.SOULSTREAM_UPSTREAM_URL,
      environment: env.ENVIRONMENT,
      host: env.HOST,
      port: env.PORT,
      agentsConfigPath: env.AGENTS_CONFIG_PATH,
      agentCount: agentRegistry.list().length,
      claudeAuthTokenPathConfigured: Boolean(env.CLAUDE_AUTH_TOKEN_PATH),
      claudeAccountPoolEnabled: env.CLAUDE_ACCOUNT_POOL_ENABLED,
      claudeAccountsDir: env.CLAUDE_ACCOUNTS_DIR,
      claudeSessionRuntimeV2Enabled: env.CLAUDE_SESSION_RUNTIME_V2_ENABLED,
    },
    "soul-server-ts starting (orchestrator-hosted persistence)",
  );

  const configuredBackends = new Set(env.SOULSTREAM_BACKENDS);
  const hasClaudeBackend = configuredBackends.has("claude");
  const hasCodexBackend = configuredBackends.has("codex");
  if (configuredBackends.has("opencode") && (
    agentRegistry.supportedBackends().includes("opencode")
    || modelCatalog.list().some((preset) => preset.backend === "opencode")
  )) {
    if (env.OPENCODE_CLI_PATH) {
      logger.info("OpenCode CLI path configured");
    } else {
      logger.warn("OPENCODE_CLI_PATH is unset; OpenCode turns will fail explicitly");
    }
  }
  if (
    agentRegistry.supportedBackends().includes("claude") &&
    !env.CLAUDE_ACCOUNT_POOL_ENABLED &&
    !env.CLAUDE_AUTH_TOKEN_PATH
  ) {
    console.error(
      "CLAUDE_AUTH_TOKEN_PATH is required when agents.yaml contains a Claude backend agent.",
    );
    console.error(
      "TS Claude auth storage must be explicit; Python .env and ~/.claude are not shared.",
    );
    process.exit(1);
  }
  const claudeExecutablePath = configureWorkerClaudeExecutable(env.SOULSTREAM_BACKENDS, process.env, process.platform, logger);
  if (hasClaudeBackend) {
    logger.info(
      { path: claudeExecutablePath },
      "Claude Code executable path resolved",
    );
  }
  const codexCliPath = hasCodexBackend ? resolveCodexCliPath(env.CODEX_CLI_PATH, process.env) : undefined;
  if (hasCodexBackend) {
    if (codexCliPath) {
      logger.info(
        { source: codexCliPath.source, path: codexCliPath.path },
        "Codex CLI path resolved",
      );
    } else {
      logger.warn(
        "Codex CLI path not resolved from CODEX_CLI_PATH, PATH, or HOME. SDK mode will use the bundled binary; app-server mode will fall back to spawning \"codex\" from PATH.",
      );
    }
  }

  const antigravityCliPath = configuredBackends.has("antigravity") ? resolveAntigravityCliPath(null, process.env) : undefined;
  if (configuredBackends.has("antigravity")) {
    if (antigravityCliPath) {
      logger.info({ source: antigravityCliPath.source, path: antigravityCliPath.path }, "Antigravity CLI path resolved");
    } else {
      logger.warn("Antigravity CLI not found via AGY_CLI_PATH, PATH, or HOME; Antigravity turns will fail explicitly");
    }
  }

  const { runtime, upstreamAdapter } = await startWorkerRuntime({
    compose: async () => await composeWorkerRuntime({
      env,
      logger,
      agentRegistry,
      mcpConfigService,
      codexCliPath,
      antigravityCliPath,
      modelCatalog,
      modelCatalogStore,
      modelCatalogPath,
      agentProfileSource,
      nodeStallMonitor,
      releaseActivationState,
    }),
    listen: async (composed) => {
      if (composed.server.internalMcpServer) {
        await startInternalMcpServer(
          composed.server.internalMcpServer,
          env.MCP_INTERNAL_PORT,
        );
        logger.info(
          {
            host: "127.0.0.1",
            port: env.MCP_INTERNAL_PORT,
            path: `${env.MCP_PATH.replace(/\/+$/, "")}/internal`,
          },
          "Node-local internal MCP listening",
        );
      }
      await startServer(composed.server, env.HOST, env.PORT);
      logger.info(
        {
          host: env.HOST,
          port: env.PORT,
          mcpEnabled: env.MCP_ENABLED,
          mcpPath: env.MCP_ENABLED ? env.MCP_PATH : undefined,
          mcpStatelessTransportEnabled: env.MCP_ENABLED ? true : undefined,
        },
        "HTTP listening",
      );
    },
    logger,
    onUpstreamFailure: (err) => {
      logger.fatal({ err }, "Upstream adapter terminated unexpectedly");
      process.exit(1);
    },
    onRunnerRecoveryFailure: (err) => {
      logger.fatal({ err }, "Runner recovery initial scan failed");
      process.exit(1);
    },
  });

  const modelDiscovery = startNodeModelDiscovery({
    store: discoveredModels,
    logger,
    backends: env.SOULSTREAM_BACKENDS,
    workDirectory: nodeDataDirectory,
    claudeExecutablePath,
    claudeAuth: runtime.claudeAuth,
    claudeAccounts: runtime.claudeAccounts,
    codexCliPath: codexCliPath?.path,
    codexApiKey: env.CODEX_API_KEY,
    antigravityCliPath: antigravityCliPath?.path,
    agentLogin: runtime.agentLoginService,
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutdown signal received");
    agentProfileSource.close();
    modelCatalogSource.close();
    modelDiscovery.close();
    if (runtime.claudeRuntimeStartupRecovery) {
      const startupRecoveryDrain =
        await runtime.claudeRuntimeStartupRecovery.stop(5_000);
      logger.info(
        { outcome: startupRecoveryDrain },
        "Claude runtime startup recovery shutdown drain finished",
      );
    }
    if (runtime.completionDeliveryRecoveryWorker) {
      const deliveryDrain =
        await runtime.completionDeliveryRecoveryWorker.stop(5_000);
      logger.info(
        { outcome: deliveryDrain },
        "Completion delivery recovery shutdown drain finished",
      );
    }
    await runtime.completionSettlementWorker.stop(5_000);
    runtime.worktreeSweeper?.stop();
    runtime.sessionPageBindingService.stop();
    await runtime.runnerOrphanReaper?.stop();
    await runtime.runnerRecoveryCoordinator?.stop();
    try {
      await runtime.claudeLoginService?.shutdown();
    } catch {
      logger.warn("Claude CLI login shutdown cleanup failed");
    }
    try {
      await runtime.agentLoginService?.shutdown();
    } catch {
      logger.warn("Agent CLI login shutdown cleanup failed");
    }
    try {
      await runtime.providerUsage.shutdown();
    } catch {
      logger.warn("Antigravity usage CLI shutdown cleanup failed");
    }
    try {
      runtime.scheduleDispatcher.stop();
      await runtime.taskManager.shutdown();
      if (runtime.claudeSessionClientRegistry) {
        await runtime.claudeSessionClientRegistry.shutdown();
      }
    } catch (err) {
      logger.warn({ err }, "TaskManager shutdown failed");
    }
    await upstreamAdapter.shutdown();
    if (runtime.server.closeMcp) {
      try {
        await runtime.server.closeMcp();
      } catch (err) {
        logger.warn({ err }, "MCP transports close failed");
      }
    }
    if (runtime.server.internalMcpServer) {
      await runtime.server.internalMcpServer.close();
    }
    await runtime.server.close();
    try {
      await runtime.runnerRecoveryStorage?.close();
    } catch (err) {
      logger.warn({ err }, "Runner recovery storage close failed");
    }
    await runtime.runnerStateHostOwnership?.release();
    await nodeStallMonitor.stop();
    modelCatalogStore.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
