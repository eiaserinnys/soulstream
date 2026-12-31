import type { Logger } from "pino";
import { describe, expect, it, vi } from "vitest";

import { attachClaudeResultReceiptMetadata } from
  "../../src/engine/claude_result_receipt_metadata.js";
import { attachClaudeToolResultReceiptMetadata } from
  "../../src/engine/claude_tool_result_receipt_metadata.js";
import type { SSEEventPayload } from "../../src/engine/protocol.js";
import { buildDeliveryInputUuid } from "@soulstream/wire-schema/delivery";
import { TaskDeliveryConsumption } from
  "../../src/task/task_delivery_consumption.js";
import { TaskDeliveryTurnReceipt } from
  "../../src/task/task_delivery_turn_receipt.js";
import type { InterventionMessage, Task } from "../../src/task/task_models.js";
import { makeTaskFixture, makeDeliveryRecorder } from "../helpers/task_fixture.js";

function makeTask(): Task {
  return makeTaskFixture({
    agentSessionId: "session-1",
    prompt: "turn",
    codexThreadId: "sdk-session-1",
    lastEventId: 41,
  });
}

function runtimeFollowup(): InterventionMessage {
  return {
    text: "background result",
    user: "system",
    source: "claude_runtime_task_followup",
    deliveryIntent: "runtime_followup",
    deliveryId: "88888888-8888-4888-8888-888888888888",
    relationKey: "runtime-relation",
    completionId: "runtime-completion",
  };
}

function makeHarness(
  interventions: InterventionMessage[] = [],
  onExplicitProofConsumed = vi.fn(),
) {
  const recorder = {
    ...makeDeliveryRecorder({
      recordRuntimeFollowupRelationConsumed: vi.fn().mockResolvedValue(true),
    }),
    deferWebhookBeforeTurn: vi.fn().mockResolvedValue(true),
  };
  const consumption = new TaskDeliveryConsumption(
    recorder,
    { warn: vi.fn() } as unknown as Logger,
  );
  return {
    recorder,
    receipt: new TaskDeliveryTurnReceipt(
      consumption,
      interventions,
      onExplicitProofConsumed,
    ),
    onExplicitProofConsumed,
  };
}

it.each([true, false])("defers a Claude webhook only with pre-model proof (%s)", async (inputNotSent) => {
  const intervention: InterventionMessage = {
    text: "webhook notice",
    user: "",
    source: "external",
    callerInfo: { source: "external", transport: "webhook" },
    deliveryIntent: "human_live_steer",
    deliveryId: "webhook-1",
    deliveryAttemptToken: "attempt-1",
  };
  const { recorder, receipt } = makeHarness([intervention]);
  const task = makeTask();
  await receipt.observe(task, {
    type: "error",
    fatal: true,
    error_code: "claude_rate_limit_stop_failure",
    message: "account limited",
    account_input_not_sent: inputNotSent,
    timestamp: 1,
  } as SSEEventPayload);
  await receipt.settleEndedTurn(task);
  if (inputNotSent) {
    expect(recorder.deferWebhookBeforeTurn)
      .toHaveBeenCalledExactlyOnceWith(intervention, "account limited", "before_model");
    expect(recorder.recordConsumed).not.toHaveBeenCalled();
  } else {
    expect(recorder.deferWebhookBeforeTurn).not.toHaveBeenCalled();
    expect(recorder.recordConsumed).toHaveBeenCalledOnce();
  }
});

async function observeTaskOutput(
  receipt: TaskDeliveryTurnReceipt,
  task: Task,
  envelope: Record<string, unknown>,
  options: { startName?: string; startId?: string; resultId?: string; error?: boolean } = {},
): Promise<void> {
  const startId = options.startId ?? "toolu-output";
  await receipt.observe(task, {
    type: "tool_start", tool_name: options.startName ?? "TaskOutput",
    tool_use_id: startId,
    tool_input: { task_id: "task-output", block: true, timeout: 60_000 },
    timestamp: 1,
  } as SSEEventPayload);
  const result = {
    type: "tool_result", tool_name: options.startName ?? "TaskOutput",
    tool_use_id: options.resultId ?? startId, result: "untrusted rendered output",
    is_error: options.error ?? false, timestamp: 2,
  } as SSEEventPayload;
  attachClaudeToolResultReceiptMetadata(result, { envelope });
  await receipt.observe(task, result);
}

