import { spawn } from "node:child_process";
import { MODEL_REASONING_EFFORTS, type DiscoveredModel } from "@soulstream/model-catalog";
import { commandShellSpawn } from "@soulstream/executable-path";

import { terminateProcessTree } from "../agent_login/process_control.js";
import { waitForChildExit } from "../claude_accounts/login_cli_helpers.js";

const EFFORT_SUFFIX = /-(minimal|low|medium|high|xhigh|max)$/;
const KILL_GRACE_MS = 2_000;

export async function discoverAntigravityModels(input: {
  run: (signal: AbortSignal) => Promise<string>;
  signal: AbortSignal;
}): Promise<DiscoveredModel[]> {
  return parseAntigravityModels(await input.run(input.signal));
}

/** `agy models` prints one `id<TAB>name` row per effort; `--model` and `--effort` take the two apart. */
function parseAntigravityModels(output: string): DiscoveredModel[] {
  const models = new Map<string, { label: string; efforts: Set<string> }>();
  for (const line of output.split(/\r?\n/)) {
    const [id = "", name] = line.split("\t").map((part) => part.trim());
    if (!id || name === undefined) continue;
    const effort = EFFORT_SUFFIX.exec(id)?.[1];
    const model = effort ? id.slice(0, -(effort.length + 1)) : id;
    const found = models.get(model)
      ?? { label: effort ? name.replace(/\s*\([^()]*\)$/, "") : name, efforts: new Set<string>() };
    if (effort) found.efforts.add(effort);
    models.set(model, found);
  }
  return [...models].map(([model, { label, efforts }]) => ({
    backend: "antigravity",
    model,
    ...(label ? { label } : {}),
    ...(efforts.size ? { supported_efforts: MODEL_REASONING_EFFORTS.filter((effort) => efforts.has(effort)) } : {}),
  }));
}

export function runAntigravityModelList(input: {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
}): (signal: AbortSignal) => Promise<string> {
  return async (signal) => {
    signal.throwIfAborted();
    const target = commandShellSpawn(input.command, ["models"]);
    const child = spawn(target.command, target.args, {
      cwd: input.cwd,
      env: input.env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...target.options,
    });
    const exit = waitForChildExit(child);
    const stop = (): void => { void terminateProcessTree(child, exit, KILL_GRACE_MS, KILL_GRACE_MS); };
    signal.addEventListener("abort", stop, { once: true });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
    child.stderr?.resume();
    try {
      return await new Promise<string>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) => {
          if (code === 0) resolve(output);
          else reject(new Error(`agy models exited with code ${code}`));
        });
      });
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };
}
