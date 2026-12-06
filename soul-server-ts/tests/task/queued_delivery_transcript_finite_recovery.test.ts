import type { Logger } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";
import type { SSEEventPayload } from "../../src/engine/protocol.js";
import { buildDeliveryInputUuid } from "@soulstream/wire-schema/delivery";
import { ClaudeRuntimeStartupRecovery } from
  "../../src/runtime/claude_runtime_startup_recovery.js";
import { QueuedDeliveryTranscriptRecovery } from
  "../../src/task/queued_delivery_transcript_recovery.js";
import { TaskDeliveryConsumption } from
  "../../src/task/task_delivery_consumption.js";
import { TaskDeliveryTurnReceipt } from
  "../../src/task/task_delivery_turn_receipt.js";
import type { InterventionMessage, Task } from "../../src/task/task_models.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("queued transcript finite restart recovery", () => {
  it("returns input-pending identity once and does not reselect it in the same boot", async () => {
    const harness = makeHarness("input_pending");

    await afterRunnerRecovery(harness.startup);
    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(150);

    expect(harness.state()).toBe("pending");
    expect(harness.claimQueuedAfterNodeRestart).toHaveBeenCalledOnce();
    expect(harness.inspect).toHaveBeenCalledOnce();
    expect(harness.retryDeliveryAttempt).toHaveBeenCalledOnce();
    expect(harness.retryDeliveryAttempt).toHaveBeenCalledWith(
      harness.deliveryId,
      "startup-worker",
      "queued_transcript_input_pending",
      0,
    );
    expect(buildDeliveryInputUuid(harness.deliveryId)).toBe(harness.inputUuid);
    await harness.startup.stop();
  });

  it("consumes a transcript-completed delivery exactly once before retiring", async () => {
    const harness = makeHarness("completed");

    await afterRunnerRecovery(harness.startup);
    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(150);

    expect(harness.state()).toBe("consumed");
    expect(harness.claimQueuedAfterNodeRestart).toHaveBeenCalledOnce();
    expect(harness.inspect).toHaveBeenCalledOnce();
    expect(harness.markConsumed).toHaveBeenCalledOnce();
    expect(harness.retryDeliveryAttempt).not.toHaveBeenCalled();
    await harness.startup.stop();
  });

  it("dead-letters every expired absent follow-up before redelivery and skips them after restart", async () => {
    const deliveryIds = ["delivery-expired-a", "delivery-expired-b"];
    const rows = new Map(deliveryIds.map((deliveryId) => [deliveryId, {
      delivery_id: deliveryId,
      state: "claimed",
      aggregate_state: "pending",
      attempt_token: "startup-worker",
      caller_turn_id: null,
      target_receipt_id: null,
      delivered_at: null,
    } as SessionDeliveryRow]));
    const claimQueuedAfterNodeRestart = vi.fn()
      .mockResolvedValueOnce([...rows.values()])
      .mockResolvedValueOnce([]);
    const retryDeliveryAttempt = vi.fn(async (deliveryId: string) => {
      const row = rows.get(deliveryId)!;
      const terminal = {
        ...row,
        state: "uncertain",
        aggregate_state: "dead_letter",
        attempt_token: null,
      } as SessionDeliveryRow;
      rows.set(deliveryId, terminal);
      return terminal;
    });
    const redeliverContent = vi.fn(async () => undefined);
    const recovery = new QueuedDeliveryTranscriptRecovery({
      // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
      instructionReceipt: { lookup: async () => "not_applied" as const },
      deliveryRepository: {
        get: vi.fn(async (deliveryId: string) => rows.get(deliveryId) ?? null),
        markConsumed: vi.fn(async () => null),
        markUncertain: vi.fn(async () => null),
        retryDeliveryAttempt,
      },
      recoveryRepository: {
        claimQueuedAfterNodeRestart,
        markDeliveredFromTranscript: vi.fn(async () => null),
      },
      transcriptReceipt: {
        inspect: vi.fn(async (row: SessionDeliveryRow) => ({
          kind: "absent" as const,
          inputUuid: buildDeliveryInputUuid(row.delivery_id),
        })),
      },
      redeliverContent,
      logger: { warn: vi.fn() },
    }, "startup-worker");

    await expect(recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 2,
      settled: 2,
    });
    await expect(recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 0,
      settled: 0,
    });

    expect(retryDeliveryAttempt).toHaveBeenNthCalledWith(
      1,
      "delivery-expired-a",
      "startup-worker",
      "queued_transcript_redelivery_expired",
      0,
    );
    expect(retryDeliveryAttempt).toHaveBeenNthCalledWith(
      2,
      "delivery-expired-b",
      "startup-worker",
      "queued_transcript_redelivery_expired",
      0,
    );
    expect(redeliverContent).not.toHaveBeenCalled();
  });

  it("does not replay a live-consumed delivery when restart lands before turn terminal", async () => {
    const deliveryId = "delivery-live-consumed";
    let state: "queued" | "claimed" | "consumed" = "queued";
    let targetReceiptId: string | null = null;
    const row = (): SessionDeliveryRow => ({
      delivery_id: deliveryId,
      state,
      aggregate_state: state === "consumed" ? "consumed" : "pending",
      attempt_token: state === "claimed" ? "startup-worker" : null,
      target_receipt_id: targetReceiptId,
    }) as SessionDeliveryRow;
    const message: InterventionMessage = {
      text: "live steer already seen by the agent",
      user: "director",
      deliveryId,
      deliveryIntent: "human_live_steer",
      completionId: `message:${deliveryId}`,
      relationKey: `user_message:sess-live:${deliveryId}`,
    };
    const task: Task = {
      agentSessionId: "sess-live",
      prompt: "active turn",
      status: "running",
      createdAt: new Date("2026-09-02T00:00:00.000Z"),
      lastEventId: 8250,
      lastReadEventId: 0,
      interventionQueue: [],
    };
    const recordConsumed = vi.fn(async (
      _message: InterventionMessage,
      _task: Task,
      consumedTurnId?: string,
    ) => {
      state = "consumed";
      targetReceiptId = consumedTurnId ?? null;
    });
    const receipt = new TaskDeliveryTurnReceipt(
      new TaskDeliveryConsumption({
        recordRunnerHandoff: vi.fn(async () => undefined),
        recordTurnStarted: vi.fn(async () => undefined),
        recordConsumed,
        discardIfConsumed: vi.fn(async () => false),
        recordRuntimeFollowupRelationConsumed: vi.fn(async () => false),
        recordConsumptionFailure: vi.fn(async () => undefined),
        recordAdmissionFailure: vi.fn(async () => undefined),
      }, { warn: vi.fn() } as unknown as Logger),
      [],
    );

    await receipt.observe(task, {
      type: "assistant_message",
      content: "turn is active",
    } as SSEEventPayload);
    await receipt.register(message);

    const claimQueuedAfterNodeRestart = vi.fn(async () => {
      if (state !== "queued") return [];
      state = "claimed";
      return [row()];
    });
    const inspect = vi.fn(async () => ({
      kind: "absent" as const,
      inputUuid: buildDeliveryInputUuid(deliveryId),
    }));
    const redeliverContent = vi.fn(async () => undefined);
    const recovery = new QueuedDeliveryTranscriptRecovery({
      // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
      instructionReceipt: { lookup: async () => "not_applied" as const },
      deliveryRepository: {
        get: vi.fn(async () => row()),
        markConsumed: vi.fn(),
        retryDeliveryAttempt: vi.fn(),
        markUncertain: vi.fn(),
      },
      recoveryRepository: {
        claimQueuedAfterNodeRestart,
        markDeliveredFromTranscript: vi.fn(),
      },
      transcriptReceipt: { inspect },
      redeliverContent,
      logger: { warn: vi.fn() },
    }, "startup-worker");

    await expect(recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 0,
      settled: 0,
    });
    expect(state).toBe("consumed");
    expect(targetReceiptId).toBe("event:8250");
    expect(recordConsumed).toHaveBeenCalledOnce();
    expect(inspect).not.toHaveBeenCalled();
    expect(redeliverContent).not.toHaveBeenCalled();

    await receipt.consume(task);
    expect(recordConsumed).toHaveBeenCalledOnce();
  });

  it("does not replay a runtime follow-up consumed after active delivery", async () => {
    const deliveryId = "delivery-live-runtime-followup";
    let state: "queued" | "claimed" | "consumed" = "queued";
    let targetReceiptId: string | null = null;
    const row = (): SessionDeliveryRow => ({
      delivery_id: deliveryId,
      state,
      aggregate_state: state === "consumed" ? "consumed" : "pending",
      attempt_token: state === "claimed" ? "startup-worker" : null,
      target_receipt_id: targetReceiptId,
    }) as SessionDeliveryRow;
    const message: InterventionMessage = {
      text: "runtime follow-up already seen by the agent",
      user: "system",
      source: "claude_runtime_task_followup",
      deliveryId,
      deliveryIntent: "runtime_followup",
      completionId: `runtime:${deliveryId}`,
      relationKey: `runtime_task:sess-live:${deliveryId}`,
    };
    const task: Task = {
      agentSessionId: "sess-live",
      prompt: "active turn",
      status: "running",
      createdAt: new Date("2026-09-02T00:00:00.000Z"),
      lastEventId: 8250,
      lastReadEventId: 0,
      interventionQueue: [],
    };
    const recordConsumed = vi.fn(async (
      _message: InterventionMessage,
      _task: Task,
      consumedTurnId?: string,
    ) => {
      state = "consumed";
      targetReceiptId = consumedTurnId ?? null;
    });
    const receipt = new TaskDeliveryTurnReceipt(
      new TaskDeliveryConsumption({
        recordRunnerHandoff: vi.fn(async () => undefined),
        recordTurnStarted: vi.fn(async () => undefined),
        recordConsumed,
        discardIfConsumed: vi.fn(async () => false),
        recordRuntimeFollowupRelationConsumed: vi.fn(async () => false),
        recordConsumptionFailure: vi.fn(async () => undefined),
        recordAdmissionFailure: vi.fn(async () => undefined),
      }, { warn: vi.fn() } as unknown as Logger),
      [],
    );

    await receipt.register(message);
    await receipt.observe(task, {
      type: "assistant_message",
      content: "tool-boundary delivery was observed",
    } as SSEEventPayload);

    const claimQueuedAfterNodeRestart = vi.fn(async () => {
      if (state !== "queued") return [];
      state = "claimed";
      return [row()];
    });
    const inspect = vi.fn(async () => ({
      kind: "absent" as const,
      inputUuid: buildDeliveryInputUuid(deliveryId),
    }));
    const redeliverContent = vi.fn(async () => undefined);
    const recovery = new QueuedDeliveryTranscriptRecovery({
      // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
      instructionReceipt: { lookup: async () => "not_applied" as const },
      deliveryRepository: {
        get: vi.fn(async () => row()),
        markConsumed: vi.fn(),
        retryDeliveryAttempt: vi.fn(),
        markUncertain: vi.fn(),
      },
      recoveryRepository: {
        claimQueuedAfterNodeRestart,
        markDeliveredFromTranscript: vi.fn(),
      },
      transcriptReceipt: { inspect },
      redeliverContent,
      logger: { warn: vi.fn() },
    }, "startup-worker");

    await expect(recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 0,
      settled: 0,
    });
    expect(state).toBe("consumed");
    expect(targetReceiptId).toBe("event:8250");
    expect(recordConsumed).toHaveBeenCalledOnce();
    expect(inspect).not.toHaveBeenCalled();
    expect(redeliverContent).not.toHaveBeenCalled();
  });
});

