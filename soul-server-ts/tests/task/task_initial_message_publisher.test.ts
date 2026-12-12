import type { Logger } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TaskInitialMessagePublisher } from "../../src/task/task_initial_message_publisher.js";
import type { ContextManifest } from "../../src/context/compiler/index.js";
import type { Task } from "../../src/task/task_models.js";
import { makeTaskFixture } from "../helpers/task_fixture.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return makeTaskFixture({
    agentSessionId: "sess-initial",
    prompt: "사용자 요청",
    createdAt: new Date("2026-05-23T01:00:00.000Z"),
    lastEventId: 3,
    ...overrides,
  });
}

function makeSubject(options: {
  enqueueEvent?: ReturnType<typeof vi.fn>;
  enqueueRunningTransitionAndWaitForApplication?: ReturnType<typeof vi.fn>;
  handleSideEffects?: ReturnType<typeof vi.fn>;
  emitEventEnvelope?: ReturnType<typeof vi.fn>;
} = {}) {
  const enqueueEvent = options.enqueueEvent ?? vi.fn().mockResolvedValue({ source_seq: 77 });
  const enqueueRunningTransitionAndWaitForApplication =
    options.enqueueRunningTransitionAndWaitForApplication
    ?? vi.fn().mockResolvedValue({
      eventId: 78,
      applied: true,
      canonicalSession: {
        status: "running",
        termination_reason: null,
        termination_detail: null,
        review_state: "not_required",
        last_assistant_text: null,
        termination_event_id: null,
        updated_at: "2026-05-23T03:00:00.000Z",
        last_event_id: null,
      },
    });
  const handleSideEffects = options.handleSideEffects ?? vi.fn().mockResolvedValue(undefined);
  const emitEventEnvelope = options.emitEventEnvelope ?? vi.fn().mockResolvedValue(undefined);
  const logger = { warn: vi.fn() } as unknown as Logger;
  const publisher = new TaskInitialMessagePublisher({
    broadcaster: { emitEventEnvelope } as never,
    logger,
    persistence: {
      enqueueEvent,
      enqueueRunningTransitionAndWaitForApplication,
      handleSideEffects,
    } as never,
  });

  return {
    publisher,
    enqueueEvent,
    enqueueRunningTransitionAndWaitForApplication,
    handleSideEffects,
    emitEventEnvelope,
    logger,
  };
}

