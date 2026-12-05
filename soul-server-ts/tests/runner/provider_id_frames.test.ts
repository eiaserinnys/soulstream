import { describe, expect, it } from "vitest";

import type { EngineExecuteParams, EnginePort } from "../../src/engine/protocol.js";
import {
  engineEventFrame,
  executeCommandFrame,
  parseRunnerCommandJsonRoundTrip,
} from "../../src/runner/frame_protocol.js";
import { InProcessRunnerCommandDispatcher } from "../../src/runner/runner_command_dispatcher.js";

const usageSnapshot = {
  schema_version: 1 as const,
  backend: "claude" as const,
  provider: "provider-a",
  preset_id: "preset-a",
  requested_model: "model-a",
  provider_attribution: "configured_alias" as const,
};

const executionInput = {
  schema_version: 1 as const,
  command_id: null,
  input_id: "input-1",
  scope: "newly_observed_material" as const,
  stage: "prepared" as const,
  resumed: false,
  replayed: false,
  scope_match: "unverified" as const,
  non_comparable_reasons: ["hidden_system_or_schema" as const],
  estimate_method: "utf16_chars_div4_ceil_v1" as const,
  parts: [],
};

describe("runner frames with an added provider", () => {
  it("keeps the provider id through serialization and stamps it on the result event", async () => {
    const parsed = parseRunnerCommandJsonRoundTrip(executeCommandFrame("command-a", {
      agentSessionId: "session-1", prompt: "hello", usage_snapshot: usageSnapshot,
      execution_input: executionInput,
    } as EngineExecuteParams));
    if (parsed.kind !== "execute") throw new Error("expected execute command");
    expect(parsed.params.usage_snapshot).toEqual(usageSnapshot);

    const engine: EnginePort = {
      backendId: "claude",
      workspaceDir: "/tmp/runner",
      async *execute() {},
      async executeToFrameChannel(_params, channel) {
        await channel.emit(engineEventFrame({ type: "result", success: true, timestamp: 1 } as never));
      },
      async intervene() {
        return { status: "not_delivered", mechanism: "unsupported", reason: "not_supported" };
      },
      async interrupt() { return true; },
      async close() {},
    };
    const dispatcher = new InProcessRunnerCommandDispatcher(engine);
    await dispatcher.dispatch(parsed);
    const payloads: unknown[] = [];
    for await (const frame of dispatcher.events("command-a")) {
      if (frame.kind === "engine_event") payloads.push(frame.payload);
    }
    expect(payloads).toContainEqual(expect.objectContaining({ type: "result", usage_snapshot: usageSnapshot }));
  });

  it.each(["Provider-A", "provider a"])("refuses the malformed provider id %j", (provider) => {
    expect(() => parseRunnerCommandJsonRoundTrip(executeCommandFrame("command-a", {
      agentSessionId: "session-1", prompt: "hello", usage_snapshot: { ...usageSnapshot, provider },
    } as EngineExecuteParams))).toThrow();
  });
});