function makeHarness(receiptKind: "input_pending" | "completed") {
  vi.useFakeTimers();
  const deliveryId = `delivery-${receiptKind}`;
  const inputUuid = buildDeliveryInputUuid(deliveryId);
  let state: "queued" | "claimed" | "pending" | "delivered" | "consumed" = "queued";
  let receiptId: string | null = null;
  const row = (): SessionDeliveryRow => ({
    delivery_id: deliveryId,
    state,
    aggregate_state: state === "consumed" ? "consumed" : "pending",
    attempt_token: state === "claimed" ? "startup-worker" : null,
    target_receipt_id: receiptId,
  }) as SessionDeliveryRow;
  const claimQueuedAfterNodeRestart = vi.fn(async () => {
    if (state !== "queued") return [];
    state = "claimed";
    return [row()];
  });
  const retryDeliveryAttempt = vi.fn(async () => {
    if (state !== "claimed") return null;
    state = "pending";
    return row();
  });
  const markDeliveredFromTranscript = vi.fn(async (
    _deliveryId: string,
    _attemptToken: string,
    assistantMessageUuid: string,
  ) => {
    if (state !== "claimed") return null;
    receiptId = `transcript:${assistantMessageUuid}`;
    state = "delivered";
    return row();
  });
  const markConsumed = vi.fn(async () => {
    if (state !== "delivered") return null;
    state = "consumed";
    return row();
  });
  const inspect = vi.fn(async () => receiptKind === "completed"
    ? {
        kind: "completed" as const,
        inputUuid,
        assistantMessageUuid: "assistant-restart-proof",
      }
    : { kind: "input_pending" as const, inputUuid });
  const queuedRecovery = new QueuedDeliveryTranscriptRecovery({
    // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
    instructionReceipt: { lookup: async () => "not_applied" as const },
    deliveryRepository: {
      get: vi.fn(async () => row()),
      markConsumed,
      retryDeliveryAttempt,
    },
    recoveryRepository: {
      claimQueuedAfterNodeRestart,
      markDeliveredFromTranscript,
      deferQueuedTranscriptCheck: vi.fn(async () => {
        state = "queued";
        return row();
      }),
    },
    transcriptReceipt: { inspect },
    logger: { warn: vi.fn() },
  } as never, "startup-worker");
  const startup = new ClaudeRuntimeStartupRecovery(
    {
      recoverQueuedDeliveries: () =>
        queuedRecovery.recoverAfterNodeRestart("node-a"),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      nodeId: "node-a",
    },
    50,
  );
  return {
    deliveryId,
    inputUuid,
    startup,
    state: () => state,
    claimQueuedAfterNodeRestart,
    inspect,
    markConsumed,
    retryDeliveryAttempt,
  };
}

async function afterRunnerRecovery(
  startup: ClaudeRuntimeStartupRecovery,
): Promise<void> {
  await startup.afterRunnerRecovery();
}
