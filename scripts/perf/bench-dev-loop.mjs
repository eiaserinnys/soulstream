import { execFileSync, spawn } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  realpathSync,
  unlinkSync,
  mkdirSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { startPostgresTestContainer } from "../../packages/db-schema/scripts/postgres-test-container.mjs";

const read = (path) => readFileSync(path, "utf8");
const run = (bin, ...args) =>
  execFileSync(bin, args, { encoding: "utf8" }).trim();
function counter(raw, key) {
  const match = raw.match(new RegExp("^" + key + ": +([0-9]+) kB", "m"));
  if (!match) throw Error("Missing " + key);
  return Number(match[1]);
}
export const pss = (raw) => counter(raw, "Pss");
export const guest = (raw) => ({
  mem: counter(raw, "MemTotal") - counter(raw, "MemAvailable"),
  swap: counter(raw, "SwapTotal") - counter(raw, "SwapFree"),
});
const thresholdMetrics = {
  "max-memory-gib": ["peakMemKiB", 2 ** 20],
  "max-swap-growth-gib": ["swapGrowthKiB", 2 ** 20],
  "max-cores": ["peakCores", 1],
};

function readThresholds(values) {
  return Object.entries(thresholdMetrics).flatMap(([flag, [metric, scale]]) => {
    if (values[flag] === undefined) return [];
    const limit = Number(values[flag]) * scale;
    if (!values[flag].trim() || !Number.isFinite(limit) || limit < 0)
      throw Error("--" + flag + " requires a non-negative finite number");
    return [{ flag, metric, limit }];
  });
}

export async function withCleanup(work, cleanup) {
  let failed = false;
  try {
    return await work();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      cleanup();
    } catch (error) {
      if (!failed) throw error;
      console.error("Benchmark cleanup failed:", error);
    }
  }
}

