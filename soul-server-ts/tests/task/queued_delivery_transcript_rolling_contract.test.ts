import { describe, expect, it, vi } from "vitest";

import {
  DELIVERY_INTENTS,
  type DeliveryIntent,
  type SessionDeliveryRow,
} from "@soulstream/wire-schema/session-delivery";
import { redeliverStoredDeliveryContent } from
  "../../src/task/delivery_row_intervention.js";
import type { AddInterventionParams } from "../../src/task/task_intervention_route.js";
import { hasLiveRunner } from "../../src/task/delivery_instruction_receipt.js";
import type { Task } from "../../src/task/task_models.js";
import { QueuedDeliveryTranscriptRecovery } from
  "../../src/task/queued_delivery_transcript_recovery.js";

type LedgerState = "claimed" | "delivered" | "consumed" | "queued";

function makeDeliveryRow(overrides: Partial<SessionDeliveryRow>): SessionDeliveryRow {
  return Object.assign(
    {
      delivery_id: "delivery-fixture",
      target_session_id: null,
      source_session_id: null,
      relation_key: "relation-fixture",
      completion_id: null,
      intent: "human_live_steer",
      source: "user_message",
      producer_kind: null,
      producer_id: null,
      producer_terminal_revision: null,
      parent_delivery_id: null,
      caller_turn_id: null,
      payload_hash: "hash-fixture",
      payload: {},
      state: "pending",
      aggregate_state: "pending",
      created_at: new Date(0),
      updated_at: new Date(0),
      claimed_at: null,
      dispatching_at: null,
      attempt_token: null,
      attempt_expires_at: null,
      attempt_count: 0,
      next_attempt_at: new Date(0),
      last_error: null,
      queued_at: null,
      delivered_at: null,
      consumed_at: null,
      superseded_at: null,
      superseded_terminal_revision: null,
      target_receipt_id: null,
      target_receipt_at: null,
      consumed_reason: null,
      dead_letter_reason: null,
      dead_lettered_at: null,
    } satisfies SessionDeliveryRow,
    overrides,
  );
}

