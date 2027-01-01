import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { NodeEventIngressController } from "../src/node/event_ingress_controller.js";
import { EventIngressProtocolConflict } from "../src/node/event_ingress_repository.js";
import type { EventAppendBatch } from "../src/node/event_ingress_types.js";

import { createSessionNotificationSink } from "../src/notifications/session_notification_sink.js";
import type { NodeRegistryEvent } from "../src/node/registry.js";

const STREAM_ID = "018f47b7-c6de-7d64-9c8d-0b62cbbb2e10";

describe("NodeEventIngressController", () => {
  it("serializes batches per connection and ACKs only after committed broadcast attempts", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const commitBatch = vi.fn(async (_nodeId: string, value: EventAppendBatch) => {
      order.push(`commit-${value.first_seq}`);
      if (value.first_seq === 1) await firstGate;
      return value.events.map((envelope) => ({
        envelope,
        eventId: envelope.source_seq + 100,
        duplicateReceipt: false,
      }));
    });
    const sent: Array<Record<string, unknown>> = [];
    const controller = createController({
      committer: { commitBatch },
      publish: () => order.push("broadcast"),
      send: (frame: Record<string, unknown>) => {
        order.push("ack");
        sent.push(frame);
      },
    });

    controller.enqueue(batch(1));
    controller.enqueue(batch(2));
    await vi.waitFor(() => expect(commitBatch).toHaveBeenCalledTimes(1));
    releaseFirst();
    await controller.drain();

    expect(order).toEqual([
      "commit-1", "broadcast", "ack",
      "commit-2", "broadcast", "ack",
    ]);
    expect(sent).toEqual([
      { type: "event_append_ack", stream_id: STREAM_ID, acked_through: 1,
        events: [{ source_seq: 1, event_id: 101 }] },
      { type: "event_append_ack", stream_id: STREAM_ID, acked_through: 2,
        events: [{ source_seq: 2, event_id: 102 }] },
    ]);
  });

  it("acknowledges rejected deferred messages without blocking later events", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "deferred_agent_message";
    value.events.push(...batch(2).events);
    const send = vi.fn();
    const commitBatch = vi.fn(async (_node: string, batch: EventAppendBatch) => batch.events.map(envelope => ({
      outcome: "committed" as const,
      envelope,
      eventId: 102,
      duplicateReceipt: false,
    })));
    const controller = createController({
      committer: { commitBatch, registerDeferredMessage: async () => "rejected" },
      send,
    });
    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();
    expect(commitBatch).toHaveBeenCalledWith("node-a", expect.objectContaining({
      events: [expect.objectContaining({ source_seq: 2 })],
    }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      acked_through: 2,
      events: [{ source_seq: 1, message_registration: "rejected" }, { source_seq: 2, event_id: 102 }],
    }));
  });

  it("does not re-publish a duplicate receipt", async () => {
    const value = batch(1);
    const publish = vi.fn();
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: true,
        }]),
      },
      publish,
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(publish).not.toHaveBeenCalled();
  });

  it("observes only committed fresh provider events before broadcasting and keeps ACK on callback failure", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "error";
    value.events[0]!.payload = {
      type: "error",
      error_code: "claude_rate_limit_stop_failure",
      rate_limit_type: "five_hour",
      resets_at: "2026-08-06T01:00:00.000Z",
    };
    const order: string[] = [];
    const sent: Array<Record<string, unknown>> = [];
    const errors: unknown[] = [];
    const onCommittedProviderEvent = vi.fn(() => {
      order.push("observe");
      throw new Error("observer failed");
    });
    const controller = createController({
      nodeId: "authenticated-node",
      committer: {
        commitBatch: vi.fn(async (nodeId: string) => {
          order.push(`commit-${nodeId}`);
          return [{ envelope: value.events[0]!, eventId: 101, duplicateReceipt: false }];
        }),
      },
      onCommittedProviderEvent,
      publish: () => order.push("broadcast"),
      send: (frame: Record<string, unknown>) => {
        if (frame.type === "event_append_ack") order.push("ack");
        sent.push(frame);
      },
      logError: (error: unknown) => errors.push(error),
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(onCommittedProviderEvent).toHaveBeenCalledWith({
      nodeId: "authenticated-node",
      eventType: "error",
      payload: value.events[0]!.payload,
      createdAt: "2026-08-06T00:00:00.000Z",
    });
    expect(order).toEqual(["commit-authenticated-node", "observe", "broadcast", "ack"]);
    expect(errors).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "event_append_ack", acked_through: 1 });
  });

  it("does not observe duplicate receipts or dead-lettered provider errors", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "error";
    value.events[0]!.payload = { type: "error", error_code: "codex_usage_limit_exceeded" };
    const onCommittedProviderEvent = vi.fn();
    const duplicate = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!, eventId: 101, duplicateReceipt: true,
        }]),
      },
      onCommittedProviderEvent,
    });
    duplicate.enqueue(value as unknown as Record<string, unknown>);
    await duplicate.drain();

    const deadLetter = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          outcome: "dead_lettered" as const,
          envelope: value.events[0]!,
          deadLetter: { code: "INVALID", reason: "invalid", rejectedAt: "2026-08-06T00:00:00.000Z", path: "payload" },
        }]),
      },
      onCommittedProviderEvent,
    });
    deadLetter.enqueue(value as unknown as Record<string, unknown>);
    await deadLetter.drain();

    expect(onCommittedProviderEvent).not.toHaveBeenCalled();
  });

  it("ingests one amplified structured result and its assistant/complete tail exactly once", async () => {
    const result = amplifiedStructuredToolResult();
    const resultJson = JSON.stringify(result);
    expect(Buffer.byteLength(resultJson, "utf8")).toBe(1_200_039);
    expect(createHash("sha256").update(resultJson).digest("hex"))
      .toBe("1eb55038aaf02601e56fc731b3f7c76a116e217be59a62c1e4d52c3362a161ff");

    const resultBatch = batch(1);
    resultBatch.events[0] = {
      ...resultBatch.events[0]!,
      event_type: "tool_result",
      payload: {
        type: "tool_result",
        tool_use_id: "tool-r57",
        tool_name: "mcp/soulstream/list_session_events",
        result,
        is_error: false,
      },
      searchable_text: null,
      payload_hash: "b".repeat(64),
    };
    const legacyBatch = structuredClone(resultBatch);
    (legacyBatch.events[0]!.payload as Record<string, unknown>).result = resultJson;
    expect(Buffer.byteLength(JSON.stringify(resultBatch), "utf8"))
      .toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(Buffer.byteLength(JSON.stringify(legacyBatch), "utf8"))
      .toBeGreaterThan(2 * 1024 * 1024);

    const tailBatch = batch(2);
    tailBatch.events = [
      {
        ...tailBatch.events[0]!,
        source_seq: 2,
        event_type: "assistant_message",
        payload: { type: "assistant_message", content: "result preserved" },
        searchable_text: "result preserved",
        payload_hash: "c".repeat(64),
      },
      {
        ...tailBatch.events[0]!,
        source_seq: 3,
        event_type: "complete",
        payload: { type: "complete", result: "result preserved" },
        searchable_text: null,
        payload_hash: "d".repeat(64),
      },
    ];

    const centralRows = new Map<number, {
      eventId: number;
      envelope: EventAppendBatch["events"][number];
    }>();
    const commitBatch = vi.fn(async (_nodeId: string, value: EventAppendBatch) =>
      value.events.map((envelope) => {
        const existing = centralRows.get(envelope.source_seq);
        if (existing) {
          expect(existing.envelope.payload_hash).toBe(envelope.payload_hash);
          return {
            envelope,
            eventId: existing.eventId,
            duplicateReceipt: true,
          };
        }
        const committed = {
          envelope,
          eventId: 100 + envelope.source_seq,
        };
        centralRows.set(envelope.source_seq, committed);
        return { ...committed, duplicateReceipt: false };
      }));
    const sent: Array<Record<string, unknown>> = [];
    const controller = createController({
      committer: { commitBatch },
      send: (frame: Record<string, unknown>) => sent.push(frame),
    });

    controller.enqueue(resultBatch as unknown as Record<string, unknown>);
    controller.enqueue(structuredClone(resultBatch) as unknown as Record<string, unknown>);
    await controller.drain();
    expect(commitBatch).toHaveBeenCalledTimes(1);
    controller.enqueue(resultBatch as unknown as Record<string, unknown>);
    controller.enqueue(tailBatch as unknown as Record<string, unknown>);
    await controller.drain();

    expect([...centralRows.values()].map(({ envelope }) => envelope.event_type)).toEqual([
      "tool_result",
      "assistant_message",
      "complete",
    ]);
    expect(
      (centralRows.get(1)?.envelope.payload as Record<string, unknown>).result,
    ).toEqual(result);
    expect(commitBatch).toHaveBeenCalledTimes(3);
    expect(sent.map((frame) => frame.acked_through)).toEqual([1, 1, 3]);
  });

  it("keeps the connection for a repository failure regardless of error type", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const close = vi.fn();
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => {
          throw new EventIngressProtocolConflict("hash differs");
        }),
      },
      send: (frame: Record<string, unknown>) => sent.push(frame),
      close,
    });

    controller.enqueue(batch(1));
    controller.enqueue(batch(1));
    await controller.drain();
    controller.stop();

    expect(sent).toEqual([expect.objectContaining({
      type: "error",
      status: 503,
      code: "EVENT_INGRESS_TRANSIENT_FAILURE",
    })]);
    expect(sent[0]).toMatchObject({
      stream_id: STREAM_ID,
      source_seq: 1,
      retryable: true,
    });
    expect(close).not.toHaveBeenCalled();
  });

  it("ACKs the resent tail again after a rejected window head is retried", async () => {
    let releaseTail!: () => void;
    const tailGate = new Promise<void>(resolve => { releaseTail = resolve; });
    let rejectedHead = false;
    let nextAck = 1;
    const committed = new Set<number>();
    const ackOrder: number[] = [];
    const controller = createController({
      committer: {
        async commitBatch(_nodeId: string, value: EventAppendBatch) {
          if (value.first_seq === 1 && !rejectedHead) {
            rejectedHead = true;
            throw new Error("database unavailable");
          }
          if (value.first_seq === 2) await tailGate;
          return value.events.map(envelope => {
            const seq = envelope.source_seq;
            const duplicateReceipt = committed.has(seq);
            committed.add(seq);
            return { envelope, eventId: seq + 100, duplicateReceipt };
          });
        },
      },
      send(frame: Record<string, unknown>) {
        if (frame.status === 503) return;
        const seq = Number(frame.acked_through);
        ackOrder.push(seq);
        // The worker ignores ACKs for later batches while its head is pending.
        if (seq === nextAck) nextAck += 1;
      },
    });
    for (const seq of [1, 2, 3, 4]) controller.enqueue(batch(seq));
    await vi.waitFor(() => expect(rejectedHead).toBe(true));
    for (const seq of [1, 2, 3, 4]) controller.enqueue(batch(seq));
    releaseTail();
    await controller.drain();

    expect(ackOrder).toEqual([2, 3, 4, 1, 2, 3, 4]);
    expect(nextAck).toBe(5);
  });

  it("dead-letters two deleted-session head events, warns, advances ACK, and keeps the connection", async () => {
    const value = batch(1);
    value.events.push({
      ...value.events[0]!,
      source_seq: 2,
      payload: { type: "assistant_message", content: "second" },
      payload_hash: "b".repeat(64),
    });
    const send = vi.fn();
    const close = vi.fn();
    const publish = vi.fn();
    const logWarn = vi.fn();
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => value.events.map((envelope) => ({
          outcome: "dead_lettered" as const,
          envelope,
          deadLetter: {
            code: "SESSION_NOT_FOUND" as const,
            reason: `session ${envelope.session_id} does not exist`,
            rejectedAt: "2026-08-13T00:00:00.000Z",
            path: `/dead-letter/${envelope.source_seq}.json`,
          },
        }))),
      },
      send,
      close,
      publish,
      logWarn,
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(send).toHaveBeenCalledWith({
      type: "event_append_ack",
      stream_id: STREAM_ID,
      acked_through: 2,
      events: [
        {
          source_seq: 1,
          dead_letter: {
            code: "SESSION_NOT_FOUND",
            reason: "session session-a does not exist",
            rejected_at: "2026-08-13T00:00:00.000Z",
          },
        },
        {
          source_seq: 2,
          dead_letter: {
            code: "SESSION_NOT_FOUND",
            reason: "session session-a does not exist",
            rejected_at: "2026-08-13T00:00:00.000Z",
          },
        },
      ],
    });
    expect(close).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(logWarn).toHaveBeenCalledTimes(2);
    expect(logWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "SESSION_NOT_FOUND",
        sourceSeq: 1,
        path: "/dead-letter/1.json",
      }),
      "Event ingress dead-lettered permanent failure",
    );
  });

  it("names the identity of a rejected stale-registration state event", async () => {
    const envelope = {
      ...batch(1).events[0]!,
      event_type: "metadata",
      registration_id: "registration-stale",
      session_effect: {
        kind: "terminal_transition" as const,
        status: "completed",
        termination_reason: "completed_ok",
        termination_detail: null,
        review_state: "not_required",
        updated_at: "2026-08-06T00:00:00.000Z",
      },
    };
    const logWarn = vi.fn();
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          outcome: "dead_lettered" as const,
          envelope,
          deadLetter: {
            code: "STALE_REGISTRATION" as const,
            reason: "event registration identity is not current",
            rejectedAt: "2026-08-13T00:00:00.000Z",
            path: "registration_id",
          },
          registrationMismatch: {
            eventRegistrationId: "registration-stale",
            sessionExecutionRegistrationId: null,
          },
        }]),
      },
      send: vi.fn(),
      close: vi.fn(),
      logWarn,
    });

    controller.enqueue(batch(1) as unknown as Record<string, unknown>);
    await controller.drain();

    expect(logWarn).toHaveBeenCalledWith({
      code: "STALE_REGISTRATION",
      nodeId: "node-a",
      streamId: STREAM_ID,
      sourceSeq: 1,
      sessionId: "session-a",
      path: "registration_id",
      eventType: "metadata",
      registrationId: "registration-stale",
      sessionExecutionRegistrationId: null,
      sessionEffectKind: "terminal_transition",
    }, "Event ingress rejected stale-registration state event (not recorded)");
  });

  it("logs a late event recorded from a previous registration at info level", async () => {
    const envelope = {
      ...batch(1).events[0]!,
      registration_id: "registration-stale",
    };
    const logInfo = vi.fn();
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          outcome: "committed" as const,
          envelope,
          eventId: 41,
          duplicateReceipt: false,
          registrationMismatch: {
            eventRegistrationId: "registration-stale",
            sessionExecutionRegistrationId: "registration-current",
          },
        }]),
      },
      send: vi.fn(),
      close: vi.fn(),
      logInfo,
    });

    controller.enqueue(batch(1) as unknown as Record<string, unknown>);
    await controller.drain();

    expect(logInfo).toHaveBeenCalledWith({
      nodeId: "node-a",
      streamId: STREAM_ID,
      sourceSeq: 1,
      sessionId: "session-a",
      eventType: "assistant_message",
      eventId: 41,
      registrationId: "registration-stale",
      sessionExecutionRegistrationId: "registration-current",
      sessionEffectKind: null,
    }, "Event ingress recorded late event from previous registration");
  });

  it("reports a transient repository failure once and leaves the resend to the node", async () => {
    const value = batch(1);
    const commitBatch = vi.fn().mockRejectedValue(
      Object.assign(new Error("database unavailable"), { code: "57P01" }),
    );
    const send = vi.fn();
    const close = vi.fn();
    const controller = createController({ committer: { commitBatch }, send, close });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await controller.drain();
    controller.stop();

    // The node holds the durable copy of this batch and is the only party that
    // may resend it. Retrying orch's in-memory copy makes two owners of one
    // retry: both eventually acknowledge, and the second ACK reaches a pump
    // that has already retired the batch ("event_append_ack has no in-flight
    // batch"). A received frame is processed exactly once.
    expect(commitBatch).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: "error",
      code: "EVENT_INGRESS_TRANSIENT_FAILURE",
      retryable: true,
      stream_id: STREAM_ID,
      source_seq: 1,
    }));
    // The connection stays up — that is what #760 set out to fix.
    expect(close).not.toHaveBeenCalled();
  });

  it("publishes the committed session effect before sending the ACK", async () => {
    const order: string[] = [];
    const value = batch(1);
    value.events[0]!.session_effect = {
      kind: "terminal_transition",
      status: "completed",
      termination_reason: "completed",
      termination_detail: null,
      review_state: "not_required",
      last_assistant_text: "fresh final answer",
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    const received: Array<Record<string, unknown>> = [];
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: false,
        }]),
      },
      receiveCommittedEvent: (message: Record<string, unknown>) => {
        received.push(message);
        return [];
      },
      publish: () => order.push("publish"),
      send: () => order.push("ack"),
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(received).toEqual([
      expect.objectContaining({ type: "event", agentSessionId: "session-a" }),
      {
        type: "session_updated",
        agentSessionId: "session-a",
        status: "completed",
        termination_reason: "completed",
        termination_detail: null,
        review_state: "not_required",
        last_assistant_text: "fresh final answer",
        updated_at: "2026-08-06T00:00:00.000Z",
        last_event_id: 101,
      },
    ]);
    expect(order.at(-1)).toBe("ack");
  });

  it("replays a lost auto-resume running transition exactly once after reconnect", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "metadata";
    value.events[0]!.payload = {
      type: "metadata",
      metadata_type: "session_status_transition",
      value: { status: "running", transition_id: "resume:7" },
    };
    value.events[0]!.session_effect = {
      kind: "running_transition",
      review_state: "not_required",
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    let commitCount = 0;
    const received: Array<Record<string, unknown>> = [];
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: commitCount++ > 0,
        }]),
      },
      receiveCommittedEvent: (message: Record<string, unknown>) => {
        received.push(message);
        return [];
      },
    });

    // The direct WebSocket status notification was lost. Only durable replay
    // reaches this controller, followed by the same batch after reconnect.
    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();
    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(received.filter((message) => message.type === "session_updated")).toEqual([{
      type: "session_updated",
      agentSessionId: "session-a",
      status: "running",
      termination_reason: null,
      termination_detail: null,
      review_state: "not_required",
      updated_at: "2026-08-06T00:00:00.000Z",
      last_event_id: 101,
    }]);
  });

  it("does not broadcast a session patch when an older last-message CAS loses", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "assistant_message";
    value.events[0]!.payload = { type: "assistant_message", content: "older" };
    value.events[0]!.session_effect = {
      kind: "last_message",
      last_message: {
        type: "assistant_message",
        preview: "older",
        timestamp: "2026-08-06T00:00:00.000Z",
      },
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    const received: Array<Record<string, unknown>> = [];
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: false,
          sessionEffectApplication: {
            applied: false,
            canonicalSession: null,
            canonicalLastMessage: {
              type: "assistant_message",
              eventId: 102,
              preview: "newer",
              timestamp: "2026-08-06T00:01:00.000Z",
            },
          },
        }]),
      },
      receiveCommittedEvent: (message: Record<string, unknown>) => {
        received.push(message);
        return [];
      },
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ type: "event", agentSessionId: "session-a" });
  });

  it("broadcasts exactly the canonical last-message materialization returned by DB", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "assistant_message";
    value.events[0]!.payload = { type: "assistant_message", content: "canonical" };
    value.events[0]!.session_effect = {
      kind: "last_message",
      last_message: {
        type: "assistant_message",
        preview: "untrusted worker value",
        timestamp: "2026-08-06T00:00:00.000Z",
      },
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    const stored = {
      type: "assistant_message" as const,
      eventId: 101,
      preview: "canonical",
      timestamp: "2026-08-06T00:00:00.000Z",
    };
    const received: Array<Record<string, unknown>> = [];
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: false,
          sessionEffectApplication: {
            applied: true,
            canonicalSession: null,
            canonicalLastMessage: stored,
          },
        }]),
      },
      receiveCommittedEvent: (message: Record<string, unknown>) => {
        received.push(message);
        return [];
      },
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(received.at(-1)).toMatchObject({
      type: "session_updated",
      last_message: stored,
      updated_at: stored.timestamp,
      last_event_id: 101,
    });
  });

  it("publishes the feed watermark with the semantic session patch", async () => {
    const value = batch(1);
    value.events[0]!.session_effect = {
      kind: "last_message",
      last_message: {
        type: "assistant_message",
        preview: "canonical",
        timestamp: "2026-08-06T00:00:00.000Z",
      },
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    const received: Array<Record<string, unknown>> = [];
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: false,
          feedLastEventId: 101,
          sessionEffectApplication: {
            applied: true,
            canonicalSession: null,
            canonicalLastMessage: {
              type: "assistant_message" as const,
              preview: "canonical",
              timestamp: "2026-08-06T00:00:00.000Z",
            },
          },
        }]),
      },
      receiveCommittedEvent: (message: Record<string, unknown>) => {
        received.push(message);
        return [];
      },
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(received.at(-1)).toMatchObject({
      type: "session_updated",
      agentSessionId: "session-a",
      last_event_id: 101,
      feed_last_event_id: 101,
    });
  });

  it("projects and ACKs the canonical terminal row when running receipt CAS is rejected", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "metadata";
    value.events[0]!.session_effect = {
      kind: "running_transition",
      review_state: "acknowledged",
      expected_terminal_event_id: 999,
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    const received: Array<Record<string, unknown>> = [];
    const sent: Array<Record<string, unknown>> = [];
    const canonicalSession = {
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      review_state: "needs_review",
      last_assistant_text: "done",
      termination_event_id: 41,
      updated_at: "2026-08-06T00:01:00.000Z",
      last_event_id: 101,
    };
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: false,
          sessionEffectApplication: {
            applied: false,
            canonicalSession,
          },
        }]),
      },
      receiveCommittedEvent: (message: Record<string, unknown>) => {
        received.push(message);
        return [];
      },
      send: (frame: Record<string, unknown>) => sent.push(frame),
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(received.at(-1)).toEqual({
      type: "session_updated",
      agentSessionId: "session-a",
      ...canonicalSession,
    });
    expect(sent.at(-1)).toEqual({
      type: "event_append_ack",
      stream_id: STREAM_ID,
      acked_through: 1,
      events: [{
        source_seq: 1,
        event_id: 101,
        effect_application: {
          applied: false,
          canonical_session: canonicalSession,
        },
      }],
    });
  });

  it("ACKs a machine rejection with its rejection reason and canonical session", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "metadata";
    value.events[0]!.session_effect = {
      kind: "running_transition",
      review_state: "needs_review",
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    const canonicalSession = {
      status: "interrupted",
      termination_reason: "killed",
      termination_detail: null,
      review_state: "needs_review",
      last_assistant_text: null,
      termination_event_id: null,
      updated_at: "2026-08-06T00:00:00.000Z",
      last_event_id: 100,
    };
    const sent: Array<Record<string, unknown>> = [];
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: false,
          sessionEffectApplication: {
            applied: false,
            canonicalSession,
            rejectionReason: "worktree_busy",
          },
        }]),
      },
      send: (frame: Record<string, unknown>) => sent.push(frame),
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(sent.at(-1)).toEqual({
      type: "event_append_ack",
      stream_id: STREAM_ID,
      acked_through: 1,
      events: [{
        source_seq: 1,
        event_id: 101,
        effect_application: {
          applied: false,
          canonical_session: canonicalSession,
          rejection_reason: "worktree_busy",
        },
      }],
    });
  });

  it("replays a stored rejection reason for a resent attempt", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "metadata";
    value.events[0]!.session_effect = {
      kind: "running_transition",
      review_state: "needs_review",
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    const canonicalSession = {
      status: "interrupted",
      termination_reason: "killed",
      termination_detail: null,
      review_state: "needs_review",
      last_assistant_text: null,
      termination_event_id: null,
      updated_at: "2026-08-06T00:00:00.000Z",
      last_event_id: 100,
    };
    const sent: Array<Record<string, unknown>> = [];
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: true,
          sessionEffectApplication: {
            applied: false,
            canonicalSession,
            rejectionReason: "already_terminal",
          },
        }]),
      },
      send: (frame: Record<string, unknown>) => sent.push(frame),
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(sent.at(-1)).toMatchObject({
      events: [{
        source_seq: 1,
        event_id: 101,
        effect_application: {
          applied: false,
          canonical_session: canonicalSession,
          rejection_reason: "already_terminal",
        },
      }],
    });
  });

  it("pushes only a newly applied termination, even when later updates repeat the error", async () => {
    const notifySession = vi.fn();
    const sink = createSessionNotificationSink({
      resolveSession: async () => ({ email: "user@example.test", ownsFailure: false, child: false }),
      findFolder: () => null, notifier: { notifySession },
    });
    for (const [eventId, duplicateReceipt, applied, terminationId, webhookWaiting] of [
      [101, false, true, 101], [101, true, true, 101], [102, false, false, 101],
      [103, false, true, 101], [104, false, true, 104], [105, false, true, 105, true], [106, false, true, 106, true],
      [107, false, true, 107, true],
    ] as const) {
      const value = batch(1);
      if (webhookWaiting) {
        value.events[0]!.event_type = "session_ended";
        value.events[0]!.payload = { type: "session_ended", status: "error", termination_reason: "auth_required", waiting_for_webhook_retry: true,
          refused_webhook_ids: [eventId === 107 ? "webhook-2" : "webhook-1"] };
      }
      const events: NodeRegistryEvent[] = [];
      const controller = createController({
        committer: { commitBatch: async () => [{
          envelope: value.events[0], eventId, duplicateReceipt,
          sessionEffectApplication: { applied, canonicalSession: {
            status: "error", termination_reason: webhookWaiting ? "auth_required" : "error_aborted",
            termination_event_id: terminationId, last_event_id: eventId,
          } },
        }] },
        receiveCommittedEvent: (data: Record<string, unknown>) => data.type === "session_updated"
          ? [{ type: "node_session_session_updated", nodeId: "node-a", committedIngress: true, data }] : [],
        publish: (updates: NodeRegistryEvent[]) => events.push(...updates),
      });
      controller.enqueue(value as unknown as Record<string, unknown>);
      await controller.drain();
      if (webhookWaiting) {
        expect(events.filter(event => event.type === "node_session_session_updated")).toHaveLength(1);
      } else {
        expect(events).toHaveLength(1);
      }
      await sink(events);
    }
    const id = batch(1).events[0]!.session_id;
    expect(notifySession.mock.calls.map(([input]) => input.dedupeKey)).toEqual([
      `session-error:${id}:101`, `session-error:${id}:104`, "webhook-failure:webhook-1", "webhook-failure:webhook-2",
    ]);
  });

  it("projects a terminal effect into session cache before publishing session_ended", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "session_ended";
    value.events[0]!.payload = {
      type: "session_ended",
      status: "completed",
      termination_reason: "completed_ok",
    };
    value.events[0]!.session_effect = {
      kind: "terminal_transition",
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      review_state: "not_required",
      last_assistant_text: "fresh final answer",
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    const session = { last_assistant_text: "previous turn" };
    const completionBodies: string[] = [];
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: false,
        }]),
      },
      receiveCommittedEvent: (message: Record<string, unknown>) => {
        if (message.type === "session_updated") {
          session.last_assistant_text = String(message.last_assistant_text ?? "");
          return [{ type: "node_session_session_updated", nodeId: "node-a", data: message }];
        }
        return [{ type: "node_session_event", nodeId: "node-a", data: message }];
      },
      publish: (events: Array<{ type: string }>) => {
        if (events.some((event) => event.type === "node_session_event")) {
          completionBodies.push(session.last_assistant_text);
        }
      },
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(completionBodies).toEqual(["fresh final answer"]);
  });

  it("clears stale final text before publishing when a legacy terminal effect omits it", async () => {
    const value = batch(1);
    value.events[0]!.event_type = "session_ended";
    value.events[0]!.payload = {
      type: "session_ended",
      status: "completed",
      termination_reason: "completed_ok",
    };
    value.events[0]!.session_effect = {
      kind: "terminal_transition",
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      review_state: "not_required",
      updated_at: "2026-08-06T00:00:00.000Z",
    };
    const session: { last_assistant_text: string | null; last_message: { preview: string } } = {
      last_assistant_text: "previous turn",
      last_message: { preview: "fallback preview" },
    };
    const completionBodies: string[] = [];
    const controller = createController({
      committer: {
        commitBatch: vi.fn(async () => [{
          envelope: value.events[0]!,
          eventId: 101,
          duplicateReceipt: false,
        }]),
      },
      receiveCommittedEvent: (message: Record<string, unknown>) => {
        if (message.type === "session_updated") {
          if ("last_assistant_text" in message) {
            session.last_assistant_text = message.last_assistant_text as string | null;
          }
          return [{ type: "node_session_session_updated", nodeId: "node-a", data: message }];
        }
        return [{ type: "node_session_event", nodeId: "node-a", data: message }];
      },
      publish: (events: Array<{ type: string }>) => {
        if (events.some((event) => event.type === "node_session_event")) {
          completionBodies.push(session.last_assistant_text || session.last_message.preview);
        }
      },
    });

    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();

    expect(completionBodies).toEqual(["fallback preview"]);
  });

  it("rejects malformed typed effects before the repository", async () => {
    const commitBatch = vi.fn();
    const close = vi.fn();
    const controller = createController({ committer: { commitBatch }, close });
    const invalid = batch(1) as unknown as Record<string, unknown>;
    const events = invalid.events as Array<Record<string, unknown>>;
    events[0]!.session_effect = { kind: "set_backend_session_id" };

    controller.enqueue(invalid);
    await controller.drain();

    expect(commitBatch).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(1008, "event_ingress:INVALID_BATCH");
  });

  it("rejects non-contiguous batches before calling the repository", async () => {
    const commitBatch = vi.fn();
    const sent: Array<Record<string, unknown>> = [];
    const close = vi.fn();
    const controller = createController({
      committer: { commitBatch },
      send: (frame: Record<string, unknown>) => sent.push(frame),
      close,
    });
    const invalid = batch(1);
    invalid.events[0]!.source_seq = 2;

    controller.enqueue(invalid as unknown as Record<string, unknown>);
    await controller.drain();

    expect(commitBatch).not.toHaveBeenCalled();
    expect(sent[0]).toMatchObject({ status: 400, code: "EVENT_INGRESS_INVALID" });
    expect(close).toHaveBeenCalledWith(1008, "event_ingress:INVALID_BATCH");
  });

  it("rejects a multi-event batch larger than 256 KiB", async () => {
    const commitBatch = vi.fn();
    const sent: Array<Record<string, unknown>> = [];
    const close = vi.fn();
    const controller = createController({
      committer: { commitBatch },
      send: (frame: Record<string, unknown>) => sent.push(frame),
      close,
    });
    const oversized = batch(1);
    oversized.events[0]!.payload = { content: "x".repeat(130 * 1024) };
    oversized.events.push({
      ...oversized.events[0]!,
      source_seq: 2,
      payload: { content: "x".repeat(130 * 1024) },
    });

    controller.enqueue(oversized as unknown as Record<string, unknown>);
    await controller.drain();

    expect(commitBatch).not.toHaveBeenCalled();
    expect(sent[0]).toMatchObject({ status: 400, code: "EVENT_INGRESS_INVALID" });
    expect(close).toHaveBeenCalledWith(1008, "event_ingress:INVALID_BATCH");
  });

  it("rejects a single event larger than 2 MiB", async () => {
    const commitBatch = vi.fn();
    const sent: Array<Record<string, unknown>> = [];
    const close = vi.fn();
    const controller = createController({
      committer: { commitBatch },
      send: (frame: Record<string, unknown>) => sent.push(frame),
      close,
    });
    const oversized = batch(1);
    oversized.events[0]!.payload = { content: "x".repeat(2 * 1024 * 1024) };

    controller.enqueue(oversized as unknown as Record<string, unknown>);
    await controller.drain();

    expect(commitBatch).not.toHaveBeenCalled();
    expect(sent[0]).toMatchObject({ status: 400, code: "EVENT_INGRESS_INVALID" });
    expect(close).toHaveBeenCalledWith(1008, "event_ingress:INVALID_BATCH");
  });
});

