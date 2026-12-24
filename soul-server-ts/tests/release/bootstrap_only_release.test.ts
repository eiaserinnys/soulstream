import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { parseEnv } from "../../src/config.js";
import { bindPortableRelease } from "../../src/release/bind_release.js";
import { declaredExecutablePath, deploymentEnvIdentity } from "../../src/release/release_env.js";
import { sha256Digest } from "../../src/release/release_generations.js";
import { loadAndVerifyReleaseManifest } from "../../src/release/release_runtime.js";
import {
  PORTABLE_RELEASE_METADATA_FILE,
  type PortableReleaseMetadata,
} from "../../src/release/portable_release.js";
import { RUNNER_RELEASE_ARTIFACTS } from "../../src/runner/runner_release_materializer.js";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tsxCli = join(packageRoot, "node_modules", "tsx", "dist", "cli.mjs");
const execFileAsync = promisify(execFile);

const SOURCE_COMMIT = "70b09abd03d38c9fa120508be22542bf0ef88d2a";
const SCHEMA_GENERATION = "070:sha256-schema";
const WIRE_GENERATION = "sha256-wire";

const BOOTSTRAP_ENV = {
  DATABASE_URL: "postgres://worker@127.0.0.1:5432/soulstream",
  HOST: "127.0.0.1",
  PORT: "4205",
  ENVIRONMENT: "production",
  SOULSTREAM_NODE_ID: "bootstrap-only-release",
  SOULSTREAM_UPSTREAM_URL: "ws://127.0.0.1:5200/ws/node",
  AUTH_BEARER_TOKEN: "bootstrap-release-token",
  EVENT_OUTBOX_DIR: ".local/event-outbox",
  AGENT_PROFILE_CACHE_PATH: ".local/cache/agent-profiles.json",
  MCP_INTERNAL_PORT: "4206",
} as const;

const FULL_CENTRAL_ENV = {
  ...BOOTSTRAP_ENV,
  LOG_LEVEL: "warn",
  DASH_USER_NAME: "디렉터",
  DASH_USER_PORTRAIT: "/portrait.png",
  JWT_SECRET: "declared-jwt-secret",
  LLM_OPENAI_API_KEY: "declared-openai-key",
  LLM_ANTHROPIC_API_KEY: "declared-anthropic-key",
  CODEX_API_KEY: "declared-codex-key",
  AGY_CLI_PATH: "/declared/agy",
  MCP_ENABLED: "true",
  MCP_PATH: "/custom-mcp",
  MCP_REQUIRE_AUTH: "true",
  MCP_ALLOWED_HOSTS: "localhost,127.0.0.1",
  AGENTS_CONFIG_PATH: "/declared/agents.yaml",
  AGENT_COMMON_FILES_DIR: "/declared/agent-common-files",
  ATOM_ENABLED: "true",
  ATOM_SERVER_URL: "https://declared.atom.test",
  ATOM_RULE_ROOT_IDS: "11111111-1111-4111-8111-111111111111",
  OPENCODE_GO_API_KEY: "declared-opencode-key",
  HANIEL_DASHBOARD_URL: "http://127.0.0.1:9300",
  HANIEL_ORCH_URL: "http://127.0.0.1:9400",
  SESSION_ISOLATION_MODE: "off",
  CLAUDE_ACCOUNT_POOL_ENABLED: "false",
  WORKTREE_MCP_ENABLED: "false",
  SOUL_RUNNER_PROCESS_ENABLED: "false",
  SOULSTREAM_BACKENDS: "claude,codex",
  MODEL_CATALOG_GROUPS: "group-a",
} as const;

const LOOSE_PRODUCTION_ENV = {
  ...BOOTSTRAP_ENV,
  MCP_ENABLED: "true",
} as const;

