import { chmod, mkdir, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { AgentRegistry } from "../../src/agent_registry.js";
import type { Env } from "../../src/config.js";
import { ModelCatalog } from "../../src/model_catalog.js";
import { createCachedCodexVersionCommand } from "../../src/runner/session_isolation_host_ports_auth.js";
import { composeSessionIsolation } from "../../src/runtime/session_isolation_composition.js";
import {
  bindRestrictedCodexAuthReannounce,
  buildRegistrationMsg,
} from "../../src/upstream/registration.js";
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

describe("restricted Codex auth reannounce binding", () => {
  it("reannounces only when the observed availability changes between ticks", async () => {
    vi.useFakeTimers();
    try {
      let available = false;
      const reannounce = vi.fn();
      const handle = bindRestrictedCodexAuthReannounce({
        check: async () => available,
        reannounce,
        intervalMs: 1_000,
      });
      handle.observe(false);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(reannounce).not.toHaveBeenCalled();

      available = true;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reannounce).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(reannounce).toHaveBeenCalledTimes(1);

      available = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reannounce).toHaveBeenCalledTimes(2);

      handle.stop();
      available = true;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(reannounce).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("cached Codex version command", () => {
  it("reuses a successful result until the executable changes and never caches failures", async () => {
    const root = await makeTempDir("codex-version-cache-");
    const executable = join(root, "codex");
    await writeFile(executable, "#!/bin/sh\n", { mode: 0o755 });
    let exitCode = 0;
    let runs = 0;
    const cached = createCachedCodexVersionCommand(async () => {
      runs += 1;
      return { exitCode, stdout: "codex-cli 0.167.0\n" };
    });

    const first = await cached(executable, ["--version"], { timeoutMs: 1_000 });
    const second = await cached(executable, ["--version"], { timeoutMs: 1_000 });
    expect(first).toEqual({ exitCode: 0, stdout: "codex-cli 0.167.0\n" });
    expect(second).toEqual(first);
    expect(runs).toBe(1);

    const updated = new Date(Date.now() + 60_000);
    await utimes(executable, updated, updated);
    expect(await cached(executable, ["--version"], { timeoutMs: 1_000 })).toEqual(first);
    expect(runs).toBe(2);

    exitCode = 1;
    const broken = new Date(Date.now() + 120_000);
    await utimes(executable, broken, broken);
    expect((await cached(executable, ["--version"], { timeoutMs: 1_000 })).exitCode).toBe(1);
    expect((await cached(executable, ["--version"], { timeoutMs: 1_000 })).exitCode).toBe(1);
    expect(runs).toBe(4);
  });
});

describe("composed restricted Codex auth check", () => {
  it("passes through the default runCommand path", async () => {
    const fixture = await createCodexFixture();
    await writeFile(
      fixture.codexExecutable,
      "#!/bin/sh\necho 'codex-cli 0.177.3'\n",
      { mode: 0o755 },
    );
    const composition = composeWithCodexAuth({
      homeDirectory: fixture.home,
      codexExecutable: fixture.codexExecutable,
      platform: "linux",
    });

    await expect(composition.verifyRestrictedCodexAuth()).resolves.toBe(true);
    await expect(composition.verifyRestrictedCodexAuth()).resolves.toBe(true);
  });
});