function createController(overrides: Record<string, unknown>) {
  return new NodeEventIngressController({
    nodeId: "node-a",
    connectionId: "connection-a",
    isCurrentConnection: () => true,
    committer: { commitBatch: vi.fn(async () => []) },
    receiveCommittedEvent: (message) => [{
      type: "node_session_event",
      nodeId: "node-a",
      data: message,
    }],
    publish: () => undefined,
    send: () => undefined,
    close: () => undefined,
    logError: () => undefined,
    logWarn: () => undefined,
    ...overrides,
  } as ConstructorParameters<typeof NodeEventIngressController>[0]);
}

function batch(sourceSeq: number): EventAppendBatch {
  return {
    type: "event_append_batch",
    protocol_version: 1,
    stream_id: STREAM_ID,
    first_seq: sourceSeq,
    events: [{
      stream_id: STREAM_ID,
      source_seq: sourceSeq,
      session_id: "session-a",
      event_type: "assistant_message",
      payload: { type: "assistant_message", content: "done" },
      searchable_text: "done",
      created_at: "2026-08-06T00:00:00.000Z",
      semantic_dedupe_key: null,
      session_effect: null,
      payload_hash: "a".repeat(64),
    }],
  };
}

function amplifiedStructuredToolResult() {
  return {
    content: [{
      type: "text",
      text: String.raw`\"`.repeat(300_000),
    }],
  };
}