describe("queued transcript recovery rolling contract", () => {
  it.each([false, true])("uses an attached runner's active execution (%s) to settle absent input", async (active) => {
    const redeliverContent = vi.fn(async () => undefined);
    const task = { runner: { dispatcher: { hasActiveExecution: () => active } } } as Task;
    const harness = makeDeferredHarness("absent", {
      redeliverContent,
      instructionVerdict: "unknown",
      hasLiveRunner: (row) => hasLiveRunner(row, () => task),
    });

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves
      .toEqual({ claimed: 1, settled: 1 });
    if (active) {
      expect(redeliverContent).not.toHaveBeenCalled();
      expect(harness.markUncertain).toHaveBeenCalledWith(
        "delivery-deferred", "rolling-worker", "runner_receipt_unknown",
      );
    } else {
      expect(redeliverContent).toHaveBeenCalledOnce();
      expect(harness.markUncertain).not.toHaveBeenCalled();
    }
  });

  it("redelivers an absent transcript when there is no live runner", async () => {
    const redeliverContent = vi.fn(async () => undefined);
    const harness = makeDeferredHarness("absent", { redeliverContent, instructionVerdict: "unknown", hasLiveRunner: false });
    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({ claimed: 1, settled: 1 });
    expect(redeliverContent).toHaveBeenCalledOnce();
    expect(harness.markUncertain).not.toHaveBeenCalled();
  });
  it.each([
    ["caller_turn_id", { caller_turn_id: "turn-existing" }],
    ["target_receipt_id", { target_receipt_id: "receipt-existing" }],
    ["delivered_at", { delivered_at: new Date("2026-09-01T00:00:00Z") }],
    ["no receipt", {}],
  ] as const)("derives transcript absence from preserved %s proof", async (
    _label,
    proof,
  ) => {
    const addIntervention = vi.fn(async () => ({ queued: true }));
    const row = makeDeliveryRow({
      delivery_id: "delivery-proof",
      target_session_id: "session-proof",
      attempt_token: "startup-proof",
      source: "user_message",
      intent: "human_live_steer",
      payload: { text: "keep this steer", user: "alice" },
      created_at: new Date("2026-09-01T00:00:00Z"),
      caller_turn_id: null,
      target_receipt_id: null,
      delivered_at: null,
      ...proof,
    });

    await redeliverStoredDeliveryContent(
      row,
      { addIntervention } as never,
      vi.fn(),
    );

    expect(addIntervention).toHaveBeenCalledWith(
      expect.objectContaining({
        targetContentReceiptAbsent: _label === "no receipt",
      }),
      expect.any(Function),
    );
  });

  it("routes a budgeted pending redelivery without its stale claim token", async () => {
    const addIntervention = vi.fn(async (_params: AddInterventionParams) => ({ queued: true }));
    const row = makeDeliveryRow({
      delivery_id: "delivery-pending-redelivery",
      target_session_id: "session-pending-redelivery",
      attempt_token: null,
      source: "claude_runtime_task_followup",
      intent: "runtime_followup",
      payload: { text: "follow up", user: "system" },
      created_at: new Date("2026-09-01T00:00:00Z"),
      caller_turn_id: null,
      target_receipt_id: null,
      delivered_at: null,
      state: "pending",
      aggregate_state: "pending",
    });

    await redeliverStoredDeliveryContent(
      row,
      { addIntervention } as never,
      vi.fn(),
    );

    expect(addIntervention).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryId: row.delivery_id,
        targetContentReceiptAbsent: true,
      }),
      expect.any(Function),
    );
    expect(vi.mocked(addIntervention).mock.calls[0]?.[0]?.deliveryAttemptToken)
      .toBeUndefined();
  });

  it("new soul converges with an old orch through the legacy delivered action", async () => {
    const harness = makeHarness("old_orch");

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 1,
    });
    await harness.assertExactlyOnce();
  });

  it("new soul converges with a new orch whose legacy response remains delivered", async () => {
    const harness = makeHarness("new_orch");

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 1,
    });
    await harness.assertExactlyOnce();
  });

  it("terminalizes transcript-absent input so reconnect cannot replay it", async () => {
    const harness = makeDeferredHarness("absent");

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 1,
    });
    expect(harness.markUncertain).toHaveBeenCalledWith(
      "delivery-deferred",
      "rolling-worker",
      "queued_transcript_input_absent",
    );
    expect(harness.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(harness.deferQueuedTranscriptCheck).not.toHaveBeenCalled();
  });

  it.each(DELIVERY_INTENTS)(
    "redelivers transcript-absent %s content without an intent exception",
    async (intent) => {
      const redeliverContent = vi.fn(async () => undefined);
      const harness = makeDeferredHarness("absent", {
        intent,
        redeliverContent,
      });

      await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves
        .toEqual({ claimed: 1, settled: 1 });
      expect(harness.retryDeliveryAttempt).toHaveBeenCalledWith(
        "delivery-deferred",
        "rolling-worker",
        "queued_transcript_redelivery_expired",
        0,
      );
      expect(redeliverContent).toHaveBeenCalledOnce();
      expect(redeliverContent).toHaveBeenCalledWith(expect.objectContaining({
        delivery_id: "delivery-deferred",
        intent,
        state: "pending",
        attempt_token: null,
      }));
      expect(harness.markUncertain).not.toHaveBeenCalled();
    },
  );

  it("spends one bounded redelivery admission for every absent row on each restart", async () => {
    const deliveryIds = ["delivery-a", "delivery-b"];
    const state = new Map(deliveryIds.map((deliveryId) => [deliveryId, "queued"]));
    const attempts = new Map(deliveryIds.map((deliveryId) => [deliveryId, 0]));
    const row = (deliveryId: string): SessionDeliveryRow => ({
      delivery_id: deliveryId,
      target_session_id: "session-batch",
      intent: "runtime_followup",
      source: "claude_runtime_task_followup",
      state: state.get(deliveryId),
      aggregate_state: "pending",
      attempt_token: state.get(deliveryId) === "claimed" ? "rolling-worker" : null,
      attempt_count: attempts.get(deliveryId),
      caller_turn_id: null,
      target_receipt_id: null,
      delivered_at: null,
    }) as SessionDeliveryRow;
    const claimQueuedAfterNodeRestart = vi.fn(async () => {
      const claimed = deliveryIds
        .filter((deliveryId) => state.get(deliveryId) === "queued")
        .map((deliveryId) => {
          state.set(deliveryId, "claimed");
          return row(deliveryId);
        });
      return claimed;
    });
    const retryDeliveryAttempt = vi.fn(async (deliveryId: string) => {
      expect(state.get(deliveryId)).toBe("claimed");
      attempts.set(deliveryId, (attempts.get(deliveryId) ?? 0) + 1);
      state.set(deliveryId, "pending");
      return row(deliveryId);
    });
    const redeliverContent = vi.fn(async (pending: SessionDeliveryRow) => {
      expect(pending.state).toBe("pending");
      expect(pending.attempt_token).toBeNull();
      state.set(pending.delivery_id, "queued");
    });
    const recovery = new QueuedDeliveryTranscriptRecovery({
      // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
      instructionReceipt: { lookup: async () => "not_applied" as const },
      deliveryRepository: {
        get: vi.fn(async (deliveryId: string) => row(deliveryId)),
        markConsumed: vi.fn(async () => null),
        markUncertain: vi.fn(async () => null),
        retryDeliveryAttempt,
      },
      recoveryRepository: {
        claimQueuedAfterNodeRestart,
        markDeliveredFromTranscript: vi.fn(async () => null),
      },
      transcriptReceipt: {
        inspect: vi.fn(async (claimed: SessionDeliveryRow) => ({
          kind: "absent" as const,
          inputUuid: `delivery:${claimed.delivery_id}`,
        })),
      },
      redeliverContent,
      logger: { warn: vi.fn() },
    }, "rolling-worker");

    await expect(recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 2,
      settled: 2,
    });
    await expect(recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 2,
      settled: 2,
    });

    expect(redeliverContent).toHaveBeenCalledTimes(4);
    expect(retryDeliveryAttempt).toHaveBeenCalledTimes(4);
    expect([...attempts.values()]).toEqual([2, 2]);
  });

  it("R34 skips transcript-absent replay when the live turn consumed the claimed delivery", async () => {
    const claimedRow = {
      delivery_id: "delivery-consumed-during-restart",
      intent: "runtime_followup",
      state: "claimed",
      aggregate_state: "pending",
      attempt_token: "rolling-worker",
      target_receipt_id: null,
    } as SessionDeliveryRow;
    let currentRow = claimedRow;
    const redeliverContent = vi.fn(async () => undefined);
    const retryDeliveryAttempt = vi.fn(async () => null);
    const recovery = new QueuedDeliveryTranscriptRecovery({
      // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
      instructionReceipt: { lookup: async () => "not_applied" as const },
      deliveryRepository: {
        get: vi.fn(async () => currentRow),
        markConsumed: vi.fn(async () => null),
        markUncertain: vi.fn(async () => null),
        retryDeliveryAttempt,
      },
      recoveryRepository: {
        claimQueuedAfterNodeRestart: vi.fn(async () => [claimedRow]),
        markDeliveredFromTranscript: vi.fn(async () => null),
      },
      transcriptReceipt: {
        inspect: vi.fn(async () => {
          currentRow = {
            ...claimedRow,
            state: "consumed",
            aggregate_state: "consumed",
            attempt_token: null,
            target_receipt_id: "event:260901",
          };
          return {
            kind: "absent" as const,
            inputUuid: "delivery:delivery-consumed-during-restart",
          };
        }),
      },
      redeliverContent,
      logger: { warn: vi.fn() },
    }, "rolling-worker");

    await expect(recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 1,
    });
    expect(redeliverContent).not.toHaveBeenCalled();
    expect(retryDeliveryAttempt).not.toHaveBeenCalled();
  });

  it("leaves an unsupported-backend delivery uncertain when the runner cannot say, instead of holding it pending", async () => {
    const redeliverContent = vi.fn(async () => undefined);
    const harness = makeDeferredHarness("unavailable", {
      redeliverContent,
      instructionVerdict: "unknown",
    });

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 1,
    });
    expect(harness.markUncertain).toHaveBeenCalledWith(
      "delivery-deferred",
      "rolling-worker",
      "runner_receipt_unknown",
    );
    // Neither redelivered nor parked in pending: nothing picks it up again.
    expect(harness.retryDeliveryAttempt).not.toHaveBeenCalled();
    expect(redeliverContent).not.toHaveBeenCalled();
    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 0,
      settled: 0,
    });
    expect(redeliverContent).not.toHaveBeenCalled();
  });

  it("returns a queued delivery to pending when the transcript read fails transiently", async () => {
    const claimedRow = {
      delivery_id: "delivery-deferred",
      intent: "human_live_steer",
      state: "claimed",
      aggregate_state: "pending",
      attempt_token: "rolling-worker",
    } as SessionDeliveryRow;
    const retryDeliveryAttempt = vi.fn(async () => ({
      ...claimedRow,
      state: "pending",
      attempt_token: null,
    }) as SessionDeliveryRow);
    const markUncertain = vi.fn(async () => null);
    const redeliverContent = vi.fn(async () => undefined);
    const recovery = new QueuedDeliveryTranscriptRecovery({
      // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
      instructionReceipt: { lookup: async () => "not_applied" as const },
      deliveryRepository: {
        get: vi.fn(async () => claimedRow),
        markConsumed: vi.fn(async () => null),
        markUncertain,
        retryDeliveryAttempt,
      },
      recoveryRepository: {
        claimQueuedAfterNodeRestart: vi.fn(async () => [claimedRow]),
        markDeliveredFromTranscript: vi.fn(async () => null),
      },
      transcriptReceipt: {
        inspect: vi.fn(async () => {
          throw new Error("session-data host blip");
        }),
      },
      redeliverContent,
      logger: { warn: vi.fn() },
    }, "rolling-worker");

    await expect(recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 0,
    });
    expect(retryDeliveryAttempt).toHaveBeenCalledWith(
      "delivery-deferred",
      "rolling-worker",
      "queued_transcript_read_failed:session-data host blip",
      0,
    );
    expect(markUncertain).not.toHaveBeenCalled();
    expect(redeliverContent).not.toHaveBeenCalled();
  });

  it("returns transcript-pending input to pending for reconnect reclaim", async () => {
    const harness = makeDeferredHarness("input_pending", { hasLiveRunner: false });

    await expect(harness.recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
      claimed: 1,
      settled: 0,
    });
    expect(harness.retryDeliveryAttempt).toHaveBeenCalledWith(
      "delivery-deferred",
      "rolling-worker",
      "queued_transcript_input_pending",
      0,
    );
    expect(harness.deferQueuedTranscriptCheck).not.toHaveBeenCalled();
  });
});

