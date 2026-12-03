import { spawn } from "node:child_process";

const KEPT_HALF_BYTES = 8 * 1024;

export interface ScriptRun {
  code: number | null;
  signal: NodeJS.Signals | null;
  interrupted: boolean;
  stdout: string;
  stderr: string;
  spawnError?: string;
}

export function runSequenceScript(
  argv: string[],
  options: { cwd: string; env: Record<string, string>; timeoutMs: number; signal: AbortSignal },
): Promise<ScriptRun> {
  return new Promise((resolve) => {
    const ownsProcessGroup = process.platform !== "win32";
    const child = spawn("python3", argv, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      detached: ownsProcessGroup,
    });
    const stdout = boundedCapture();
    const stderr = boundedCapture();
    let interrupted = false;
    const interrupt = () => {
      interrupted = true;
      if (child.pid === undefined) return;
      try {
        if (ownsProcessGroup) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(interrupt, options.timeoutMs);
    options.signal.addEventListener("abort", interrupt, { once: true });
    const finish = (end: Pick<ScriptRun, "code" | "signal" | "spawnError">) => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", interrupt);
      resolve({ ...end, interrupted, stdout: stdout.text(), stderr: stderr.text() });
    };
    child.stdout.on("data", stdout.push);
    child.stderr.on("data", stderr.push);
    child.once("error", (error) => finish({ code: null, signal: null, spawnError: error.message }));
    child.once("close", (code, signal) => finish({ code, signal }));
  });
}

function boundedCapture() {
  let head = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  let total = 0;
  return {
    push: (chunk: Buffer) => {
      total += chunk.length;
      const room = KEPT_HALF_BYTES - head.length;
      if (room > 0) head = Buffer.concat([head, chunk.subarray(0, room)]);
      if (chunk.length > room) tail = Buffer.concat([tail, chunk.subarray(room)]).subarray(-KEPT_HALF_BYTES);
    },
    text: () => (total > head.length + tail.length
      ? `${head.toString("utf8")}\n…(생략)…\n${tail.toString("utf8")}`
      : Buffer.concat([head, tail]).toString("utf8")),
  };
}