describe("runtime_followup consumption proof", () => {
  it.each([
    "codex_usage_limit_exceeded",
    "claude_rate_limit_stop_failure",
  ])("usage-limit fatal error %s consumes an ordinary delivery", async (errorCode) => {
    const intervention: InterventionMessage = {
      text: "ordinary delivery",
      user: "agent",
      deliveryIntent: "human_live_steer",
      deliveryId: `delivery-${errorCode}`,
    };
    const { recorder, receipt } = makeHarness([intervention]);

    await receipt.observe(makeTask(), {
      type: "error",
      fatal: true,
      error_code: errorCode,
      message: "usage limit reached",
    } as SSEEventPayload);

    expect(recorder.recordTurnStarted).toHaveBeenCalledOnce();
    expect(recorder.recordConsumed).toHaveBeenCalledOnce();
    expect(receipt.hasConsumptionReceipt(intervention)).toBe(true);
  });

  it("fatal errors without a usage-limit code do not consume an ordinary delivery", async () => {
    const intervention: InterventionMessage = {
      text: "ordinary delivery",
      user: "agent",
      deliveryIntent: "human_live_steer",
      deliveryId: "delivery-unclassified-fatal",
    };
    const { recorder, receipt } = makeHarness([intervention]);

    await receipt.observe(makeTask(), {
      type: "error",
      fatal: true,
      message: "engine failed before dispatch",
    } as SSEEventPayload);

    expect(recorder.recordTurnStarted).not.toHaveBeenCalled();
    expect(recorder.recordConsumed).not.toHaveBeenCalled();
    expect(receipt.hasConsumptionReceipt(intervention)).toBe(false);
  });

  it("usage-limit fatal error does not consume an unregistered runtime_followup", async () => {
    const intervention = runtimeFollowup();
    const { recorder, receipt } = makeHarness([intervention]);

    await receipt.observe(makeTask(), {
      type: "error",
      fatal: true,
      error_code: "codex_usage_limit_exceeded",
      message: "usage limit reached",
    } as SSEEventPayload);

    expect(recorder.recordTurnStarted).not.toHaveBeenCalled();
    expect(recorder.recordConsumed).not.toHaveBeenCalled();
    expect(receipt.hasConsumptionReceipt(intervention)).toBe(false);
  });

  it.each(["input_material_manifest", "usage_observation"] as const)(
    "%s numeric metadata does not prove that a queued input was consumed",
    async (type) => {
      const intervention: InterventionMessage = {
        text: "queued human input",
        user: "agent",
        deliveryIntent: "human_live_steer",
        deliveryId: `delivery-${type}`,
      };
      const { recorder, receipt } = makeHarness([intervention]);
      const task = makeTask();

      await receipt.observe(task, { type } as unknown as SSEEventPayload);
      await receipt.consume(task);

      expect(recorder.recordTurnStarted).not.toHaveBeenCalled();
      expect(recorder.recordConsumed).not.toHaveBeenCalled();
      expect(receipt.hasConsumptionReceipt(intervention)).toBe(false);
    },
  );

  it("generic SSE와 settle consume로 runtime_followup을 소비하지 않는다", async () => {
    const intervention = runtimeFollowup();
    const { recorder, receipt } = makeHarness([intervention]);
    const task = makeTask();

    await receipt.observe(task, {
      type: "assistant_message",
      content: "unrelated",
      timestamp: 1,
    } as SSEEventPayload);
    await receipt.consume(task);

    expect(recorder.recordTurnStarted).not.toHaveBeenCalled();
    expect(recorder.recordConsumed).not.toHaveBeenCalled();
    expect(receipt.hasConsumptionReceipt(intervention)).toBe(false);
  });

  it("active delivery register 뒤의 turn receipt로 runtime_followup을 한 번 소비한다", async () => {
    const intervention = runtimeFollowup();
    const { recorder, receipt } = makeHarness();
    const task = makeTask();

    await receipt.observe(task, {
      type: "assistant_message",
      content: "before tool-boundary delivery",
      timestamp: 1,
    } as SSEEventPayload);
    await receipt.register(intervention);
    await receipt.consume(task);

    expect(recorder.recordTurnStarted).not.toHaveBeenCalled();
    expect(recorder.recordConsumed).not.toHaveBeenCalled();

    await receipt.observe(task, {
      type: "assistant_message",
      content: "after tool-boundary delivery",
      timestamp: 2,
    } as SSEEventPayload);
    expect(recorder.recordTurnStarted).toHaveBeenCalledOnce();
    expect(recorder.recordConsumed).toHaveBeenCalledOnce();

    const exact = { type: "result", success: true, output: "done" } as SSEEventPayload;
    attachClaudeResultReceiptMetadata(exact, {
      inputUuid: buildDeliveryInputUuid(intervention.deliveryId!),
    });
    await receipt.observe(task, exact);

    expect(recorder.recordTurnStarted).toHaveBeenCalledOnce();
    expect(recorder.recordConsumed).toHaveBeenCalledOnce();
    expect(receipt.hasConsumptionReceipt(intervention)).toBe(true);
  });

  it.each([
    "human_live_steer",
    "durable_next_turn",
    "completion_notification",
  ] as const)("keeps generic turn receipt behavior for %s", async (deliveryIntent) => {
    const intervention: InterventionMessage = {
      text: "ordinary delivery",
      user: "system",
      source: "contract-test",
      deliveryIntent,
      deliveryId: `delivery-${deliveryIntent}`,
      relationKey: `relation-${deliveryIntent}`,
      completionId: `completion-${deliveryIntent}`,
    };
    const { recorder, receipt } = makeHarness([intervention]);
    const task = makeTask();

    await receipt.observe(task, {
      type: "assistant_message",
      content: "model accepted the ordinary input",
      timestamp: 1,
    } as SSEEventPayload);
    await receipt.consume(task);

    expect(recorder.recordTurnStarted).toHaveBeenCalledOnce();
    expect(recorder.recordConsumed).toHaveBeenCalledOnce();
    expect(receipt.hasConsumptionReceipt(intervention)).toBe(true);
  });

  it("exact SDK Result input UUID만 대상 delivery를 소비한다", async () => {
    const intervention = runtimeFollowup();
    const { recorder, receipt } = makeHarness([intervention]);
    const task = makeTask();
    const foreign = { type: "result", success: true, output: "foreign" } as SSEEventPayload;
    attachClaudeResultReceiptMetadata(foreign, { inputUuid: "foreign-input" });
    await receipt.observe(task, foreign);
    expect(recorder.recordConsumed).not.toHaveBeenCalled();

    const exact = { type: "result", success: true, output: "done" } as SSEEventPayload;
    attachClaudeResultReceiptMetadata(exact, {
      inputUuid: buildDeliveryInputUuid(intervention.deliveryId!),
    });
    await receipt.observe(task, exact);

    expect(recorder.recordTurnStarted).toHaveBeenCalledOnce();
    expect(recorder.recordConsumed).toHaveBeenCalledOnce();
    expect(receipt.hasConsumptionReceipt(intervention)).toBe(true);
  });

  it.each([
    ["terminal", "completed", true, false, 1],
    ["still running", "running", true, false, 0],
    ["error", "completed", true, true, 0],
    ["foreground task", "completed", false, false, 1],
    ["background flag absent", "completed", undefined, false, 1],
    ["ambiguous tasks", "completed", true, false, 2],
    ["different tool", "completed", true, false, -1],
  ] as const)("SendMessage %s records only one matching terminal generation", async (_label, status, background, error, matches) => {
    const { recorder, receipt } = makeHarness();
    const task = makeTask();
    const entry = { taskId: "child", status, updatedAt: 1, ...(background === undefined ? {} : { isBackgrounded: background }), toolUseId: matches === -1 ? "other" : "send-1" };
    task.claudeRuntime = { updatedAt: 1, tasks: { child: entry } };
    if (matches === 2) task.claudeRuntime.tasks.other = { ...entry, taskId: "other" };
    await receipt.observe(task, { type: "tool_start", tool_name: "SendMessage", tool_use_id: "send-1", tool_input: {}, timestamp: 1 } as SSEEventPayload);
    await receipt.observe(task, { type: "tool_result", tool_name: "SendMessage", tool_use_id: "send-1", is_error: error, result: "report", timestamp: 2 } as SSEEventPayload);
    if (matches === 1) {
      expect(recorder.recordRuntimeFollowupRelationConsumed).toHaveBeenCalledWith(task, {
        kind: "exact_generation", taskId: "child", initiatingToolUseId: "send-1",
      }, "event:41");
    } else {
      expect(recorder.recordRuntimeFollowupRelationConsumed).not.toHaveBeenCalled();
    }
  });

  it("Agent final과 terminal TaskOutput만 pre-terminal relation proof로 기록한다", async () => {
    const { recorder, receipt } = makeHarness();
    const task = makeTask();
    await receipt.observe(task, {
      type: "tool_start",
      tool_name: "Agent",
      tool_use_id: "toolu-agent",
      tool_input: { run_in_background: true },
      timestamp: 1,
    } as SSEEventPayload);
    const agentResult = {
      type: "tool_result",
      tool_name: "Agent",
      tool_use_id: "toolu-agent",
      result: "done",
      is_error: false,
      timestamp: 2,
    } as SSEEventPayload;
    attachClaudeToolResultReceiptMetadata(agentResult, {
      envelope: { agentId: "task-agent" },
    });
    await receipt.observe(task, agentResult);

    await receipt.observe(task, {
      type: "tool_start",
      tool_name: "TaskOutput",
      tool_use_id: "toolu-lookup",
      tool_input: { task_id: "task-output", block: true, timeout: 60_000 },
      timestamp: 3,
    } as SSEEventPayload);
    const running = {
      type: "tool_result",
      tool_name: "TaskOutput",
      tool_use_id: "toolu-lookup",
      result: "<output>completed</output>",
      is_error: false,
      timestamp: 4,
    } as SSEEventPayload;
    attachClaudeToolResultReceiptMetadata(running, {
      envelope: {
        task_id: "task-output",
        retrieval_status: "timeout",
        status: "running",
        output: "completed",
      },
    });
    await receipt.observe(task, running);

    await receipt.observe(task, {
      type: "tool_start",
      tool_name: "TaskOutput",
      tool_use_id: "toolu-terminal",
      tool_input: { task_id: "task-output", block: true, timeout: 60_000 },
      timestamp: 5,
    } as SSEEventPayload);
    const terminal = {
      type: "tool_result",
      tool_name: "TaskOutput",
      tool_use_id: "toolu-terminal",
      result: "<output>running</output>",
      is_error: false,
      timestamp: 6,
    } as SSEEventPayload;
    attachClaudeToolResultReceiptMetadata(terminal, {
      envelope: {
        task_id: "task-output",
        retrieval_status: "success",
        status: "completed",
        output: "running",
      },
    });
    await receipt.observe(task, terminal);

    expect(recorder.recordRuntimeFollowupRelationConsumed).toHaveBeenCalledTimes(2);
    expect(recorder.recordRuntimeFollowupRelationConsumed.mock.calls[0]![1]).toEqual({
      kind: "exact_generation",
      taskId: "task-agent",
      initiatingToolUseId: "toolu-agent",
    });
    expect(recorder.recordRuntimeFollowupRelationConsumed.mock.calls[1]![1]).toEqual({
      kind: "task_output",
      taskId: "task-output",
    });
  });

  it.each(["completed", "killed"] as const)(
    "actual nested TaskOutput %s proof retires memory only after durable success",
    async (status) => {
      const { recorder, receipt, onExplicitProofConsumed } = makeHarness();
      const task = makeTask();
      let finishRecord!: (consumed: boolean) => void;
      recorder.recordRuntimeFollowupRelationConsumed.mockReturnValueOnce(
        new Promise<boolean>((resolve) => {
          finishRecord = resolve;
        }),
      );
      const observing = observeTaskOutput(receipt, task, {
        retrieval_status: "success",
        task: { task_id: "task-output", status, exitCode: status === "completed" ? 0 : null },
      });

      const proof = { kind: "task_output", taskId: "task-output" };
      await vi.waitFor(() => {
        expect(recorder.recordRuntimeFollowupRelationConsumed).toHaveBeenCalledOnce();
      });
      expect(onExplicitProofConsumed).not.toHaveBeenCalled();
      finishRecord(true);
      await observing;
      expect(recorder.recordRuntimeFollowupRelationConsumed).toHaveBeenCalledOnce();
      expect(recorder.recordRuntimeFollowupRelationConsumed).toHaveBeenCalledWith(
        task, proof, "event:41",
      );
      expect(onExplicitProofConsumed).toHaveBeenCalledOnce();
      expect(onExplicitProofConsumed).toHaveBeenCalledWith(proof);
    },
  );

  it.each([
    ["TaskStop alone", { retrieval_status: "success", task: {
      task_id: "task-output", status: "killed",
    } }, { startName: "TaskStop" }],
    ["wrong nested task", { retrieval_status: "success", task: {
      task_id: "other-task", status: "completed",
    } }, {}],
    ["timeout", { retrieval_status: "timeout", task: {
      task_id: "task-output", status: "completed",
    } }, {}],
    ["missing retrieval status", { task: {
      task_id: "task-output", status: "completed",
    } }, {}],
    ["nonterminal", { retrieval_status: "success", task: {
      task_id: "task-output", status: "running",
    } }, {}],
    ["error result", { retrieval_status: "success", task: {
      task_id: "task-output", status: "completed",
    } }, { error: true }],
    ["wrong result id", { retrieval_status: "success", task: {
      task_id: "task-output", status: "completed",
    } }, { resultId: "toolu-other" }],
  ] as const)("rejects %s as nested TaskOutput proof", async (_label, envelope, options) => {
    const { recorder, receipt, onExplicitProofConsumed } = makeHarness();
    await observeTaskOutput(receipt, makeTask(), envelope, options);

    expect(recorder.recordRuntimeFollowupRelationConsumed).not.toHaveBeenCalled();
    expect(onExplicitProofConsumed).not.toHaveBeenCalled();
  });

  it.each(["false", "throw"] as const)(
    "does not retire memory when nested TaskOutput durable recording returns %s",
    async (failure) => {
      const { recorder, receipt, onExplicitProofConsumed } = makeHarness();
      if (failure === "false") {
        recorder.recordRuntimeFollowupRelationConsumed.mockResolvedValueOnce(false);
      } else {
        recorder.recordRuntimeFollowupRelationConsumed.mockRejectedValueOnce(
          new Error("ledger unavailable"),
        );
      }
      await expect(observeTaskOutput(receipt, makeTask(), {
        retrieval_status: "success",
        task: { task_id: "task-output", status: "completed", exitCode: 0 },
      })).resolves.toBeUndefined();

      expect(recorder.recordRuntimeFollowupRelationConsumed).toHaveBeenCalledOnce();
      expect(onExplicitProofConsumed).not.toHaveBeenCalled();
    },
  );

  it("늦은 runtime register가 이전 generic event를 소비 증거로 재사용하지 않는다", async () => {
    const intervention = runtimeFollowup();
    const { recorder, receipt } = makeHarness();
    const task = makeTask();
    await receipt.observe(task, {
      type: "assistant_message",
      content: "unrelated",
      timestamp: 1,
    } as SSEEventPayload);
    await receipt.register(intervention);

    expect(recorder.recordTurnStarted).not.toHaveBeenCalled();
    expect(recorder.recordConsumed).not.toHaveBeenCalled();
  });

  it("늦은 runtime register는 앞서 관측한 exact Result UUID를 재사용한다", async () => {
    const intervention = runtimeFollowup();
    const { recorder, receipt } = makeHarness();
    const task = makeTask();
    const exact = { type: "result", success: true, output: "done" } as SSEEventPayload;
    attachClaudeResultReceiptMetadata(exact, {
      inputUuid: buildDeliveryInputUuid(intervention.deliveryId!),
    });

    await receipt.observe(task, exact);
    await receipt.register(intervention);

    expect(recorder.recordTurnStarted).toHaveBeenCalledOnce();
    expect(recorder.recordConsumed).toHaveBeenCalledOnce();
    expect(receipt.hasConsumptionReceipt(intervention)).toBe(true);
  });

  it("relation ledger write failure does not fabricate a consumption receipt", async () => {
    const intervention = runtimeFollowup();
    const { recorder, receipt } = makeHarness([intervention]);
    recorder.recordRuntimeFollowupRelationConsumed.mockRejectedValueOnce(
      new Error("ledger unavailable"),
    );
    const task = makeTask();
    await receipt.observe(task, {
      type: "tool_start",
      tool_name: "Agent",
      tool_use_id: "toolu-agent-failure",
      tool_input: { run_in_background: true },
      timestamp: 1,
    } as SSEEventPayload);
    const result = {
      type: "tool_result",
      tool_name: "Agent",
      tool_use_id: "toolu-agent-failure",
      result: "done",
      is_error: false,
      timestamp: 2,
    } as SSEEventPayload;
    attachClaudeToolResultReceiptMetadata(result, {
      envelope: { agentId: "task-agent-failure" },
    });

    await expect(receipt.observe(task, result)).resolves.toBeUndefined();
    expect(receipt.hasConsumptionReceipt(intervention)).toBe(false);
    expect(recorder.recordConsumed).not.toHaveBeenCalled();
  });
});
