import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentProfile } from "@soulstream/agent-profile-contract";
import { buildModelPresetFallbackMetadataEntry } from "@soulstream/wire-schema/model-preset-fallbacks";
import type { SessionDB } from "../../src/db/session_db.js";
import type { SSEEventPayload } from "../../src/engine/protocol.js";
import type { ModelCatalog } from "../../src/model_catalog.js";
import { engineEventFrame } from "../../src/runner/frame_protocol.js";
import type { RunnerCommandDispatcher } from "../../src/runner/runner_command_dispatcher.js";
import type { TaskRunnerRuntime } from "../../src/runner/task_runner_runtime.js";
import { chooseSessionModelFallbackTarget } from "../../src/task/session_model_fallback.js";
import type { Task } from "../../src/task/task_models.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";
import { makeTaskExecutor } from "../helpers/task_executor_fixture.js";
import { makeClaudeEngine, makeTaskFixture } from "../helpers/task_fixture.js";
import { makeEventPersistenceTestDouble } from "./event_persistence_test_double.js";

const logger = pino({ level: "silent" });
const agent: AgentProfile = {
  id: "claude-default",
  name: "Claude Default",
  backend: "claude",
  workspace_dir: "/tmp/claude-default",
};
const resetsAt = "2026-12-31T00:00:00.000Z";

function stubAdvertisedPresets(): void {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockImplementation(async () => new Response(
    JSON.stringify({
      model_presets: [
        { id: "claude-sigma", available: false, weekly_headroom: null },
        { id: "codex-6.1-quebec", available: true, weekly_headroom: { remaining_percent: 80 } },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  )));
}

function makeCatalog(): Pick<ModelCatalog, "resolve"> {
  return {
    resolve: vi.fn((id: string) => ({
      id,
      label: id,
      backend: "codex" as const,
      model: `${id}-model`,
      env: {},
      supported_efforts: ["low" as const, "medium" as const, "high" as const],
    })),
  } as unknown as Pick<ModelCatalog, "resolve">;
}

function makeTask(): Task {
  return makeTaskFixture({
    agentSessionId: "pre-bootstrap-limit-session",
    profileId: agent.id,
    modelPreset: "claude-sigma",
    model: "claude-sigma-model",
    modelPresetBackend: "claude",
    recordedModelBackend: "claude",
    modelPresetEnv: {},
    metadata: [
      buildModelPresetFallbackMetadataEntry("claude-sigma", ["codex-6.1-quebec"]),
    ],
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pre-bootstrap limit error on runner event persistence", () => {
  it("persists the unpersisted pre-bootstrap error on the host and uses its ack before model fallback", async () => {
    const errorEvent = {
      type: "error",
      fatal: true,
      error_code: "claude_rate_limit_stop_failure",
      message: "Claude account pool exhausted",
      rate_limit_type: "seven_day",
      resets_at: resetsAt,
      timestamp: 1,
    } as unknown as SSEEventPayload;
    const persistenceDouble = makeEventPersistenceTestDouble();
    const db = {
      updateSession: vi.fn(async () => undefined),
      setClaudeSessionId: vi.fn(async () => undefined),
      getSession: vi.fn(async () => null),
    } as unknown as SessionDB;
    const broadcaster = {
      emitEventEnvelope: vi.fn(async () => undefined),
      emitSessionUpdated: vi.fn(async () => undefined),
    } as unknown as SessionBroadcaster;
    const dispatcherWaitForSessionAck = vi.fn(async () => 777);
    const dispatcher = {
      registrationId: vi.fn(() => "registration-pre-bootstrap"),
      prepareSession: vi.fn(async () => undefined),
      executeFrames: vi.fn(() => (async function* () {
        yield engineEventFrame(errorEvent, { unpersistedPreBootstrap: true });
      })()),
      waitForSessionAck: dispatcherWaitForSessionAck,
      interrupt: vi.fn(async () => true),
      close: vi.fn(async () => undefined),
      detachHost: vi.fn(async () => undefined),
      sendControlFrame: vi.fn(async () => true),
      requestContext: vi.fn(),
    } as unknown as RunnerCommandDispatcher;
    const runner: TaskRunnerRuntime = {
      engine: makeClaudeEngine(async function* () {}),
      dispatcher,
      eventPersistence: "runner",
    };
    const executor = makeTaskExecutor({
      db,
      persistence: persistenceDouble.persistence,
      broadcaster,
      logger,
    });
    const task = makeTask();

    await executor.startExecutionWithRunner(task, agent, runner);

    expect(task.status).toBe("error");
    expect(task.terminationReason).toBe("limit_hit");
    expect(task.pendingTerminationHint).toBe("limit_hit");
    expect(task.rateLimitStopInfo).toEqual({
      rateLimitType: "seven_day",
      resetsAt,
    });
    expect(persistenceDouble.enqueueEvent).toHaveBeenCalledWith(
      task.agentSessionId,
      expect.objectContaining({
        type: "error",
        error_code: "claude_rate_limit_stop_failure",
        rate_limit_type: "seven_day",
        resets_at: resetsAt,
      }),
      undefined,
      undefined,
    );
    expect(persistenceDouble.waitForSessionAck).toHaveBeenCalledWith(task.agentSessionId);
    expect(dispatcherWaitForSessionAck).not.toHaveBeenCalled();

    stubAdvertisedPresets();
    const target = await chooseSessionModelFallbackTarget(task, {
      nodeId: "node-pre-bootstrap",
      orch: {
        baseUrl: "https://orch.example.test",
        headers: { authorization: "Bearer test-token" },
      },
      modelCatalog: makeCatalog(),
      logger,
    });
    expect(target).toMatchObject({ modelPreset: "codex-6.1-quebec" });
  });
});