it("passes only fresh committed activity to notification delivery with the intervention actor", async () => {
  const value = batch(1);
  const envelope = value.events[0]!;
  envelope.event_type = "intervention_sent";
  envelope.payload = { type: "intervention_sent", text: "Hello", caller_info: { email: "me@example.test" } };
  const notifySession = vi.fn();
  const sink = createSessionNotificationSink({
    resolveSession: async () => ({ email: "owner@example.test", child: false, ownsFailure: false }),
    findFolder: () => null, notifier: { notifySession },
  });
  for (const duplicateReceipt of [false, true]) {
    const events: NodeRegistryEvent[] = [];
    const controller = createController({
      committer: { commitBatch: async () => [{
        envelope, eventId: 12, duplicateReceipt,
        feedProjectionApplication: { notices: [{ kind: "intervention", body: "Hello" }] },
      }] },
      receiveCommittedEvent: (data: Record<string, unknown>) => data.type === "session_updated"
        ? [{ type: "node_session_session_updated", nodeId: "node-a", committedIngress: true, data }] : [],
      publish: (updates: NodeRegistryEvent[]) => events.push(...updates),
    });
    controller.enqueue(value as unknown as Record<string, unknown>);
    await controller.drain();
    await sink(events);
  }
  expect(notifySession).toHaveBeenCalledOnce();
  expect(notifySession).toHaveBeenCalledWith(expect.objectContaining({
    kind: "activity_update", actorEmail: "me@example.test", body: "Hello", dedupeKey: "activity:session-a:12",
  }));
});