const PAYLOAD_FILES: Readonly<Record<string, string>> = {
  "main.js": "// host bundle\n",
  "chunks/vendor.js": "// vendor chunk\n",
  "runner/runner_parent_storage_worker_entry.js": "// parent storage\n",
  "runner/runner_release_prewarm.js": "// prewarm\n",
  "upstream/control_inbox_worker_entry.js": "// control\n",
  "bind-release.mjs": "// bind\n",
  "package.json": '{"type":"module"}\n',
  ...Object.fromEntries(RUNNER_RELEASE_ARTIFACTS.map((artifact) => [
    `runner/${artifact}`,
    artifact === "package.json" ? '{"type":"module"}\n' : `// ${artifact}\n`,
  ])),
};

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("bootstrap-only release identity", () => {
  it("builds and binds from bootstrap-only production env and accepts a full build after central keys are removed", async () => {
    const root = await mkdtemp(join(tmpdir(), "bootstrap-release-"));
    temporaryDirectories.push(root);
    const home = join(root, "home");
    await mkdir(home);
    const buildEnv = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      NODE_ENV: "test",
    };

    const bootstrapDist = join(root, "dist-bootstrap");
    await writeDistPayload(bootstrapDist);
    const bootstrapEnvFile = join(root, "bootstrap.env");
    await writeFile(bootstrapEnvFile, envDocument(BOOTSTRAP_ENV), "utf8");
    await writeManifest(bootstrapDist, bootstrapEnvFile, buildEnv);

    const looseDist = join(root, "dist-loose");
    await writeDistPayload(looseDist);
    const looseEnvFile = join(root, "loose.env");
    await writeFile(looseEnvFile, envDocument(LOOSE_PRODUCTION_ENV), "utf8");
    await writeManifest(looseDist, looseEnvFile, buildEnv);

    const loosePortable = await createPortableRelease(root, "portable-loose");
    const loosePortableEnv = join(loosePortable, ".env.soul-server-ts");
    await writeFile(loosePortableEnv, envDocument(LOOSE_PRODUCTION_ENV), "utf8");
    const looseBind = await bindPortableRelease({
      releaseDirectory: loosePortable,
      envFile: loosePortableEnv,
    });
    expect(looseBind.manifest.executables.codex).toEqual({
      kind: "codex",
      path: null,
      identity: null,
    });

    const bootstrapPortable = await createPortableRelease(root, "portable-bootstrap");
    const bootstrapPortableEnv = join(bootstrapPortable, ".env.soul-server-ts");
    await writeFile(bootstrapPortableEnv, envDocument(BOOTSTRAP_ENV), "utf8");
    const bootstrapBind = await bindPortableRelease({
      releaseDirectory: bootstrapPortable,
      envFile: bootstrapPortableEnv,
    });
    expect(bootstrapBind.envDocumentPresent).toBe(true);
    expect(bootstrapBind.manifest.executables.codex).toEqual({
      kind: "codex",
      path: null,
      identity: null,
    });

    const codexPath = join(root, "codex");
    await writeFile(codexPath, "#!/bin/sh\nexit 0\n", "utf8");
    const fullDist = join(root, "full-dist");
    await writeDistPayload(fullDist);
    const fullEnv = { ...FULL_CENTRAL_ENV, CODEX_CLI_PATH: codexPath };
    const fullEnvFile = join(root, "full.env");
    await writeFile(fullEnvFile, envDocument(fullEnv), "utf8");
    const fullManifest = await writeManifest(fullDist, fullEnvFile, buildEnv);
    expect(fullManifest.executables.codex).toEqual({
      kind: "codex",
      path: null,
      identity: null,
    });
    expect(declaredExecutablePath(fullEnv, "codex")).toBeUndefined();

    const fullParsed = parseEnv(fullEnv, { deferNonBootstrapValidation: true });
    const bootstrapParsed = parseEnv(BOOTSTRAP_ENV, { deferNonBootstrapValidation: true });
    expect(deploymentEnvIdentity(fullParsed, fullEnv))
      .toBe(deploymentEnvIdentity(bootstrapParsed, BOOTSTRAP_ENV));

    const manifestPath = join(fullDist, "release-manifest.json");
    const verified = await loadAndVerifyReleaseManifest({
      manifestPath,
      hostBundleDirectory: fullDist,
      runnerArtifactDirectory: join(fullDist, "runner"),
      env: bootstrapParsed,
      declaredEnv: { ...BOOTSTRAP_ENV },
    });
    expect(verified.manifest_id).toBe(fullManifest.manifest_id);

    const changedDatabase = {
      ...BOOTSTRAP_ENV,
      DATABASE_URL: "postgres://other@127.0.0.1:5432/soulstream",
    };
    await expect(loadAndVerifyReleaseManifest({
      manifestPath,
      hostBundleDirectory: fullDist,
      runnerArtifactDirectory: join(fullDist, "runner"),
      env: parseEnv(changedDatabase, { deferNonBootstrapValidation: true }),
      declaredEnv: changedDatabase,
    })).rejects.toThrow(/release manifest mismatch: deployment_env_identity/);

    const changedNode = {
      ...BOOTSTRAP_ENV,
      SOULSTREAM_NODE_ID: "another-bootstrap-node",
    };
    await expect(loadAndVerifyReleaseManifest({
      manifestPath,
      hostBundleDirectory: fullDist,
      runnerArtifactDirectory: join(fullDist, "runner"),
      env: parseEnv(changedNode, { deferNonBootstrapValidation: true }),
      declaredEnv: changedNode,
    })).rejects.toThrow(/release manifest mismatch: deployment_env_identity/);
  });
});

