import { writeFileSync } from "node:fs";
import { join } from "node:path";

import pino from "pino";
import { vi } from "vitest";

import { AgentProfileSource } from "../../src/agent_profile_source.js";

import { makeTempDirSync } from "./temp_dir.js";

/**
 * A real AgentProfileSource over a fake orchestrator whose stored value can change
 * while an earlier request, holding the previous value, is still in flight.
 */
export async function createSourceWithPendingRefresh() {
  const directory = makeTempDirSync("agent-profile-new-session-");
  const agentsConfigPath = join(directory, "agents.yaml");
  writeFileSync(agentsConfigPath, "agents:\n  - id: codex-default\n    name: Codex\n    backend: codex\n    workspace_dir: /tmp/codex\n");
  let allowedTools = ["Old"];
  let nowMs = Date.parse("2026-08-01T00:00:00.000Z");
  let hold = false;
  let release = () => {};
  const source = new AgentProfileSource({
    agentsConfigPath,
    cachePath: join(directory, "profiles.json"),
    runtimeUrl: "http://orch/api/agent-profiles/runtime",
    logger: pino({ level: "silent" }),
    now: () => new Date(nowMs),
    fetchRuntime: async () => {
      const response = { profiles: [{
        agent_id: "codex-default", name: "Codex", atom_contexts: [], default_preset: null, aliases: [],
        has_portrait: false, version: 1, updated_at: "2026-08-07T00:00:00.000Z",
        allowed_tools: allowedTools,
      }] };
      if (hold) {
        hold = false;
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return response;
    },
  });
  await source.initialize();
  nowMs += 60_000;
  hold = true;
  await source.resolve("codex-default");
  allowedTools = ["New"];
  return { source, releasePendingRefresh: () => release() };
}

export async function createSourceWithOutage(mode: "recover" | "fail" | "hang") {
  const directory = makeTempDirSync("agent-profile-outage-");
  const agentsConfigPath = join(directory, "agents.yaml");
  writeFileSync(agentsConfigPath, "agents:\n  - id: codex-default\n    name: Codex\n    backend: codex\n    workspace_dir: /tmp/codex\n");
  let attempts = 0;
  let notifyAttempt = () => {};
  const firstAttempt = new Promise<void>((resolve) => { notifyAttempt = resolve; });
  let online = true;
  const source = new AgentProfileSource({
    agentsConfigPath,
    cachePath: join(directory, "profiles.json"),
    runtimeUrl: "http://orch/api/agent-profiles/runtime",
    headers: { authorization: "Bearer test" },
    logger: pino({ level: "silent" }),
    fetchRuntime: async () => {
      if (!online) {
        attempts += 1;
        notifyAttempt();
        if (mode === "hang") return new Promise(() => {});
        if (mode === "fail" || attempts <= 2) throw new Error("connection refused");
      }
      return { profiles: [{
        agent_id: "codex-default", name: "Codex", atom_contexts: [], default_preset: null, aliases: [],
        has_portrait: false, version: 1, updated_at: "2026-08-07T00:00:00.000Z",
        allowed_tools: online ? ["Old"] : ["New"],
      }] };
    },
  });
  await source.initialize();
  online = false;
  return { source, firstAttempt, attempts: () => attempts };
}

/**
 * Drives fake timers until `outcome` settles. The retry timer (1s) is armed only after the real cache file
 * I/O of a failed attempt finishes, so each 1s step waits, on the real event loop, until one more retry timer
 * has been armed than steps taken. A hanging request never arms a retry timer, so it is stepped unconditionally.
 */
export async function advanceUntilSettled(
  outcome: PromiseLike<unknown>,
  { mode, giveUpAfterMs = 8_000 }: { mode: "recover" | "fail" | "hang"; giveUpAfterMs?: number },
): Promise<void> {
  const timerCalls = vi.spyOn(globalThis, "setTimeout");
  const retryTimersArmed = () => timerCalls.mock.calls.filter(([, delayMs]) => delayMs === 1_000).length;
  let settled = false;
  void Promise.resolve(outcome).then(() => { settled = true; }, () => { settled = true; });
  const giveUpAt = performance.now() + giveUpAfterMs;
  let steps = 0;
  try {
    while (!settled) {
      if (performance.now() > giveUpAt) throw new Error("outcome did not settle");
      if (mode === "hang" || retryTimersArmed() > steps) {
        steps += 1;
        await vi.advanceTimersByTimeAsync(1_000);
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  } finally { timerCalls.mockRestore(); }
}
