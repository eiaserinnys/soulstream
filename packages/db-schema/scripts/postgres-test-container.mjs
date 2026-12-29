import { execFileSync } from "node:child_process";
import { checkDockerDaemon } from "./postgres-test-policy.mjs";

const LABEL_KEY = "soulstream-test-harness";
const POSTGRES_IMAGE = "postgres:17-alpine";
const POSTGRES_READY_TIMEOUT_MS = 60_000;

export const SOULSTREAM_TEST_HARNESS_LABEL = `${LABEL_KEY}=1`;
export const DEFAULT_STALE_CONTAINER_AGE_MS = 2 * 60 * 60 * 1_000;

const activeContainerIds = new Set();
let hooksInstalled = false;

export function startPostgresTestContainer({
  user,
  password,
  database,
  sharedRun = false,
  staleAfterMs = DEFAULT_STALE_CONTAINER_AGE_MS,
  installCleanupHooks = true,
}) {
  const lease = startTestContainer({
    image: POSTGRES_IMAGE,
    containerPort: 5432,
    dockerArgs: ["--tmpfs", "/var/lib/postgresql/data:rw,size=512m", "--memory=1g"],
    command: [
      "postgres",
      "-c", "fsync=off",
      "-c", "synchronous_commit=off",
      "-c", "full_page_writes=off",
      "-c", "checkpoint_timeout=1h",
      "-c", "max_wal_size=128MB",
      "-c", "shared_buffers=128MB",
      // Repeated schema drops in a single Vitest run otherwise fill tmpfs with dead catalog rows.
      ...(sharedRun
        ? ["-c", "autovacuum=on", "-c", "autovacuum_naptime=2s", "-c", "autovacuum_vacuum_cost_delay=0"]
        : ["-c", "autovacuum=off"]),
    ],
    env: { POSTGRES_USER: user, POSTGRES_PASSWORD: password, POSTGRES_DB: database },
    staleAfterMs,
    installCleanupHooks,
  });
  try {
    waitUntilAcceptingTcp(lease.containerId, { user, database });
    return lease;
  } catch (error) {
    try {
      lease.stop();
    } catch (cleanupError) {
      console.error("Failed to clean up PostgreSQL test container:", cleanupError);
    }
    throw error;
  }
}

export function startTestContainer({ image, containerPort, env = {}, dockerArgs = [], command = [], staleAfterMs = DEFAULT_STALE_CONTAINER_AGE_MS, installCleanupHooks = true }) {
  try {
    checkDockerDaemon();
  } catch (error) {
    throw new Error("PostgreSQL tests require TEST_DATABASE_URL or a running Docker daemon; set TEST_DATABASE_URL or start Docker.", { cause: error });
  }
  const reapedContainerIds = reapStalePostgresTestContainers({ staleAfterMs });
  const args = [
    "run",
    "--rm",
    "-d",
    "--label",
    SOULSTREAM_TEST_HARNESS_LABEL,
    ...Object.entries(env).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
    "-p",
    `127.0.0.1::${containerPort}`,
    ...dockerArgs,
    image,
    ...command,
  ];
  let containerId;
  for (let attempt = 0; ; attempt += 1) {
    try { containerId = execFileSync("docker", args, { encoding: "utf8" }).trim(); break; }
    catch (error) {
      if (attempt === 2) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5_000);
    }
  }

  if (installCleanupHooks) {
    activeContainerIds.add(containerId);
    installProcessHooks();
  }
  try {
    const port = dockerMappedPort(containerId, containerPort);
    let stopped = false;
    return {
      containerId,
      port,
      reapedContainerIds,
      stop() {
        if (stopped) return;
        stopped = true;
        stopPostgresTestContainer(containerId);
      },
    };
  } catch (error) {
    try {
      stopPostgresTestContainer(containerId);
    } catch (cleanupError) {
      console.error("Failed to clean up PostgreSQL test container:", cleanupError);
    }
    throw error;
  }
}