async function writeManifest(
  distRoot: string,
  envFile: string,
  env: NodeJS.ProcessEnv,
): Promise<Record<string, any>> {
  await execFileAsync(process.execPath, [
    tsxCli,
    join(packageRoot, "scripts", "write_release_manifest.ts"),
    "--dist-root",
    distRoot,
    "--env-file",
    envFile,
  ], { cwd: packageRoot, env });
  return JSON.parse(await readFile(join(distRoot, "release-manifest.json"), "utf8"));
}

async function writeDistPayload(distRoot: string): Promise<void> {
  await mkdir(join(distRoot, "runner"), { recursive: true });
  await mkdir(join(distRoot, "upstream"), { recursive: true });
  for (const artifact of [
    "main.js",
    "runner/runner_parent_storage_worker_entry.js",
    "runner/runner_release_prewarm.js",
    "upstream/control_inbox_worker_entry.js",
  ]) {
    await writeFile(join(distRoot, artifact), `// ${artifact}\n`, "utf8");
  }
  for (const artifact of RUNNER_RELEASE_ARTIFACTS) {
    await writeFile(join(distRoot, "runner", artifact), `// ${artifact}\n`, "utf8");
  }
}

async function createPortableRelease(root: string, name: string): Promise<string> {
  const releaseDirectory = join(root, name);
  await mkdir(releaseDirectory, { recursive: true });
  for (const [relativePath, contents] of Object.entries(PAYLOAD_FILES)) {
    const target = join(releaseDirectory, relativePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents, "utf8");
  }
  const metadata: PortableReleaseMetadata = {
    schema_version: 1,
    source_commit: SOURCE_COMMIT,
    schema_generation: SCHEMA_GENERATION,
    wire_generation: WIRE_GENERATION,
    files: Object.entries(PAYLOAD_FILES).map(([path, contents]) => ({
      path,
      sha256: sha256Digest(contents),
      size: Buffer.byteLength(contents),
    })),
  };
  await writeFile(
    join(releaseDirectory, PORTABLE_RELEASE_METADATA_FILE),
    JSON.stringify(metadata),
    "utf8",
  );
  return releaseDirectory;
}

function envDocument(values: Readonly<Record<string, string>>): string {
  return `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n")}\n`;
}