describe("TaskInitialMessagePublisher", () => {
  it("keeps the board snapshot out of events but preserves user reply contexts", async () => {
    const {publisher,enqueueEvent}=makeSubject();
    const reply={key:'persistent_report_reply',content:{key:'r1',option:'진행'}};
    await publisher.publishInitialMessages(makeTask(),{assembledPrompt:'사용자 요청',combinedContextItems:[{key:'persistent_report',content:'현재 판'},{key:'node_resources',content:'자원 상태'},reply]});
    expect(enqueueEvent.mock.calls.find(c=>c[1].type==='user_message')?.[1].context).toEqual([reply]);
  });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-23T03:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("durably enqueues system_message before user_message without worker broadcast", async () => {
    const task = makeTask({
      callerInfo: {
        source: "agent",
        user_id: "agent-q",
        display_name: "라온빈",
      },
      attachmentPaths: ["/tmp/incoming/sess/a.png"],
    });
    const {
      publisher,
      enqueueEvent,
      enqueueRunningTransitionAndWaitForApplication,
      handleSideEffects,
      emitEventEnvelope,
    } = makeSubject({
      enqueueEvent: vi.fn(async () => ({ source_seq: 11 })),
    });

    await publisher.publishInitialMessages(task, {
      effectiveSystemPrompt: "system prompt",
      combinedContextItems: [{ key: "atom_context", label: "atom", content: "# tree" }],
      assembledPrompt: "사용자 요청",
    }, "initial-input-id");

    expect(enqueueEvent.mock.calls.map((c) => (c[1] as { type: string }).type)).toEqual([
      "system_message",
      "user_message",
    ]);
    expect(enqueueEvent.mock.calls[0]![1]).toEqual({
      type: "system_message",
      text: "system prompt",
    });
    expect(enqueueEvent.mock.calls[1]![1]).toEqual({
      type: "user_message",
      user: "라온빈",
      text: "사용자 요청",
      timestamp: 1779505200,
      input_id: "initial-input-id",
      caller_info: task.callerInfo,
      attachments: ["/tmp/incoming/sess/a.png"],
      context: [{ key: "atom_context", label: "atom", content: "# tree" }],
    });
    expect(enqueueEvent.mock.calls[1]![2]).toBeUndefined();
    expect(enqueueRunningTransitionAndWaitForApplication).toHaveBeenCalledWith("sess-initial", {
      reviewState: "not_required",
      transitionId: "initial",
    });
    expect(enqueueEvent.mock.invocationCallOrder[1]).toBeLessThan(
      enqueueRunningTransitionAndWaitForApplication.mock.invocationCallOrder[0]!,
    );
    expect(task.lastEventId).toBe(3);
    expect(emitEventEnvelope).not.toHaveBeenCalled();
    expect(handleSideEffects).toHaveBeenCalledTimes(1);
    expect(handleSideEffects).toHaveBeenCalledWith(
      "sess-initial",
      expect.objectContaining({ type: "user_message" }),
      task,
    );
  });

  it("durably records one context_manifest before the initial timeline messages", async () => {
    const task = makeTask();
    const { publisher, enqueueEvent, emitEventEnvelope } = makeSubject();
    const contextManifest: ContextManifest = {
      compiler_version: "phase-d.v1",
      spec_hash: "a".repeat(64),
      source_count: 1,
      total_chars: 120,
      total_token_estimate: 30,
      sources: [{
        id: "node-a",
        label: "atom node: node-a",
        instance: "atom" as const,
        node_id: "node-a",
        mode: "full" as const,
        depth: 5,
        titles_only: false,
        include_ids: false,
        priority: 0,
        never_truncate: false,
        chars: 100,
        token_estimate: 25,
        status: "ok" as const,
        truncated: false,
        anchor_count: 0,
      }],
    };

    await publisher.publishInitialMessages(task, {
      effectiveSystemPrompt: "system prompt",
      combinedContextItems: [],
      assembledPrompt: "사용자 요청",
      contextManifest,
    });

    expect(enqueueEvent.mock.calls.map((call) => (call[1] as { type: string }).type)).toEqual([
      "context_manifest",
      "system_message",
      "user_message",
    ]);
    expect(enqueueEvent.mock.calls[0]?.[1]).toEqual({
      type: "context_manifest",
      ...contextManifest,
    });
    expect(emitEventEnvelope).not.toHaveBeenCalled();
  });

  it("continues system and user message persistence when context_manifest enqueue fails", async () => {
    const task = makeTask();
    const enqueueEvent = vi
      .fn()
      .mockRejectedValueOnce(new Error("manifest outbox down"))
      .mockResolvedValue({ source_seq: 12 });
    const { publisher, handleSideEffects, logger } = makeSubject({ enqueueEvent });

    await publisher.publishInitialMessages(task, {
      effectiveSystemPrompt: "system prompt",
      combinedContextItems: [],
      assembledPrompt: "사용자 요청",
      contextManifest: {
        compiler_version: "phase-d.v1",
        spec_hash: "b".repeat(64),
        source_count: 0,
        total_chars: 0,
        total_token_estimate: 0,
        sources: [],
      },
    });

    expect(enqueueEvent.mock.calls.map((call) => (call[1] as { type: string }).type)).toEqual([
      "context_manifest",
      "system_message",
      "user_message",
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "sess-initial", err: expect.any(Error) }),
      "context_manifest persistence failed — continuing session start",
    );
    expect(handleSideEffects).toHaveBeenCalledOnce();
  });

  it("skips system_message and omits optional user_message keys when inputs are absent", async () => {
    const task = makeTask();
    const { publisher, enqueueEvent, emitEventEnvelope } = makeSubject();

    await publisher.publishInitialMessages(task, {
      combinedContextItems: [],
      assembledPrompt: "사용자 요청",
    });

    expect(enqueueEvent).toHaveBeenCalledTimes(1);
    expect(enqueueEvent.mock.calls[0]![1]).toEqual({
      type: "user_message",
      user: "unknown",
      text: "사용자 요청",
      timestamp: 1779505200,
    });
    expect(emitEventEnvelope).not.toHaveBeenCalled();
    const userEvent = enqueueEvent.mock.calls[0]![1] as Record<string, unknown>;
    expect(userEvent.caller_info).toBeUndefined();
    expect(userEvent.attachments).toBeUndefined();
    expect(userEvent.context).toBeUndefined();
  });

  it("persists the server-assembled initial instruction verbatim as the first user_message", async () => {
    const assembledPrompt =
      "업무 현황을 파악한 후, 사용자의 다음 지시를 이행해주세요.\n결과를 표로 정리해줘.";
    const task = makeTask({ prompt: assembledPrompt });
    const { publisher, enqueueEvent, enqueueRunningTransitionAndWaitForApplication } = makeSubject();

    await publisher.publishInitialMessages(task);

    expect(enqueueEvent).toHaveBeenCalledWith(
      "sess-initial",
      expect.objectContaining({
        type: "user_message",
        text: assembledPrompt,
      }),
    );
    expect(enqueueRunningTransitionAndWaitForApplication).toHaveBeenCalledTimes(1);
  });

  it("uses user contextItems but hides resolver markers when prepared context is absent", async () => {
    const task = makeTask({
      contextItems: [
        { key: "page_context_sources", content: { pages: [] } },
        { key: "atom_context_sources", content: { nodes: [] } },
        { key: "handover", label: "Handover", content: "done" },
      ],
    });
    const {
      publisher,
      enqueueEvent,
      enqueueRunningTransitionAndWaitForApplication,
      emitEventEnvelope,
    } = makeSubject();

    await publisher.publishInitialMessages(task);

    expect(enqueueEvent).toHaveBeenCalledWith(
      "sess-initial",
      expect.objectContaining({
        type: "user_message",
        context: [{ key: "handover", label: "Handover", content: "done" }],
      }),
    );
    expect(enqueueRunningTransitionAndWaitForApplication).toHaveBeenCalledTimes(1);
    expect(emitEventEnvelope).not.toHaveBeenCalled();
  });

  it("stops the initial turn when system_message durable enqueue fails", async () => {
    const task = makeTask();
    const {
      publisher,
      enqueueEvent,
      handleSideEffects,
      emitEventEnvelope,
      logger,
    } = makeSubject({
      enqueueEvent: vi
        .fn()
        .mockRejectedValueOnce(new Error("outbox down")),
    });

    await expect(publisher.publishInitialMessages(task, {
      effectiveSystemPrompt: "system prompt",
      combinedContextItems: [],
      assembledPrompt: "사용자 요청",
    })).rejects.toThrow("outbox down");

    expect(enqueueEvent).toHaveBeenCalledTimes(1);
    expect(task.lastEventId).toBe(3);
    expect(emitEventEnvelope).not.toHaveBeenCalled();
    expect(handleSideEffects).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("stops the initial turn when user_message durable enqueue fails", async () => {
    const task = makeTask();
    const {
      publisher,
      enqueueEvent,
      handleSideEffects,
      emitEventEnvelope,
      logger,
    } = makeSubject({
      enqueueEvent: vi.fn().mockRejectedValue(new Error("outbox down")),
      emitEventEnvelope: vi.fn().mockRejectedValue(new Error("wire down")),
      handleSideEffects: vi.fn().mockRejectedValue(new Error("side effect down")),
    });

    await expect(publisher.publishInitialMessages(task)).rejects.toThrow("outbox down");

    expect(task.lastEventId).toBe(3);
    expect(enqueueEvent).toHaveBeenCalledWith(
      "sess-initial",
      expect.not.objectContaining({ _event_id: expect.anything() }),
    );
    expect(emitEventEnvelope).not.toHaveBeenCalled();
    expect(handleSideEffects).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("dedupes attachment ids and counts an admitted binding once", async () => {
    const task = makeTask({
      prompt: "",
      attachmentPaths: ["/tmp/a.png"],
      attachmentIds: ["att-a", "att-a", "att-b"],
      attachmentBindings: [
        { attachment_id: "att-a", node_id: "node-1", path: "/tmp/a.png" },
      ],
    });
    const { publisher, enqueueEvent } = makeSubject();

    await publisher.publishInitialMessages(task);

    const event = enqueueEvent.mock.calls.find(
      (c) => (c[1] as { type: string }).type === "user_message",
    )?.[1] as Record<string, unknown>;
    expect(event.text).toBe("");
    expect(event.attachment_ids).toEqual(["att-a", "att-b"]);
    // unique ids {att-a, att-b}=2; path /tmp/a.png is covered by admitted att-a.
    expect(event.attachment_count).toBe(2);
    expect(event.attachments).toEqual(["/tmp/a.png"]);
  });

  it("counts an unbound legacy path alongside attachment ids", async () => {
    const task = makeTask({
      attachmentPaths: ["/tmp/b.png"],
      attachmentIds: ["att-a"],
    });
    const { publisher, enqueueEvent } = makeSubject();

    await publisher.publishInitialMessages(task);

    const event = enqueueEvent.mock.calls.find(
      (c) => (c[1] as { type: string }).type === "user_message",
    )?.[1] as Record<string, unknown>;
    expect(event.attachment_ids).toEqual(["att-a"]);
    // unique id att-a=1 + unbound path /tmp/b.png=1.
    expect(event.attachment_count).toBe(2);
  });

  it("counts a legacy path that duplicates an admitted binding once", async () => {
    const task = makeTask({
      attachmentPaths: ["/tmp/a.png"],
      attachmentIds: ["att-a"],
      attachmentBindings: [
        { attachment_id: "att-a", node_id: "node-1", path: "/tmp/a.png" },
      ],
    });
    const { publisher, enqueueEvent } = makeSubject();

    await publisher.publishInitialMessages(task);

    const event = enqueueEvent.mock.calls.find(
      (c) => (c[1] as { type: string }).type === "user_message",
    )?.[1] as Record<string, unknown>;
    expect(event.attachment_count).toBe(1);
  });

  it("omits attachment identity keys when the task carries none", async () => {
    const { publisher, enqueueEvent } = makeSubject();

    await publisher.publishInitialMessages(makeTask({ attachmentPaths: ["/tmp/a.png"] }));

    const event = enqueueEvent.mock.calls.find(
      (c) => (c[1] as { type: string }).type === "user_message",
    )?.[1] as Record<string, unknown>;
    expect(event.attachment_ids).toBeUndefined();
    expect(event.attachment_count).toBeUndefined();
  });
});
