import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pss, guest, withCleanup } from "./bench-dev-loop.mjs";

test("Linux counters in KiB", () => {
  assert.equal(pss("Pss:  17 kB\nPss_Dirty: 1 kB"), 17);
  assert.deepEqual(
    guest(
      "MemTotal: 100 kB\nMemAvailable: 20 kB\nSwapTotal: 40 kB\nSwapFree: 35 kB",
    ),
    { mem: 80, swap: 5 },
  );
  assert.throws(() => pss("Rss: 12 kB"));
});
test("cleanup failures preserve the original error", async () => {
  const original = Error("workload failed");
  const cleanup = () => { throw Error("cleanup failed"); };
  await assert.rejects(withCleanup(() => { throw original; }, cleanup), (error) => error === original);
  await assert.rejects(withCleanup(() => {}, cleanup), /cleanup failed/);
});
test("dry run prints JSON without launching jobs", () => {
  const data = JSON.parse(
    execFileSync(process.execPath, [
      import.meta.dirname + "/bench-dev-loop.mjs",
      "--dry-run",
    ]),
  );
  assert.match(data.sha, /^[0-9a-f]{40}$/);
  assert.ok(Date.parse(data.timestamp));
  assert.deepEqual(data.plan, ["jest", "tsc", "tsup", "C1", "C2"]);
  assert.ok(!Object.hasOwn(data, "verdict"));
  assert.deepEqual(data.runs, []);
});

import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
  rmSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "bench-loop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  );
  const orch = join(root, "orch-server-ts");
  mkdirSync(join(orch, "src"), { recursive: true });
  mkdirSync(join(orch, "node_modules/.bin"), { recursive: true });
  writeFileSync(
    join(orch, "node_modules/.bin/tsc"),
    '#!/bin/sh\necho $$ > pid\nexec sleep "${DURATION:-0.6}"\n',
    { mode: 0o755 },
  );
  return {
    orch,
    args: [
      import.meta.dirname + "/bench-dev-loop.mjs",
      "--only",
      "tsc",
      "--out",
      join(root, "out.json"),
      root,
    ],
  };
}
test("measured row and temporary source cleanup", (t) => {
  const { args, orch } = fixture(t);
  const data = JSON.parse(execFileSync(process.execPath, args));
  assert.equal(data.state, "cold");
  assert.ok(!Object.hasOwn(data, "verdict"));
  assert.deepEqual(JSON.parse(readFileSync(args.at(-2), "utf8")), data);
  const [row] = data.runs;
  assert.equal(row.ok, true);
  assert.ok(row.peakPssKiB > 0 && row.wallSeconds >= 0.5);
  for (const field of [
    "peakMemKiB",
    "swapGrowthKiB",
    "cpuCoreSeconds",
    "peakCores",
    "memDeltaKiB",
    "swapDeltaKiB",
  ])
    assert.ok(Number.isFinite(row[field]), field);
  assert.deepEqual(readdirSync(join(orch, "src")), []);
});
test("SIGINT stops the workload and removes the edit", async (t) => {
  const { args, orch } = fixture(t);
  const child = spawn(process.execPath, args, {
    env: { ...process.env, DURATION: "30" },
  });
  const exit = once(child, "exit");
  for (let i = 0; i < 100 && !readdirSync(orch).includes("pid"); i++)
    await wait(25);
  const pid = Number(readFileSync(join(orch, "pid"), "utf8"));
  child.kill("SIGINT");
  await wait(25);
  child.kill("SIGINT");
  const [code, signal] = await exit;
  assert.equal(code, 1);
  assert.equal(signal, null);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.deepEqual(readdirSync(join(orch, "src")), []);
});

test("rejects a missing mix, duplicate roots and an existing archive before running", (t) => {
  const { args, orch } = fixture(t);
  const root = args.at(-1);
  const invoke = (...values) =>
    execFileSync(process.execPath, [args[0], ...values], { stdio: "pipe" });
  assert.throws(() => invoke("--only", "C3"), /Invalid plan/);
  assert.throws(
    () => invoke("--only", "C1", root, root, root, root),
    /distinct matching/,
  );
  assert.throws(() => invoke(), /distinct matching/);
  const file = args.at(-2);
  writeFileSync(file, "prior evidence");
  assert.throws(() => invoke(...args.slice(1)), /EEXIST/);
  assert.equal(readFileSync(file, "utf8"), "prior evidence");
  assert.ok(!readdirSync(orch).includes("pid"));
});

