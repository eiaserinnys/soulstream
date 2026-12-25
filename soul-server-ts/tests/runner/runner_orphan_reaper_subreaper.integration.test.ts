import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import { RunnerOrphanReaper } from "../../src/runner/runner_orphan_reaper.js";

// Stands in for `systemd --user`: a child subreaper named "systemd" above a worker.
// Every job is orphaned by its launching shell, so this process adopts it.
const managerCode = `
import ctypes, json, os, subprocess, sys
libc = ctypes.CDLL(None, use_errno=True)
assert libc.prctl(36, 1, 0, 0, 0) == 0  # PR_SET_CHILD_SUBREAPER
assert libc.prctl(15, b"systemd", 0, 0, 0) == 0  # PR_SET_NAME
env = {k: v for k, v in os.environ.items() if k != "SOUL_RUNNER_OWNER"}
def start(marker=None):
    e = dict(env, SOUL_RUNNER_OWNER=marker) if marker else env
    return subprocess.Popen(["sleep", "60"], env=e).pid
def orphan(marker=None):
    e = dict(env, SOUL_RUNNER_OWNER=marker) if marker else env
    out = subprocess.run(["sh", "-c", "setsid sleep 60 >/dev/null 2>&1 & echo $!"], env=e, stdout=subprocess.PIPE)
    return int(out.stdout)
def owner(pid):
    with open(f"/proc/{pid}/stat") as f:
        return f"{pid}:linux-proc-{f.read().rsplit(')', 1)[1].split()[19]}"
runner, finished = start(), subprocess.Popen(["sleep", "60"], env=env)
finished_owner = owner(finished.pid)
finished.kill(); finished.wait()
print(json.dumps({"worker": start(), "runner": runner, "leftover": orphan(finished_owner),
                  "active": orphan(owner(runner)), "service": orphan()}), flush=True)
sys.stdin.read()
`;

type Pids = Record<"worker" | "runner" | "leftover" | "active" | "service", number>;

async function field(pid: number, name: string): Promise<string | undefined> {
  try {
    return new RegExp(`^${name}:\\s+(\\S+)`, "m").exec(await readFile(`/proc/${pid}/status`, "utf8"))?.[1];
  } catch { return undefined; }
}
const running = async (pid: number): Promise<boolean> => !["Z", undefined].includes(await field(pid, "State"));

describe.skipIf(process.platform !== "linux")("runner orphan reaper under a user service manager", () => {
  it("stops a finished runner's leftover and keeps active jobs and shared services", async () => {
    const manager = spawn("python3", ["-c", managerCode], { stdio: ["pipe", "pipe", "inherit"] });
    let pids: Pids | undefined;
    try {
      pids = await new Promise<Pids>((resolve, reject) => {
        manager.once("error", reject);
        manager.once("exit", () => reject(new Error("manager exited before starting jobs")));
        createInterface({ input: manager.stdout }).once("line", (line) => resolve(JSON.parse(line) as Pids));
      });
      const { worker, runner, leftover, active, service } = pids;
      for (const pid of [leftover, active, service]) expect(await field(pid, "PPid")).toBe(String(manager.pid));

      const signalled: number[] = [];
      const own = Object.values(pids);
      const reaper = new RunnerOrphanReaper({
        selfPid: worker,
        listPids: async () => own.map(String),
        kill: (pid, signal) => {
          if (!own.includes(pid)) throw new Error(`refused non-test pid ${pid}`);
          signalled.push(pid);
          process.kill(pid, signal);
        },
        logger: { info: vi.fn(), warn: vi.fn() },
      });
      await reaper.sweep();
      for (let n = 0; n < 100 && await running(leftover); n++) await delay(20);

      expect(signalled).toEqual([leftover]);
      expect(await running(leftover)).toBe(false);
      for (const pid of [worker, runner, active, service]) expect(await running(pid)).toBe(true);
    } finally {
      for (const pid of Object.values(pids ?? {})) {
        if (await running(pid)) process.kill(pid, "SIGKILL");
      }
      manager.kill("SIGKILL");
    }
  }, 30_000);
});
