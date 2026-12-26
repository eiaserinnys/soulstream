import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AgentRegistry } from "../../src/agent_registry.js";
import type { Env } from "../../src/config.js";
import { ModelCatalog } from "../../src/model_catalog.js";
import { composeSessionIsolation } from "../../src/runtime/session_isolation_composition.js";
import { buildRegistrationMsg } from "../../src/upstream/registration.js";
import { makeTempDir } from "../helpers/temp_dir.js";
import { sampleModelCatalogStore } from "../helpers/model_catalog.js";
import {
  createRecordingRunCommand,
  type RunCommand,
} from "../security/session_isolation_host_ports_fixtures.js";

const enforceEnv = {
  SESSION_ISOLATION_MODE: "enforce",
  SESSION_ISOLATION_PASTA_PATH: "/usr/bin/pasta",
  SOULSTREAM_NODE_ID: "node-test",
  LOG_LEVEL: "silent",
} as unknown as Env;

const emptyCentralDocument = {
  additionalSensitiveRoots: [],
  writableSensitiveRoots: [],
  readOnlyReexposedPaths: [],
  node: {
    additionalSensitiveRoots: [],
    writableSensitiveRoots: [],
    readOnlyReexposedPaths: [],
  },
  localMcp: [],
  excludedMcpServerNames: [],
};

function composeWithCodexAuth(options: {
  homeDirectory: string;
  codexExecutable?: string;
  runCommand?: RunCommand;
  platform?: NodeJS.Platform;
}) {
  return composeSessionIsolation({
    env: enforceEnv,
    mcpConfigService: { resolveMcpProfile: () => null } as never,
    centralDocument: () => emptyCentralDocument,
    ...(options.codexExecutable
      ? { codexCliPath: { path: options.codexExecutable, source: "CODEX_CLI_PATH" as const } }
      : {}),
    codexAuthProbe: {
      homeDirectory: options.homeDirectory,
      uid: process.getuid?.() ?? 1000,
      ...(options.runCommand ? { runCommand: options.runCommand } : {}),
      ...(options.platform ? { platform: options.platform } : {}),
    },
  })!;
}

async function createCodexFixture() {
  const root = await makeTempDir("codex-auth-advertise-");
  const home = join(root, "home");
  const canonical = join(home, ".local/share/soulstream/credentials/codex");
  await mkdir(canonical, { recursive: true, mode: 0o700 });
  await chmod(canonical, 0o700);
  const authJson = join(canonical, "auth.json");
  await writeFile(authJson, "{\"access_token\":\"codex-secret\"}", { mode: 0o600 });
  await chmod(authJson, 0o600);
  const authLock = join(canonical, "auth.lock");
  await writeFile(authLock, "", { mode: 0o600 });
  await chmod(authLock, 0o600);
  const codexHome = join(home, ".codex");
  await mkdir(codexHome, { recursive: true, mode: 0o700 });
  await symlink(authJson, join(codexHome, "auth.json"));
  await symlink(authLock, join(codexHome, "auth.lock"));
  const codexExecutable = join(root, "bin", "codex");
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(codexExecutable, "#!/bin/sh\n", { mode: 0o755 });
  return { home, codexExecutable };
}

describe("restricted Codex auth advertisement", () => {
  it("reports false when the canonical Codex directory is missing", async () => {
    const root = await makeTempDir("codex-auth-missing-");
    const home = join(root, "home");
    await mkdir(home, { recursive: true });
    const composition = composeWithCodexAuth({ homeDirectory: home });

    await expect(composition.verifyRestrictedCodexAuth()).resolves.toBe(false);
  });

  it("reports true when the canonical grant and verified codex-cli version are present", async () => {
    const fixture = await createCodexFixture();
    const recording = createRecordingRunCommand((command, args) => {
      if (command === fixture.codexExecutable && args[0] === "--version") {
        return { exitCode: 0, stdout: "codex-cli 0.167.0\n", stderr: "" };
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const composition = composeWithCodexAuth({
      homeDirectory: fixture.home,
      codexExecutable: fixture.codexExecutable,
      runCommand: recording.runCommand,
      platform: "linux",
    });

    await expect(composition.verifyRestrictedCodexAuth()).resolves.toBe(true);
    expect(recording.calls[0]).toMatchObject({
      command: fixture.codexExecutable,
      args: ["--version"],
    });
  });

  it("keeps restricted Codex authentication available on Windows", async () => {
    const root = await makeTempDir("codex-auth-windows-");
    const composition = composeWithCodexAuth({
      homeDirectory: join(root, "home"),
      platform: "win32",
    });

    await expect(composition.verifyRestrictedCodexAuth()).resolves.toBe(true);
  });

  it("marks untrusted codex presets not_authenticated in node_register model_presets", () => {
    const catalog = new ModelCatalog(sampleModelCatalogStore());
    const msg = buildRegistrationMsg({
      nodeId: "node-a",
      host: "127.0.0.1",
      port: 4205,
      userName: "",
      agentRegistry: new AgentRegistry([{
        id: "codex-default",
        name: "Codex Default",
        backend: "codex",
        workspace_dir: "/tmp/codex-default",
      }]),
      modelCatalog: catalog,
      restrictedCodexAuthAvailable: false,
    });

    expect(msg.model_presets?.find((preset) => preset.id === "preset-c")).toMatchObject({
      backend: "codex",
      available: false,
      reason: "not_authenticated",
    });
    expect(msg.model_presets?.find((preset) => preset.id === "preset-a")).toMatchObject({
      backend: "claude",
      available: true,
    });
  });
});