test("explicit limits fail only when exceeded and still save the measurement", (t) => {
  const { args } = fixture(t);
  const file = args.at(-2);
  assert.throws(
    () => execFileSync(process.execPath, [...args, "--max-memory-gib", "0"], { stdio: "pipe" }),
    (error) => error.status === 1 && /tsc exceeded --max-memory-gib/.test(error.stderr),
  );
  assert.equal(JSON.parse(readFileSync(file, "utf8")).runs[0].ok, true);
  assert.throws(
    () => execFileSync(process.execPath, [...args, "--max-cores=-1"], { stdio: "pipe" }),
    /requires a non-negative finite number/,
  );
  rmSync(file);
  execFileSync(process.execPath, [...args, "--max-cores", "1000000"]);
});

test("cleanup finds a worker after its launcher exits", (t) => {
  const { args, orch } = fixture(t);
  writeFileSync(join(orch, "node_modules/.bin/tsc"), [
    "#!/bin/sh",
    "sleep 30 &",
    "echo $! > worker",
    "sleep 0.1",
  ].join("\n"));
  const data = JSON.parse(execFileSync(process.execPath, args));
  assert.ok(data.runs[0].peakPssKiB > 0);
  const pid = Number(readFileSync(join(orch, "worker"), "utf8"));
  // An orphan may briefly remain as a zombie until its new parent reaps it.
  try {
    assert.match(readFileSync("/proc/" + pid + "/stat", "utf8"), /\) Z /);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
});

test("mix uses shared PostgreSQL leases and stops all four", (t) => {
  const { args, orch } = fixture(t);
  const root = args.at(-1);
  const roots = [root];
  const git = (...values) => execFileSync("git", ["-C", root, ...values]);
  for (let i = 1; i < 4; i++) {
    const path = join(root, "tree-" + i);
    git("worktree", "add", "--detach", "--quiet", path, "HEAD");
    roots.push(path);
  }
  for (const tree of roots) {
    const bin = join(tree, "orch-server-ts/node_modules/.bin");
    mkdirSync(bin, { recursive: true });
    for (const tool of ["tsup", "vitest"])
      writeFileSync(join(bin, tool), "#!/bin/sh\nexec sleep 0.1\n", { mode: 0o755 });
  }

  const dockerBin = join(root, "bin");
  mkdirSync(dockerBin);
  const log = join(root, "docker.log");
  writeFileSync(join(dockerBin, "docker"), [
    "#!/bin/sh",
    'echo "$*" >> "$DOCKER_LOG"',
    'case "$1" in',
    '  run) echo "bench-$$";;',
    '  port) echo "127.0.0.1:54321";;',
    "esac",
  ].join("\n"), { mode: 0o755 });
  const data = JSON.parse(execFileSync(process.execPath,
    [args[0], "--only", "C1", "--out", args.at(-2), ...roots],
    { env: { ...process.env, PATH: dockerBin + ":" + process.env.PATH, DOCKER_LOG: log } },
  ));
  assert.equal(data.runs[0].ok, true);
  const commands = readFileSync(log, "utf8").trim().split("\n");
  const started = commands.filter((line) => line.startsWith("run "));
  assert.equal(started.length, 4);
  for (const line of started)
    assert.match(line, /--label soulstream-test-harness=1 .*--tmpfs .*postgres:17-alpine/);
  const probed = commands.flatMap((line) => line.match(/^exec (bench-\d+) pg_isready /)?.slice(1) ?? []);
  const stopped = commands.flatMap((line) => line.match(/^rm -f -v (bench-\d+)$/)?.slice(1) ?? []);
  assert.equal(new Set(probed).size, 4);
  assert.deepEqual(stopped.sort(), probed.sort());
  assert.deepEqual(readdirSync(join(orch, "src")), []);
});
