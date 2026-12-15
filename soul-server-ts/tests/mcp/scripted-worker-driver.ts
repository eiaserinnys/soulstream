import { explicitTools, type HostDecision } from "../../src/security/host_access.js";
import { exec } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { AgentProfile } from "@soulstream/agent-profile-contract";
import pino from "pino";
import { ClaudeEngineAdapter, type ClaudeClient, type ClaudeRunOptions } from "../../src/engine/claude_adapter.js";
import { createInProcessTaskRunnerRuntime } from "../../src/runner/task_runner_runtime.js";
import { TaskEngineTurnRunner } from "../../src/task/task_engine_turn_runner.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

const runShell = promisify(exec);

/** A deterministic SDK substitute; the worker still resolves and forwards the real profile policy. */
export async function runScriptedWorker(agent: AgentProfile, file: string, decision?: HostDecision, observe?: (options: ClaudeRunOptions) => void) {
  const observations: string[] = [];
  const client: ClaudeClient = {
    async *runPersistent(options: ClaudeRunOptions) {
      observe?.(options);
      yield { type: "session", sessionId: "scripted-worker" };
      const permitted = (tool: string) =>
        !options.disallowedTools?.includes(tool)
        && (options.allowedTools === undefined || options.allowedTools.includes(tool));
      if (permitted("Bash")) {
        const { stdout } = await runShell("echo upgrade-regression", { cwd: agent.workspace_dir, env: options.env });
        observations.push(stdout.trim());
      }
      if (permitted("Write")) await writeFile(file, "worker-file", "utf8");
      if (permitted("Read")) observations.push(await readFile(file, "utf8"));
      yield { type: "result", success: true, output: "script complete" };
    },
    async interrupt() { return true; },
    async close() {},
  };
  const engine = new ClaudeEngineAdapter({ workspaceDir: agent.workspace_dir, agentId: agent.id, processEnv: observe ? { ATOM_API_KEY: "fixture" } : {}, client }, pino({ level: "silent" }));
  const runtime = createInProcessTaskRunnerRuntime(engine);
  const task = makeTaskFixture({ agentSessionId: "scripted-worker", prompt: "run scripted baseline", createdAt: new Date("2026-01-01T00:00:00Z"), callerInfo: { source: "browser", email: "pages@example.test" } });
  if (decision) {
    const tools = explicitTools(decision, agent.backend, agent, task);
    if (tools) task.explicitTools = tools;
  }
  try {
    for await (const _event of new TaskEngineTurnRunner({}).executeTurn({ task, agent, runner: runtime, input: { prompt: task.prompt } })) {
      // Drain the same worker turn used by a normal in-process session.
    }
  } finally { await engine.close(); }
  return observations;
}
