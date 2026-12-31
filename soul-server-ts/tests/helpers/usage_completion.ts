import { expect, vi } from "vitest";
import pino from "pino";
import { ClaudeEngineAdapter } from "../../src/engine/claude_adapter.js";
import { InProcessRunnerCommandDispatcher } from "../../src/runner/runner_command_dispatcher.js";
const usage = { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 2 };
const snapshot = {
  schema_version: 1,
  backend: "claude",
  provider: "claude",
  preset_id: null,
  requested_model: "claude-model-a",
  provider_attribution: "configured_alias",
} as const;
export async function completion(sessionId: string): Promise<unknown> {
  const client = {
    async *runPersistent() {
      yield { type: "complete" as const, model: "claude-model-a", usage, result: "done" };
    },
    async close() {},
    async interrupt() {
      return true;
    },
  };
  const engine = new ClaudeEngineAdapter(
    {
      workspaceDir: process.cwd(),
      processEnv: {},
      claudeAccountPoolEnabled: true,
      trackChildExit: true,
      persistentSessionRegistry: { acquire: () => client, close: vi.fn(), release: vi.fn(), reserve: vi.fn() },
      claudeAccountTurnPort: {
        select: async () => ({ account_id: "team-a", config_dir: "/accounts/a", available_count: 1 }),
        reject: vi.fn(),
        reportAuthFailure: vi.fn(),
        release: vi.fn(),
      },
    },
    pino({ level: "silent" }),
  );
  const dispatcher = new InProcessRunnerCommandDispatcher(engine);
  const frames = dispatcher.executeFrames({
    agentSessionId: sessionId,
    inputUuid: "input-a",
    prompt: "hello",
    model: "claude-model-a",
    claudeAccountPoolTarget: true,
    usage_snapshot: snapshot,
    execution_input: {
      schema_version: 1,
      command_id: null,
      input_id: "input-a",
      scope: "newly_observed_material",
      stage: "prepared",
      resumed: false,
      replayed: false,
      scope_match: "unverified",
      non_comparable_reasons: [],
      estimate_method: "utf16_chars_div4_ceil_v1",
      parts: [],
    },
  });
  let payload;
  for await (const frame of frames) {
    if (frame.kind === "engine_event" && frame.payload.type === "complete") payload = frame.payload;
  }
  await dispatcher.close();
  expect(payload).toMatchObject({ usage_account_id: "team-a", usage_snapshot: snapshot });
  return payload;
}
