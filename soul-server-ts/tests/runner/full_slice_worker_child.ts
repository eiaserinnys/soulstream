import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { openModelCatalogFile } from "@soulstream/model-catalog/file-loader";
import pino from "pino";
import { sampleModelCatalog } from "../helpers/model_catalog.js";
import { AgentRegistry } from "../../src/agent_registry.js";
import { AgentProfileSource } from "../../src/agent_profile_source.js";
import { parseEnv } from "../../src/config.js";
import { McpConfigService } from "../../src/mcp_config_service.js";
import {
  ModelCatalog,
  assertCatalogDefaultsDeliverable,
  nodeEffortCapabilities,
} from "../../src/model_catalog.js";
import { parseModelCatalogGroups } from "@soulstream/model-catalog";
import { ReleaseActivationState } from "../../src/release/release_activation_state.js";
import { buildReleaseManifest } from "../../src/release/release_manifest.js";
import { hashArtifactSet } from "../../src/runner/runner_release_materializer.js";
import { composeWorkerRuntime } from "../../src/runtime/worker_composition.js";
import { startWorkerRuntime } from "../../src/runtime/worker_startup.js";
import { startServer } from "../../src/server.js";

const AGENT_ID = "full-slice-agent";
const silentLogger = pino({ level: "silent" });
const workerLogPath = process.env.RUNNER_E2E_WORKER_LOG_PATH;
const workerLogger = workerLogPath
  ? pino({ level: "info" }, pino.destination({ dest: workerLogPath, sync: true }))
  : silentLogger;

async function runWorkerChild(): Promise<void> {
  const env = parseEnv(process.env);
  const mcpConfigService = new McpConfigService({
    agentsConfigPath: env.AGENTS_CONFIG_PATH,
    processEnv: process.env,
  });
  const agentRegistry = new AgentRegistry([]);
  const agentProfileSource = new AgentProfileSource({
    cachePath: env.AGENT_PROFILE_CACHE_PATH, runtimeUrl: "", logger: workerLogger, agentRegistry,
    profileResolver: (profiles) => profiles.map((profile) => mcpConfigService.resolveAgentProfile(profile)),
    fetchRuntime: async () => ({ profiles: [{ agent_id: AGENT_ID, name: "Full Slice Agent",
      backend: requireString(process.env.RUNNER_E2E_FULL_SLICE_BACKEND, "RUNNER_E2E_FULL_SLICE_BACKEND"),
      node_binding: { workspace_dir: requireString(process.env.RUNNER_E2E_CONTROL_DIR, "RUNNER_E2E_CONTROL_DIR") },
      atom_contexts: [], default_preset: null, aliases: [], has_portrait: false,
      version: 1, updated_at: "2000-01-01T00:00:00Z" }] }),
  });
  await agentProfileSource.initialize();
  const runnerArtifactHash = await hashArtifactSet(env.SOUL_RUNNER_ARTIFACT_DIR!);
  const sourceCommit = createHash("sha1").update(runnerArtifactHash).digest("hex");
  const releaseActivationState = new ReleaseActivationState(buildReleaseManifest({
    sourceCommit,
    hostBundleHash: "full-slice-test-host-bundle",
    runnerReleaseId: runnerArtifactHash,
    runnerArtifactHash,
    schemaGeneration: "full-schema-test",
    wireGeneration: "full-slice-test",
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    deploymentEnvIdentity: "full-slice-test-env",
    claudeExecutable: { kind: "claude", path: null, identity: null },
    codexExecutable: { kind: "codex", path: null, identity: null },
  }));
  const recoveryReadyPath = join(
    requireString(process.env.RUNNER_E2E_CONTROL_DIR, "RUNNER_E2E_CONTROL_DIR"),
    `worker-recovery-ready-${process.pid}`,
  );
  const effortCapabilities = nodeEffortCapabilities();
  const modelCatalogPath = join(requireString(process.env.RUNNER_E2E_CONTROL_DIR, "RUNNER_E2E_CONTROL_DIR"), `catalog-${process.pid}.json`);
  await writeFile(modelCatalogPath, JSON.stringify(sampleModelCatalog()));
  const modelCatalogStore = openModelCatalogFile({
    path: modelCatalogPath,
    logger: workerLogger,
    validate: (catalog) => assertCatalogDefaultsDeliverable(catalog, effortCapabilities),
  });
  const modelCatalog = new ModelCatalog(modelCatalogStore, {
    logger: workerLogger,
    effortCapabilities,
    enabledGroups: parseModelCatalogGroups(
      env.MODEL_CATALOG_GROUPS,
      modelCatalogStore.snapshot(),
    ),
  });
  await startWorkerRuntime({
    compose: async () => await composeWorkerRuntime({
      env,
      logger: workerLogger,
      agentRegistry,
      agentProfileSource,
      mcpConfigService,
      releaseActivationState,
      modelCatalog,
      modelCatalogStore,
      modelCatalogPath,
    }),
    listen: async (runtime) => {
      await startServer(runtime.server, env.HOST, env.PORT);
    },
    logger: {
      info: ((message: unknown) => {
        workerLogger.info({ message: String(message) });
        if (message === "Runner recovery initial scan completed") {
          void writeFile(recoveryReadyPath, "ready\n");
        }
      }) as typeof silentLogger.info,
    },
    onUpstreamFailure: (error) => {
      console.error(error);
      process.exit(1);
    },
    onRunnerRecoveryFailure: (error) => {
      console.error(error);
      process.exit(1);
    },
  });
  await new Promise<never>(() => undefined);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} missing`);
  return value;
}

await runWorkerChild();
