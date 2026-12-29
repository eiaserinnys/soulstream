import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { pss, guest, verdict } from "./bench-dev-loop.mjs";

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
test("requires both successful mixes within inclusive limits", () => {
  const rows = ["C1", "C2"].map((name) => ({
    name,
    ok: true,
    peakMemKiB: 28 * 2 ** 20,
    swapGrowthKiB: 0,
    peakCores: 15.7,
  }));
  assert.equal(verdict(rows), "PASS");
  assert.equal(verdict(rows.slice(1)), "INCOMPLETE");
  for (const patch of [
    { ok: false },
    { peakMemKiB: 29 * 2 ** 20 },
    { swapGrowthKiB: 1 },
    { peakCores: 16 },
  ])
    assert.equal(verdict([rows[0], { ...rows[1], ...patch }]), "HOLD");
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
  assert.equal(data.verdict, "INCOMPLETE");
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
  await exit;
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