function makeDeferredHarness(
  receiptKind: "absent" | "input_pending" | "unavailable",
  options: {
    intent?: DeliveryIntent;
    redeliverContent?: (row: SessionDeliveryRow) => Promise<void>;
    instructionVerdict?: "applied" | "not_applied" | "unknown";
    hasLiveRunner?: boolean | ((row: SessionDeliveryRow) => boolean);
  } = {},
) {
  let claimable = true;
  const claimedRow = {
    delivery_id: "delivery-deferred",
    target_session_id: "session-deferred",
    intent: options.intent ?? "human_live_steer",
    state: "claimed",
    // A node began handing it to a runner before the restart.
    dispatching_at: new Date("2026-11-14T00:00:00Z"),
    attempt_token: "rolling-worker",
  } as SessionDeliveryRow;
  const retryDeliveryAttempt = vi.fn(async () => ({
    ...claimedRow,
    state: "pending",
    attempt_token: null,
  }) as SessionDeliveryRow);
  const markUncertain = vi.fn(async () => ({
    ...claimedRow,
    state: "uncertain",
    aggregate_state: "dead_letter",
    attempt_token: null,
  }) as SessionDeliveryRow);
  const deferQueuedTranscriptCheck = vi.fn(async () => ({
    ...claimedRow,
    state: "queued",
    attempt_token: null,
  }) as SessionDeliveryRow);
  const recovery = new QueuedDeliveryTranscriptRecovery({
    // Unless a case names a verdict, the runner "never received it" so the transcript path is unchanged.
    instructionReceipt: {
      lookup: async () => options.instructionVerdict ?? "not_applied",
    },
    ...(options.hasLiveRunner === undefined ? {} : {
      hasLiveRunner: typeof options.hasLiveRunner === "function"
        ? options.hasLiveRunner
        : () => options.hasLiveRunner,
    }),
    deliveryRepository: {
      get: vi.fn(async () => claimedRow),
      markConsumed: vi.fn(async () => null),
      markUncertain,
      retryDeliveryAttempt,
    },
    recoveryRepository: {
      claimQueuedAfterNodeRestart: vi.fn(async () => {
        if (!claimable) return [];
        claimable = false;
        return [claimedRow];
      }),
      markDeliveredFromTranscript: vi.fn(async () => null),
      deferQueuedTranscriptCheck,
    },
    transcriptReceipt: {
      inspect: vi.fn(async () => receiptKind === "unavailable"
        ? {
            kind: "unavailable" as const,
            inputUuid: "delivery:delivery-deferred",
            reason: "unsupported_backend",
          }
        : {
            kind: receiptKind,
            inputUuid: "delivery:delivery-deferred",
          }),
    },
    ...(options.redeliverContent
      ? { redeliverContent: options.redeliverContent }
      : {}),
    logger: { warn: vi.fn() },
  } as never, "rolling-worker");

  return {
    recovery,
    markUncertain,
    retryDeliveryAttempt,
    deferQueuedTranscriptCheck,
  };
}