export function reapStalePostgresTestContainers({
  staleAfterMs = DEFAULT_STALE_CONTAINER_AGE_MS,
  nowMs = Date.now(),
} = {}) {
  if (!Number.isFinite(staleAfterMs) || staleAfterMs < 0) {
    throw new Error("staleAfterMs must be a non-negative finite number");
  }
  const ids = execFileSync("docker", [
    "ps",
    "-aq",
    "--filter",
    `label=${SOULSTREAM_TEST_HARNESS_LABEL}`,
  ], { encoding: "utf8" })
    .split(/\s+/)
    .filter(Boolean);
  const reaped = [];
  for (const id of ids) {
    let createdAt;
    try {
      createdAt = execFileSync("docker", [
        "inspect",
        "--format",
        "{{.Created}}",
        id,
      ], { encoding: "utf8" }).trim();
    } catch (error) {
      if (isMissingContainerError(error)) continue;
      throw error;
    }
    const createdAtMs = Date.parse(createdAt);
    if (!Number.isFinite(createdAtMs)) {
      throw new Error(`docker returned an invalid creation timestamp for ${id}: ${createdAt}`);
    }
    if (nowMs - createdAtMs < staleAfterMs) continue;
    removeContainer(id);
    reaped.push(id);
  }
  if (reaped.length > 0) {
    process.stderr.write(
      `reaped stale Soulstream PostgreSQL test containers: ${reaped.join(", ")}\n`,
    );
  }
  return reaped;
}

export function stopPostgresTestContainer(containerId) {
  try {
    removeContainer(containerId);
  } finally {
    activeContainerIds.delete(containerId);
    if (activeContainerIds.size === 0) uninstallProcessHooks();
  }
}

function dockerMappedPort(containerId, containerPort) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const output = execFileSync("docker", ["port", containerId, `${containerPort}/tcp`], {
      encoding: "utf8",
    }).trim();
    const match = output.match(/:(\d+)$/);
    if (match) return match[1];
  }
  throw new Error("docker did not publish a PostgreSQL port");
}

// Callers connect only after this returns. When a postgres.js pool retries
// against a starting container, every refused attempt raises the pool's
// backoff, and each connection that failed keeps a reconnect delay of up to
// 20 seconds. The first test that needs several connections at once then
// waits out those delays (card #1233: OAuth grant revocation stalled 10-17s).
// The image's init server listens only on the Unix socket, so a TCP probe
// succeeds only once the final server is up.
function waitUntilAcceptingTcp(containerId, { user, database }) {
  const deadline = Date.now() + POSTGRES_READY_TIMEOUT_MS;
  for (;;) {
    try {
      execFileSync("docker", [
        "exec",
        containerId,
        "pg_isready",
        "-q",
        "-h",
        "127.0.0.1",
        "-p",
        "5432",
        "-U",
        user,
        "-d",
        database,
      ], { stdio: "ignore" });
      return;
    } catch (error) {
      if (Date.now() >= deadline) {
        throw new Error(
          `PostgreSQL test container ${containerId} did not accept TCP connections within ${POSTGRES_READY_TIMEOUT_MS}ms`,
          { cause: error },
        );
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

function removeContainer(containerId) {
  try {
    execFileSync("docker", ["rm", "-f", "-v", containerId], {
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
    });
  } catch (error) {
    if (!isMissingContainerError(error)) throw error;
  }
}

function isMissingContainerError(error) {
  const text = `${error?.stdout ?? ""}\n${error?.stderr ?? ""}`;
  return /No such (?:object|container)/i.test(text);
}

function installProcessHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  process.on("exit", handleExit);
  process.on("SIGINT", handleSigint);
  process.on("SIGTERM", handleSigterm);
}

function uninstallProcessHooks() {
  if (!hooksInstalled) return;
  hooksInstalled = false;
  process.off("exit", handleExit);
  process.off("SIGINT", handleSigint);
  process.off("SIGTERM", handleSigterm);
}

function handleExit() {
  stopAllContainersBestEffort();
}

function handleSigint() {
  handleSignal("SIGINT");
}

function handleSigterm() {
  handleSignal("SIGTERM");
}

function handleSignal(signal) {
  stopAllContainersBestEffort();
  uninstallProcessHooks();
  process.kill(process.pid, signal);
}

function stopAllContainersBestEffort() {
  for (const containerId of [...activeContainerIds]) {
    try {
      removeContainer(containerId);
    } catch (error) {
      process.stderr.write(
        `failed to remove Soulstream PostgreSQL test container ${containerId}: ${error}\n`,
      );
    } finally {
      activeContainerIds.delete(containerId);
    }
  }
  uninstallProcessHooks();
}
