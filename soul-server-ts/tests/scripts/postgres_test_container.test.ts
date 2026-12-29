import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as containers from "../../../packages/db-schema/scripts/postgres-test-container.mjs";
import setup from "../../../packages/db-schema/scripts/vitest-postgres-global-setup.mjs";

const { SOULSTREAM_TEST_HARNESS_LABEL, startPostgresTestContainer } = containers;

vi.hoisted(() => {
  // The setup file loads the Docker probe before this suite installs its mock.
  vi.resetModules();
});

vi.mock("node:child_process", () => ({
  execFileSync: vi.fn(),
}));

const docker = vi.mocked(execFileSync);
const NOW = new Date("2026-08-13T00:00:00.000Z");

describe("Vitest PostgreSQL global setup", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("warns and leaves the shared URL unset when Docker cannot start the image", async () => {
    vi.stubEnv("TEST_DATABASE_URL", undefined);
    docker.mockReset().mockReturnValue(Buffer.alloc(0));
    const failure = new Error("Linux image unavailable");
    vi.spyOn(containers, "startPostgresTestContainer").mockImplementation(() => { throw failure; });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const provide = vi.fn();

    await expect(setup({ provide, getProvidedContext: () => ({ includesPostgresTests: true }) })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("PostgreSQL"), failure);
    expect(provide).not.toHaveBeenCalled();
  });

  it("aborts on an unsafe explicit database URL without falling back to Docker", async () => {
    vi.stubEnv("TEST_DATABASE_URL", "postgres://localhost/production");
    docker.mockReset();
    const provide = vi.fn();

    await expect(setup({ provide, getProvidedContext: () => ({ includesPostgresTests: true }) })).rejects.toThrow("database name must include 'test'");
    expect(provide).not.toHaveBeenCalled();
    expect(docker).not.toHaveBeenCalled();
  });
});

