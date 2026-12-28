import { deferred, hydrate, makeWorld, sessionRow } from "./card1266_request_cells_harness.js";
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
import { makeDeliveryRecorder } from "../helpers/task_fixture.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("queued transcript finite restart recovery", () => {
  it("refuses to confirm discard before boot recovery has finished", async () => {
    const held = deferred();
    const startup = new ClaudeRuntimeStartupRecovery({
      recoverQueuedDeliveries: async () => {
        await held.promise;
        return { claimed: 0, settled: 0 };
      },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      nodeId: "node-cell",
    });
    const world = makeWorld(sessionRow({ status: "error" }), {
      queuedDeliveryRecoveryComplete: () => startup.isQueuedDeliveryRecoveryComplete(),
    });
    const discard = () => world.manager.cancelTask("sess-cell", undefined, { discardQueued: true });

    expect(await discard()).toBe(false);
    const recovering = startup.afterRunnerRecovery();
    expect(await discard()).toBe(false);
    expect(world.getSession).not.toHaveBeenCalled();
    held.resolve();
    await recovering;
    expect(await discard()).toBe(true);
  });

  it("does not replay a delivery discarded by a worker stop after restart", async () => {
    const world = makeWorld(sessionRow({ status: "error" }));
    const task = await hydrate(world);
    const harness = makeHarness("input_pending");
    Object.assign(world.manager, { deliveryRepository: { markUncertain: harness.discard } });
    task.interventionQueue.push({ text: "retry", user: "browser", deliveryId: harness.deliveryId });
    expect(await world.manager.cancelTask(task.agentSessionId, undefined, { discardQueued: true })).toBe(true);
    expect(harness.discard).toHaveBeenCalledWith(harness.deliveryId, undefined, "session_queue_discarded");
    expect(task.interventionQueue).toEqual([]);
    await afterRunnerRecovery(harness.startup);
    await vi.advanceTimersByTimeAsync(150);
    expect(harness.claimQueuedAfterNodeRestart).toHaveBeenCalled();
    expect(harness.inspect).not.toHaveBeenCalled();
    expect(harness.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(harness.redeliverContent).not.toHaveBeenCalled();
    await harness.startup.stop();
  });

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

  it("consumes an input-pending delivery when the runner holding it is live", async () => {
    const harness = makeHarness("input_pending", { hasLiveRunner: true });

    await afterRunnerRecovery(harness.startup);
    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(150);

    expect(harness.state()).toBe("consumed");
    expect(harness.markConsumed).toHaveBeenCalledOnce();
    expect(harness.markConsumed).toHaveBeenCalledWith(
      harness.deliveryId,
      `runner_receipt:${harness.deliveryId}`,
    );
    expect(harness.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(harness.redeliverContent).not.toHaveBeenCalled();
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

  it.each([
    ["does not replay a live-consumed delivery when restart lands before turn terminal", {
      deliveryId: "delivery-live-consumed",
      message: {
        text: "live steer already seen by the agent",
        user: "director",
        deliveryIntent: "human_live_steer",
      },
      completionPrefix: "message",
      relationPrefix: "user_message",
      observation: "turn is active",
      observedBeforeRegister: true,
    }],
    ["does not replay a runtime follow-up consumed after active delivery", {
      deliveryId: "delivery-live-runtime-followup",
      message: {
        text: "runtime follow-up already seen by the agent",
        user: "system",
        source: "claude_runtime_task_followup",
        deliveryIntent: "runtime_followup",
      },
      completionPrefix: "runtime",
      relationPrefix: "runtime_task",
      observation: "tool-boundary delivery was observed",
      observedBeforeRegister: false,
    }],
  ] as const)("%s", async (_name, scenario) => {
    const { deliveryId } = scenario;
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
      ...scenario.message,
      deliveryId,
      completionId: `${scenario.completionPrefix}:${deliveryId}`,
      relationKey: `${scenario.relationPrefix}:sess-live:${deliveryId}`,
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
      new TaskDeliveryConsumption(makeDeliveryRecorder({ recordConsumed }), { warn: vi.fn() } as unknown as Logger),
      [],
    );

    const observe = () => receipt.observe(task, {
      type: "assistant_message",
      content: scenario.observation,
    } as SSEEventPayload);
    if (scenario.observedBeforeRegister) {
      await observe();
      await receipt.register(message);
    } else {
      await receipt.register(message);
      await observe();
    }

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

    if (scenario.observedBeforeRegister) {
      await receipt.consume(task);
      expect(recordConsumed).toHaveBeenCalledOnce();
    }
  });

  it("closes a no-live-runner absent queued row when the runner applied it", async () => {
    const harness = makeRunnerReceiptHarness({
      dispatchingAt: true,
      verdict: "applied",
    });

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 1,
    });
    expect(harness.redeliverContent).not.toHaveBeenCalled();
    expect(harness.markConsumed).toHaveBeenCalledWith(
      harness.deliveryId,
      `runner_receipt:${harness.deliveryId}`,
    );
  });

  it("redelivers a no-live-runner absent queued row when the runner never received it", async () => {
    const harness = makeRunnerReceiptHarness({
      dispatchingAt: true,
      verdict: "not_applied",
    });

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 1,
    });
    expect(harness.redeliverContent).toHaveBeenCalledOnce();
  });

  it("redelivers a no-live-runner absent queued row when the runner answer is unknown", async () => {
    const harness = makeRunnerReceiptHarness({
      dispatchingAt: true,
      verdict: "unknown",
    });

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 1,
    });
    expect(harness.redeliverContent).toHaveBeenCalledOnce();
    expect(harness.markUncertain).not.toHaveBeenCalled();
  });

  it("redelivers a no-live-runner absent queued row without asking when it was never dispatched", async () => {
    const harness = makeRunnerReceiptHarness({
      dispatchingAt: false,
      verdict: "applied",
    });

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 1,
    });
    expect(harness.lookup).not.toHaveBeenCalled();
    expect(harness.redeliverContent).toHaveBeenCalledOnce();
  });
});

