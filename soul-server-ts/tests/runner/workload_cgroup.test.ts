import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  RunnerProcessSpawner,
  type SpawnDependencies,
  type SpawnRunnerProcessInput,
} from "../../src/runner/runner_process_spawn.js";
import { prepareWorkloadCgroup } from "../../src/runner/workload_cgroup.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(
    async (directory) => await rm(directory, { recursive: true, force: true }),
  ));
});

async function delegatedCgroupLayout() {
  const root = await mkdtemp(join(tmpdir(), "workload-cgroup-"));
  directories.push(root);
  const cgroupRoot = join(root, "cgroup");
  const unitDirectory = join(cgroupRoot, "system.slice", "sample.service");
  await mkdir(join(unitDirectory, "control"), { recursive: true });
  await writeFile(join(unitDirectory, "cgroup.procs"), "");
  const selfCgroupPath = join(root, "self-cgroup");
  await writeFile(selfCgroupPath, "0::/system.slice/sample.service/control\n");
  return { root, cgroupRoot, selfCgroupPath, unitDirectory };
}

function spawnInput(stateDirectory: string): SpawnRunnerProcessInput {
  return {
    stateDirectory,
    sessionId: "session-a",
    incomingFileDir: "/incoming",
    backend: "codex",
    agent: {
      id: "agent-a",
      name: "Agent A",
      backend: "codex",
      workspace_dir: "/workspace/agent-a",
    },
    codeSha: "sha-a",
    snapshotPath: join(tmpdir(), "runner-releases", "sha-a"),
    codexAdapterMode: "app-server",
    claudeRuntimeV2Enabled: true,
    claudeRuntimeIdleTtlMs: 300_000,
    claudeRuntimeMaxEntries: 16,
    claudeRuntimeTurnTimeoutMs: 1_800_000,
    codexDetachedResultRetentionMs: 120_000,
    runnerLeaseTimeoutMs: 120_000,
    internalMcpUrl: "http://127.0.0.1:4206/mcp/internal",
    codexHome: "/home/user/.codex",
    rolloutRoot: "/home/user/.codex/sessions",
  };
}

function spawnerDependencies(
  pid: number,
  placeWorkload?: (pid: number) => Promise<void>,
): SpawnDependencies {
  return {
    prepareDatabase: async () => {},
    validateEntry: async () => {},
    spawnProcess: () => ({ pid, unref: vi.fn() }),
    registerPid: async (path, value) => await writeFile(path, `${value}\n`, { mode: 0o600 }),
    inspectProcess: async (value) => ({ alive: true, startIdentity: `test-${value}` }),
    isPidAlive: () => false,
    signalPid: vi.fn(),
    now: () => 0,
    delay: async () => {},
    ...(placeWorkload ? { placeWorkload } : {}),
  };
}

describe("session workload cgroup", () => {
  it("prepares the delegated workload cgroup and places the spawned runner pid", async () => {
    const layout = await delegatedCgroupLayout();
    const logger = { warn: vi.fn() };
    const workload = await prepareWorkloadCgroup({
      memoryMax: "13G",
      logger,
      platform: "linux",
      cgroupRoot: layout.cgroupRoot,
      selfCgroupPath: layout.selfCgroupPath,
    });

    expect(workload).toBeDefined();
    expect(logger.warn).not.toHaveBeenCalled();
    const workloadDirectory = join(layout.unitDirectory, "workload");
    expect(workload!.directory).toBe(workloadDirectory);
    expect((await stat(workloadDirectory)).isDirectory()).toBe(true);
    expect(await readFile(join(layout.unitDirectory, "cgroup.subtree_control"), "utf8"))
      .toBe("+memory");
    expect(await readFile(join(workloadDirectory, "memory.max"), "utf8"))
      .toBe(String(13 * 1024 ** 3));

    const stateDirectory = join(layout.root, "state");
    await mkdir(stateDirectory, { recursive: true });
    const spawner = new RunnerProcessSpawner(
      spawnerDependencies(4242, (pid) => workload!.placePid(pid)),
    );
    const spawned = await spawner.spawn(spawnInput(stateDirectory));

    expect(spawned.pid).toBe(4242);
    expect(await readFile(join(workloadDirectory, "cgroup.procs"), "utf8")).toBe("4242\n");
  });

  it("does nothing without a configured limit and warns when preparation fails", async () => {
    const layout = await delegatedCgroupLayout();
    const logger = { warn: vi.fn() };
    const absent = await prepareWorkloadCgroup({
      memoryMax: undefined,
      logger,
      platform: "linux",
      cgroupRoot: layout.cgroupRoot,
      selfCgroupPath: layout.selfCgroupPath,
    });

    expect(absent).toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
    await expect(stat(join(layout.unitDirectory, "workload")))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(layout.unitDirectory, "cgroup.subtree_control")))
      .rejects.toMatchObject({ code: "ENOENT" });

    const failed = await prepareWorkloadCgroup({
      memoryMax: "1G",
      logger,
      platform: "linux",
      cgroupRoot: layout.cgroupRoot,
      selfCgroupPath: join(layout.root, "missing-self-cgroup"),
    });

    expect(failed).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledOnce();
    await expect(stat(join(layout.unitDirectory, "workload")))
      .rejects.toMatchObject({ code: "ENOENT" });

    const stateDirectory = join(layout.root, "state");
    await mkdir(stateDirectory, { recursive: true });
    const spawner = new RunnerProcessSpawner(spawnerDependencies(4243));
    await expect(spawner.spawn(spawnInput(stateDirectory))).resolves.toMatchObject({ pid: 4243 });
  });
});