function snapshot() {
  const [, user, nice, system, , , irq, softirq, steal] = read("/proc/stat")
    .split(/\s+/, 9)
    .map(Number);
  return {
    ...guest(read("/proc/meminfo")),
    ticks: user + nice + system + irq + softirq + steal,
    ms: performance.now(),
  };
}
// A detached launcher starts a session. Keep its ID after it exits so
// reparented workers and workers in their own process groups stay visible.
const sessions = new Set();
const containers = [];
function workloads() {
  if (!sessions.size) return [];
  return run("ps", "-eo", "pid=,sid=,stat=").split("\n").flatMap((line) => {
    const [pid, sid, state] = line.trim().split(/\s+/);
    return sessions.has(Number(sid)) && !state.startsWith("Z") ? [Number(pid)] : [];
  });
}
function treePss() {
  let total = 0;
  for (const pid of workloads()) {
    try {
      total += pss(read("/proc/" + pid + "/smaps_rollup"));
    } catch (error) {
      if (!["ENOENT", "ESRCH"].includes(error.code)) throw error;
    }
  }
  return total;
}
function cleanup() {
  const errors = [];
  function attempt(fn) {
    try {
      fn();
    } catch (error) {
      errors.push(error);
    }
  }
  attempt(() => {
    for (const pid of workloads()) {
      attempt(() => {
        try {
          process.kill(pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      });
    }
  });
  sessions.clear();
  for (const lease of containers.splice(0)) attempt(() => lease.stop());
  if (errors.length) throw new AggregateError(errors, "Benchmark cleanup failed");
}
function job(root, tool, args = [], env = {}) {
  const cwd = resolve(root, tool === "jest" ? "soul-app" : "orch-server-ts");
  const child = spawn("./node_modules/.bin/" + tool, args, {
    cwd,
    detached: true,
    stdio: ["ignore", 2, 2],
    env: { ...process.env, ...env },
  });
  if (child.pid) sessions.add(child.pid);
  return new Promise((done) => {
    child.on("error", (error) => {
      console.error(error);
      done(false);
    });
    child.on("exit", (code) => done(code === 0));
  });
}
async function databases(signal) {
  const urls = [];
  for (let i = 0; i < 4; i++) {
    signal.throwIfAborted();
    const password = randomUUID();
    const lease = startPostgresTestContainer({
      user: "postgres",
      password,
      database: "bench_test",
      installCleanupHooks: false,
    });
    containers.push(lease);
    urls.push("postgres://postgres:" + password + "@127.0.0.1:" + lease.port + "/bench_test");
    // Let pending interrupts run between synchronous harness launches.
    await wait(0, undefined, { signal });
  }
  return urls;
}

async function measure(name, roots, signal) {
  const mix = name.startsWith("C");
  const urls = mix ? await databases(signal) : [];
  const dirty = name === "C1" || name === "tsc";
  const edit = resolve(
    roots[0],
    "orch-server-ts/src/bench-" + randomUUID() + ".ts",
  );
  if (dirty)
    writeFileSync(edit, "export const dirtyEdit = 1;\n", { flag: "wx" });
  return withCleanup(async () => {
    const hz = Number(run("getconf", "CLK_TCK"));
    const start = snapshot();
    let prev = start;
    const row = {
      name,
      timestamp: new Date().toISOString(),
      startMemKiB: start.mem,
      startSwapKiB: start.swap,
      peakMemKiB: start.mem,
      swapGrowthKiB: 0,
      peakPssKiB: 0,
      peakCores: 0,
    };
    function sample() {
      row.peakPssKiB = Math.max(row.peakPssKiB, treePss());
      const now = snapshot();
      row.peakMemKiB = Math.max(row.peakMemKiB, now.mem);
      row.swapGrowthKiB = Math.max(row.swapGrowthKiB, now.swap - start.swap);
      if (now.ms - prev.ms >= 450) {
        row.peakCores = Math.max(
          row.peakCores,
          ((now.ticks - prev.ticks) * 1000) / hz / (now.ms - prev.ms),
        );
        prev = now;
      }
      row.wallSeconds = (now.ms - start.ms) / 1000;
      row.cpuCoreSeconds = (now.ticks - start.ticks) / hz;
      row.memDeltaKiB = now.mem - start.mem;
      row.swapDeltaKiB = now.swap - start.swap;
    }
    console.error("Starting", name, row.timestamp);
    const heavy = (
      mix ? (name === "C1" ? ["tsc", "tsup"] : ["jest", "jest"]) : [name]
    ).map((tool, i) =>
      job(
        roots[i],
        tool,
        tool === "jest"
          ? ["--maxWorkers=2", "--ci"]
          : tool === "tsc"
            ? ["--noEmit"]
            : [],
      ),
    );
    let finished = false;
    const main = Promise.all(heavy).then((results) => {
      finished = true;
      return results.every(Boolean);
    });
    const background = urls.map(async (url, i) => {
      do {
        if (
          !(await job(
            roots[i],
            "vitest",
            [
              "run",
              "--maxWorkers=2",
              "card-review-session.postgres.test.ts",
              "card-descendant-sessions.postgres.test.ts",
            ],
            { TEST_DATABASE_URL: url },
          ))
        )
          return false;
      } while (!finished && !signal.aborted);
      return true;
    });
    let done = false;
    const result = Promise.all([main, ...background]).then((values) => {
      done = true;
      return values.every(Boolean);
    });
    while (!done) {
      signal.throwIfAborted();
      sample();
      await Promise.race([result, wait(500)]);
    }
    signal.throwIfAborted();
    sample();
    row.ok = (await result) && row.peakPssKiB > 0;
    return row;
  }, () => {
    if (dirty) unlinkSync(edit);
  });
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean" },
      out: { type: "string" },
      state: { type: "string", default: "cold" },
      only: { type: "string" },
      ...Object.fromEntries(Object.keys(thresholdMetrics).map((flag) => [flag, { type: "string" }])),
    },
  });
  const thresholds = readThresholds(values);
  const roots = positionals.map((p) => realpathSync(p));
  const sha = (root) => run("git", "-C", root, "rev-parse", "HEAD");
  const all = ["jest", "tsc", "tsup", "C1", "C2"];
  const plan = values.only ? values.only.split(",") : all;
  if (
    plan.some((n) => !all.includes(n)) ||
    new Set(plan).size !== plan.length ||
    !["cold", "warm"].includes(values.state)
  )
    throw Error("Invalid plan or state");
  const data = {
    timestamp: new Date().toISOString(),
    sha: sha(roots[0] ?? import.meta.dirname),
    state: values.state,
    plan,
    runs: [],
    node: process.version,
  };
  if (!values["dry-run"]) {
    const count = plan.some((n) => n.startsWith("C")) ? 4 : 1;
    if (
      roots.length !== count ||
      new Set(roots).size !== count ||
      roots.some(
        (r) =>
          sha(r) !== data.sha ||
          run("git", "-C", r, "rev-parse", "--show-toplevel") !== r,
      )
    )
      throw Error("Supply " + count + " distinct matching worktree roots");
    const out =
      values.out ?? ".local/artifacts/dev-loop-" + Date.now() + ".json";
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(data), { flag: "wx" });
    const controller = new AbortController();
    for (const signal of ["SIGINT", "SIGTERM"])
      process.on(signal, () => {
        controller.abort();
      });
    for (const name of plan) {
      controller.signal.throwIfAborted();
      const row = await withCleanup(() => measure(name, roots, controller.signal), cleanup);
      data.runs.push(row);
      for (const { flag, metric, limit } of thresholds) {
        if (row[metric] <= limit) continue;
        console.error(name + " exceeded --" + flag + " (" + row[metric] + " > " + limit + " in " + metric + " units)");
        process.exitCode = 1;
      }
      writeFileSync(out, JSON.stringify(data, null, 2));
      if (!row.ok) process.exitCode = 1;
    }
  }
  console.log(JSON.stringify(data, null, 2));
}
if (import.meta.main) await main();