function makeRunnerReceiptHarness(options: {
  dispatchingAt: boolean;
  verdict: "applied" | "not_applied" | "unknown";
}) {
  const deliveryId = "delivery-runner-receipt";
  const claimedRow = {
    delivery_id: deliveryId,
    state: "claimed",
    aggregate_state: "pending",
    attempt_token: "startup-worker",
    dispatching_at: options.dispatchingAt ? new Date("2026-11-14T00:00:00Z") : null,
    caller_turn_id: null,
    target_receipt_id: null,
    delivered_at: null,
  } as SessionDeliveryRow;
  const lookup = vi.fn(async () => options.verdict);
  const markConsumed = vi.fn(async (_deliveryId: string, receiptId: string) => ({
    ...claimedRow,
    state: "consumed" as const,
    aggregate_state: "consumed" as const,
    attempt_token: null,
    target_receipt_id: receiptId,
  }) as SessionDeliveryRow);
  const retryDeliveryAttempt = vi.fn(async () => ({
    ...claimedRow,
    state: "pending",
    attempt_token: null,
  }) as SessionDeliveryRow);
  const markUncertain = vi.fn(async () => null);
  const redeliverContent = vi.fn(async () => undefined);
  const recovery = new QueuedDeliveryTranscriptRecovery({
    instructionReceipt: { lookup },
    hasLiveRunner: () => false,
    deliveryRepository: {
      get: vi.fn(async () => claimedRow),
      markConsumed,
      markUncertain,
      retryDeliveryAttempt,
    },
    recoveryRepository: {
      claimQueuedAfterNodeRestart: vi.fn(async () => [claimedRow]),
      markDeliveredFromTranscript: vi.fn(async () => null),
    },
    transcriptReceipt: {
      inspect: vi.fn(async () => ({
        kind: "absent" as const,
        inputUuid: buildDeliveryInputUuid(deliveryId),
      })),
    },
    redeliverContent,
    logger: { warn: vi.fn() },
  }, "startup-worker");
  return {
    deliveryId,
    recovery,
    lookup,
    markConsumed,
    markUncertain,
    redeliverContent,
  };
}

function makeHarness(
  receiptKind: "input_pending" | "completed",
  options: { hasLiveRunner?: boolean } = {},
) {
  vi.useFakeTimers();
  const deliveryId = `delivery-${receiptKind}`;
  const inputUuid = buildDeliveryInputUuid(deliveryId);
  let state: "queued" | "claimed" | "pending" | "delivered" | "consumed" | "uncertain" = "queued";
  let receiptId: string | null = null;
  const row = (): SessionDeliveryRow => ({
    delivery_id: deliveryId,
    state,
    aggregate_state: state === "uncertain" ? "dead_letter" : state === "consumed" ? "consumed" : "pending",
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
  const markConsumed = vi.fn(async (_deliveryId: string, consumedTurnId: string) => {
    if (state !== "claimed" && state !== "delivered") return null;
    receiptId = consumedTurnId;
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
  const redeliverContent = vi.fn(async () => undefined);
  const queuedRecovery = new QueuedDeliveryTranscriptRecovery({
    // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
    instructionReceipt: { lookup: async () => "not_applied" as const },
    ...(options.hasLiveRunner === undefined ? {} : {
      hasLiveRunner: () => options.hasLiveRunner === true,
    }),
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
    redeliverContent,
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
    discard: vi.fn(async () => {
      state = "uncertain";
      return row();
    }),
    startup,
    state: () => state,
    claimQueuedAfterNodeRestart,
    inspect,
    markConsumed,
    retryDeliveryAttempt,
    redeliverContent,
  };
}

async function afterRunnerRecovery(
  startup: ClaudeRuntimeStartupRecovery,
): Promise<void> {
  await startup.afterRunnerRecovery();
}
