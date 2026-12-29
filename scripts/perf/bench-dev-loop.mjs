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
export function verdict(rows) {
  const mixes = ["C1", "C2"].map((name) =>
    rows.find((row) => row.name === name),
  );
  if (mixes.some((row) => !row)) return "INCOMPLETE";
  return mixes.every(
    (r) =>
      r.ok &&
      r.peakMemKiB <= 28 * 2 ** 20 &&
      r.swapGrowthKiB === 0 &&
      r.peakCores <= 15.7,
  )
    ? "PASS"
    : "HOLD";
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
const groups = new Set();
const containers = [];
function treePss() {
  let total = 0;
  for (const line of run("ps", "-eo", "pid=,pgid=").split("\n")) {
    const [pid, group] = line.trim().split(/\s+/).map(Number);
    if (!groups.has(group)) continue;
    try {
      total += pss(read("/proc/" + pid + "/smaps_rollup"));
    } catch (error) {
      if (!["ENOENT", "ESRCH"].includes(error.code)) throw error;
    }
  }
  return total;
}
function cleanup() {
  for (const id of groups) {
    try {
      process.kill(-id, "SIGKILL");
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
  }
  groups.clear();
  if (containers.length) run("docker", "rm", "-f", "-v", ...containers);
  containers.length = 0;
}
function job(root, tool, args = [], env = {}) {
  const cwd = resolve(root, tool === "jest" ? "soul-app" : "orch-server-ts");
  const child = spawn("./node_modules/.bin/" + tool, args, {
    cwd,
    detached: true,
    stdio: ["ignore", 2, 2],
    env: { ...process.env, ...env },
  });
  if (child.pid) groups.add(child.pid);
  return new Promise((done) => {
    child.on("error", (error) => {
      console.error(error);
      done(false);
    });
    child.on("exit", (code) => done(code === 0));
  }).finally(() => groups.delete(child.pid));
}
async function databases(signal) {
  const urls = [];
  for (let i = 0; i < 4; i++) {
    const password = randomUUID();
    const id = run(
      "docker",
      "run",
      "-d",
      "--rm",
      "-p",
      "127.0.0.1::5432",
      "-e",
      "POSTGRES_PASSWORD=" + password,
      "-e",
      "POSTGRES_DB=bench_test",
      "postgres:17-alpine",
    );
    containers.push(id);
    const port = run("docker", "port", id, "5432/tcp").split(":").at(-1);
    urls.push(
      "postgres://postgres:" + password + "@127.0.0.1:" + port + "/bench_test",
    );
  }
  for (const id of containers) {
    for (let i = 0; ; i++) {
      try {
        run(
          "docker",
          "exec",
          id,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        );
        break;
      } catch (e) {
        if (i >= 60) throw e;
        await wait(500, undefined, { signal });
      }
    }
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
  try {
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
  } finally {
    if (dirty) unlinkSync(edit);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean" },
      out: { type: "string" },
      state: { type: "string", default: "cold" },
      only: { type: "string" },
    },
  });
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
    verdict: "INCOMPLETE",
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
      process.once(signal, () => {
        controller.abort();
      });
    for (const name of plan) {
      controller.signal.throwIfAborted();
      try {
        data.runs.push(await measure(name, roots, controller.signal));
      } finally {
        cleanup();
      }
      data.verdict = verdict(data.runs);
      writeFileSync(out, JSON.stringify(data, null, 2));
      if (!data.runs.at(-1).ok) process.exitCode = 1;
    }
  }
  console.log(JSON.stringify(data, null, 2));
}
if (import.meta.main) await main();