describe("PostgreSQL test container lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    docker.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reaps only labeled containers older than two hours before starting a replacement", () => {
    docker.mockImplementation((command, args) => {
      expect(command).toBe("docker");
      const dockerArgs = args as string[];
      if (dockerArgs[0] === "info") return "";
      if (dockerArgs[0] === "ps") return "stale-id\nyoung-id\n";
      if (dockerArgs[0] === "inspect" && dockerArgs.at(-1) === "stale-id") {
        return "2026-08-12T21:59:59.000000000Z\n";
      }
      if (dockerArgs[0] === "inspect" && dockerArgs.at(-1) === "young-id") {
        return "2026-08-12T22:00:01.000000000Z\n";
      }
      if (dockerArgs[0] === "run") return "fresh-id\n";
      if (dockerArgs[0] === "port") return "127.0.0.1:55432\n";
      if (dockerArgs[0] === "exec") return "";
      if (dockerArgs[0] === "rm") return "";
      throw new Error(`unexpected docker call: ${dockerArgs.join(" ")}`);
    });

    const lease = startPostgresTestContainer({
      user: "test_user",
      password: "test_password",
      database: "test_database",
    });

    expect(lease.reapedContainerIds).toEqual(["stale-id"]);
    expect(lease.port).toBe("55432");
    const calls = docker.mock.calls.map(([, args]) => args as string[]);
    const staleRemoval = calls.findIndex((args) =>
      args[0] === "rm" && args.includes("stale-id"));
    const creation = calls.findIndex((args) => args[0] === "run");
    expect(staleRemoval).toBeGreaterThanOrEqual(0);
    expect(staleRemoval).toBeLessThan(creation);
    expect(calls[creation]).toEqual(expect.arrayContaining([
      "--label",
      SOULSTREAM_TEST_HARNESS_LABEL,
    ]));

    lease.stop();
    expect(docker).toHaveBeenCalledWith(
      "docker",
      ["rm", "-f", "-v", "fresh-id"],
      expect.any(Object),
    );
  });

  it("returns only after the server in the container accepts TCP connections", () => {
    let probes = 0;
    docker.mockImplementation((_command, args) => {
      const dockerArgs = args as string[];
      if (dockerArgs[0] === "info") return "";
      if (dockerArgs[0] === "ps") return "";
      if (dockerArgs[0] === "run") return "starting-id\n";
      if (dockerArgs[0] === "port") return "127.0.0.1:55432\n";
      if (dockerArgs[0] === "exec") {
        probes += 1;
        if (probes < 3) throw new Error("no response");
        return "";
      }
      if (dockerArgs[0] === "rm") return "";
      throw new Error(`unexpected docker call: ${dockerArgs.join(" ")}`);
    });

    const lease = startPostgresTestContainer({
      user: "test_user",
      password: "test_password",
      database: "test_database",
    });

    expect(probes).toBe(3);
    expect(docker).toHaveBeenLastCalledWith(
      "docker",
      ["exec", "starting-id", "pg_isready", "-q", "-h", "127.0.0.1", "-p", "5432", "-U", "test_user", "-d", "test_database"],
      expect.any(Object),
    );
    lease.stop();
  });

  it("shares one exit and signal hook set across active containers", () => {
    docker.mockImplementation((_command, args) => {
      const dockerArgs = args as string[];
      if (dockerArgs[0] === "info") return "";
      if (dockerArgs[0] === "ps") return "";
      if (dockerArgs[0] === "run") {
        return docker.mock.calls.filter(([, calledArgs]) =>
          (calledArgs as string[])[0] === "run").length === 1
          ? "first-id\n"
          : "second-id\n";
      }
      if (dockerArgs[0] === "port") return "127.0.0.1:55432\n";
      if (dockerArgs[0] === "exec") return "";
      if (dockerArgs[0] === "rm") return "";
      throw new Error(`unexpected docker call: ${dockerArgs.join(" ")}`);
    });
    const baseline = {
      exit: process.listenerCount("exit"),
      SIGINT: process.listenerCount("SIGINT"),
      SIGTERM: process.listenerCount("SIGTERM"),
    };

    const first = startPostgresTestContainer({
      user: "test_user",
      password: "test_password",
      database: "test_database",
    });
    const second = startPostgresTestContainer({
      user: "test_user",
      password: "test_password",
      database: "test_database",
    });

    expect(process.listenerCount("exit")).toBe(baseline.exit + 1);
    expect(process.listenerCount("SIGINT")).toBe(baseline.SIGINT + 1);
    expect(process.listenerCount("SIGTERM")).toBe(baseline.SIGTERM + 1);
    first.stop();
    expect(process.listenerCount("exit")).toBe(baseline.exit + 1);
    second.stop();
    expect(process.listenerCount("exit")).toBe(baseline.exit);
    expect(process.listenerCount("SIGINT")).toBe(baseline.SIGINT);
    expect(process.listenerCount("SIGTERM")).toBe(baseline.SIGTERM);
  });

  it("explains how to provide a backend when Docker is unavailable", () => {
    docker.mockImplementation(() => { throw new Error("spawnSync docker ENOENT"); });
    expect(() => startPostgresTestContainer({ user: "test", password: "test", database: "test" }))
      .toThrow(/TEST_DATABASE_URL.*Docker/);
  });
});

describe("detached Docker test container inventory", () => {
  it("routes every direct docker run through the shared lifecycle helper", () => {
    const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
    const offenders = ["orch-server-ts/tests", "soul-server-ts/tests"]
      .flatMap((directory) => findTypeScriptFiles(path.join(repositoryRoot, directory)))
      .filter((file) => /execFileSync\(\s*["']docker["']\s*,\s*\[\s*["']run["']/s
        .test(readFileSync(file, "utf8")))
      .map((file) => path.relative(repositoryRoot, file))
      .sort();

    expect(offenders).toEqual([]);
  });
});

function findTypeScriptFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return findTypeScriptFiles(target);
    return entry.isFile() && entry.name.endsWith(".ts") ? [target] : [];
  });
}

it("reclaims catalog space only for long-lived Vitest containers", () => {
  docker.mockReset();
  docker.mockImplementation((_command, args) => {
    const command = (args as string[])[0];
    if (command === "run") return "shared-run\n";
    if (command === "port") return "127.0.0.1:54321\n";
    return "";
  });
  const lease = startPostgresTestContainer({
    user: "shared_test", password: "shared_test", database: "shared_test_db", sharedRun: true,
  });
  try {
    const run = docker.mock.calls.find(([, args]) => (args as string[])[0] === "run")!;
    expect(run[1]).toEqual(expect.arrayContaining([
      "postgres:17-alpine", "/var/lib/postgresql/data:rw,size=512m", "max_wal_size=128MB",
      "autovacuum=on", "autovacuum_naptime=2s",
    ]));
  } finally {
    lease.stop();
  }
});