function makeHarness(orchVersion: "old_orch" | "new_orch") {
  let state: LedgerState = "claimed";
  let receiptId: string | null = null;
  let deliveredTransitions = 0;
  let consumedTransitions = 0;
  let claimed = false;

  const row = (): SessionDeliveryRow => ({
    delivery_id: "delivery-rolling",
    relation_key: "relation-rolling",
    completion_id: "completion-rolling",
    parent_delivery_id: null,
    intent: "human_live_steer",
    source: "user_message",
    producer_kind: null,
    producer_id: null,
    producer_terminal_revision: null,
    target_session_id: "session-rolling",
    source_session_id: null,
    state,
    aggregate_state: state === "consumed" ? "consumed" : state === "delivered" ? "delivered" : "pending",
    payload_hash: "hash-rolling",
    payload: { text: "keep this steer", user: "alice", source: "user_message" },
    caller_turn_id: receiptId,
    target_receipt_id: receiptId,
    target_receipt_at: receiptId ? new Date("2026-08-24T15:50:09.000Z") : null,
    claimed_at: new Date("2026-08-24T15:50:08.000Z"),
    dispatching_at: null,
    delivered_at: state === "delivered" || state === "consumed"
      ? new Date("2026-08-24T15:50:09.000Z")
      : null,
    consumed_at: state === "consumed"
      ? new Date("2026-08-24T15:50:09.100Z")
      : null,
    consumed_reason: null,
    dead_letter_reason: null,
    dead_lettered_at: null,
    queued_at: null,
    attempt_token: state === "claimed" ? "rolling-worker" : null,
    attempt_expires_at: state === "claimed"
      ? new Date("2026-08-24T15:51:08.000Z")
      : null,
    attempt_count: 0,
    next_attempt_at: new Date("2026-08-24T15:50:08.000Z"),
    last_error: null,
    superseded_at: null,
    superseded_terminal_revision: null,
    created_at: new Date("2026-08-24T15:50:08.000Z"),
    updated_at: new Date("2026-08-24T15:50:09.100Z"),
  });

  const recoveryRepository = {
    claimQueuedAfterNodeRestart: vi.fn(async () => {
      if (claimed || state !== "claimed") return [];
      claimed = true;
      return [row()];
    }),
    claimRecoverableQueued: vi.fn(async () => []),
    markDeliveredFromTranscript: vi.fn(async (
      _deliveryId: string,
      _attemptToken: string,
      assistantMessageUuid: string,
    ) => {
      if (state !== "claimed") return null;
      receiptId = `transcript:${assistantMessageUuid}`;
      state = "delivered";
      deliveredTransitions += 1;
      const legacyResponse = row();
      if (orchVersion === "new_orch") {
        state = "consumed";
        consumedTransitions += 1;
      }
      return legacyResponse;
    }),
    markConsumedFromTranscript: vi.fn(async () => {
      throw new Error("unsupported operation: mark_consumed_from_transcript");
    }),
    deferQueuedTranscriptCheck: vi.fn(async () => {
      state = "queued";
      return row();
    }),
  };
  const deliveryRepository = {
    retryDeliveryAttempt: vi.fn(async () => null),
    markConsumed: vi.fn(async (_deliveryId: string, consumedTurnId: string) => {
      if (state !== "delivered" || consumedTurnId !== receiptId) return null;
      state = "consumed";
      consumedTransitions += 1;
      return row();
    }),
    get: vi.fn(async () => row()),
  };
  const recovery = new QueuedDeliveryTranscriptRecovery({
    // These suites exercise transcript proof; a runner that "never received it" leaves that path unchanged.
    instructionReceipt: { lookup: async () => "not_applied" as const },
    deliveryRepository,
    recoveryRepository,
    transcriptReceipt: {
      inspect: vi.fn(async () => ({
        kind: "completed" as const,
        inputUuid: "delivery:delivery-rolling",
        assistantMessageUuid: "assistant-rolling",
      })),
    },
    logger: { warn: vi.fn() },
  } as never, "rolling-worker");

  return {
    recovery,
    async assertExactlyOnce() {
      expect(state).toBe("consumed");
      expect(deliveredTransitions).toBe(1);
      expect(consumedTransitions).toBe(1);
      expect(recoveryRepository.markDeliveredFromTranscript).toHaveBeenCalledOnce();
      expect(recoveryRepository.markConsumedFromTranscript).not.toHaveBeenCalled();
      expect(deliveryRepository.retryDeliveryAttempt).not.toHaveBeenCalled();
      await expect(recovery.recoverAfterNodeRestart("node-a")).resolves.toEqual({
        claimed: 0,
        settled: 0,
      });
      expect(deliveredTransitions).toBe(1);
      expect(consumedTransitions).toBe(1);
    },
  };
}
