import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { EVENT_DURABILITY, SSE_EVENT_TYPES } from "@soulstream/wire-schema";

import {
  buildEventOutboxAppendInput,
  EventPersistence,
  extractSearchableText,
  isLiveOnlyEvent,
  sanitizeJsonText,
  sanitizeJsonValue,
  shouldPersistEvent,
} from "../../src/db/event_persistence.js";
import { EVENT_STRING_MAX_BYTES } from "../../src/db/event_payload_truncation.js";
import type { SessionDB } from "../../src/db/session_db.js";
import type { SSEEventPayload } from "../../src/engine/protocol.js";
import type { Task } from "../../src/task/task_models.js";
import type { EventOutboxRecord } from "../../src/upstream/event_outbox.js";
import type { EventOutboxPump } from "../../src/upstream/event_outbox_pump.js";
import type { SessionBroadcaster } from "../../src/upstream/session_broadcaster.js";

type ToolResultEvent = Extract<SSEEventPayload, { type: "tool_result" }>;

const SECTION_7_TRANSIENT_STREAMING_TYPES = [
  "text_start",
  "text_delta",
  "text_end",
  "text_snapshot",
  "personal_atom_matches",
] as const;
const SECTION_7_ALL_EVENT_TYPES = SSE_EVENT_TYPES;
const PERSISTENCE_ONLY_EVENT_TYPES = ["metadata"] as const;
const ALL_PERSISTENCE_EVENT_TYPES = [...SSE_EVENT_TYPES, ...PERSISTENCE_ONLY_EVENT_TYPES];

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    agentSessionId: "sess-1",
    prompt: "hi",
    status: "running",
    createdAt: new Date(),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
    ...overrides,
  };
}

function makeMockDB() {
  const appendEvent = vi.fn().mockResolvedValue(42);
  const findEventIdByDedupeKey = vi.fn().mockResolvedValue(null);
  const updateLastMessage = vi.fn().mockResolvedValue(undefined);
  return {
    db: { appendEvent, findEventIdByDedupeKey, updateLastMessage } as unknown as SessionDB,
    appendEvent,
    findEventIdByDedupeKey,
    updateLastMessage,
  };
}

function makeMockBroadcaster() {
  const emitSessionMessageUpdated = vi.fn().mockResolvedValue(undefined);
  return {
    broadcaster: { emitSessionMessageUpdated } as unknown as SessionBroadcaster,
    emitSessionMessageUpdated,
  };
}

function makeMockIngress() {
  const record: EventOutboxRecord = {
    stream_id: "stream-1",
    source_seq: 7,
    session_id: "sess-1",
    event_type: "assistant_message",
    payload: { type: "assistant_message", content: "hi" },
    searchable_text: "hi",
    created_at: "2024-11-15T22:26:40.000Z",
    semantic_dedupe_key: null,
    session_effect: null,
    payload_hash: "a".repeat(64),
  };
  const append = vi.fn().mockResolvedValue(record);
  const waitForAcknowledgement = vi.fn().mockResolvedValue(42);
  const waitForAcknowledgementResult = vi.fn().mockResolvedValue({
    source_seq: 7,
    event_id: 42,
    effect_application: {
      applied: true,
      canonical_session: {
        status: "running",
        termination_reason: null,
        termination_detail: null,
        review_state: "not_required",
        last_assistant_text: null,
        termination_event_id: null,
        updated_at: "2026-08-11T00:00:00.000Z",
        last_event_id: 42,
      },
    },
  });
  return {
    outbox: { append },
    pump: {
      waitForAcknowledgement,
      waitForAcknowledgementResult,
    } as unknown as EventOutboxPump,
    append,
    waitForAcknowledgement,
    waitForAcknowledgementResult,
    record,
  };
}

function makeEventPersistence() {
  const ingress = makeMockIngress();
  return new EventPersistence(
    silentLogger,
    ingress.outbox,
    ingress.pump,
  );
}

const silentLogger = pino({ level: "silent" });

describe("sanitizeJsonText", () => {
  it("removes NUL, replaces lone surrogates, and preserves valid pairs", () => {
    expect(sanitizeJsonText("a\u0000b\ud800c\udfff😀")).toBe("ab�c�😀");
  });

  it("returns well-formed strings unchanged through the isWellFormed fast path", () => {
    const isWellFormed = vi.spyOn(String.prototype, "isWellFormed");
    try {
      expect(sanitizeJsonText("plain ascii")).toBe("plain ascii");
      expect(sanitizeJsonText("한글 텍스트")).toBe("한글 텍스트");
      expect(sanitizeJsonText("emoji 😀 pair")).toBe("emoji 😀 pair");
      expect(isWellFormed).toHaveBeenCalled();
    } finally {
      isWellFormed.mockRestore();
    }
  });

  it("removes every NUL from otherwise well-formed text", () => {
    expect(sanitizeJsonText("a\u0000b")).toBe("ab");
    expect(sanitizeJsonText("한\u0000글 😀\u0000")).toBe("한글 😀");
    expect(sanitizeJsonText("\u0000")).toBe("");
  });

  it("replaces a lone high or lone low surrogate with U+FFFD", () => {
    expect(sanitizeJsonText("\ud800")).toBe("�");
    expect(sanitizeJsonText("\udfff")).toBe("�");
    expect(sanitizeJsonText("a\ud800b\udfffc")).toBe("a�b�c");
    expect(sanitizeJsonText("\ud800\ud800😀\udfff")).toBe("��😀�");
  });

  it("preserves a well-formed surrogate pair", () => {
    expect(sanitizeJsonText("😀")).toBe("😀");
    expect(sanitizeJsonText("한😀글")).toBe("한😀글");
  });

  it("matches the legacy character scan across mixed inputs", () => {
    const legacySanitizeJsonText = (value: string): string => {
      let result = "";
      for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code === 0) continue;
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = value.charCodeAt(index + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            result += value[index] ?? "";
            result += value[index + 1] ?? "";
            index += 1;
          } else {
            result += "�";
          }
          continue;
        }
        if (code >= 0xdc00 && code <= 0xdfff) {
          result += "�";
          continue;
        }
        result += value[index] ?? "";
      }
      return result;
    };
    const corpus = [
      "",
      "plain ascii with\nnewline and\ttab",
      "한글 텍스트와 공백",
      "😀😁😂",
      "nul\u0000inside\u0000twice",
      "lone-high\ud800end",
      "lone-low\udfffstart",
      "pair😀lone\ud800nul\u0000tail",
      "한😀\u0000글𐏿",
      "unit 한글 😀 ".repeat(1000),
    ];
    for (const value of corpus) {
      expect(sanitizeJsonText(value)).toBe(legacySanitizeJsonText(value));
    }
  });

  it("removes undefined object fields and normalizes undefined array slots", () => {
    expect(sanitizeJsonValue({
      kept: "value",
      missing: undefined,
      nested: { missing: undefined },
      values: [undefined, { missing: undefined }],
    })).toEqual({
      kept: "value",
      nested: {},
      values: [null, {}],
    });
  });
});

describe("EventPersistence durable ingress", () => {
  it("retires a terminal registration for same-session tail events until the next execution registration", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );
    const terminalEffect = {
      kind: "terminal_transition",
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      review_state: "acknowledged",
      updated_at: "2026-10-29T00:00:00.000Z",
    } as const;

    await ep.enqueueEvent("sess-1", {
      type: "session_ended",
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      timestamp: 1,
    } as unknown as SSEEventPayload, terminalEffect, "registration-1");
    await ep.enqueueEvent("sess-1", {
      type: "subagent_stop",
      timestamp: 2,
    } as unknown as SSEEventPayload, undefined, "registration-1");
    await ep.enqueueEvent("sess-2", {
      type: "prompt_suggestion",
      timestamp: 3,
    } as unknown as SSEEventPayload, undefined, "registration-1");
    await ep.enqueueEvent("sess-1", {
      type: "prompt_suggestion",
      timestamp: 4,
    } as unknown as SSEEventPayload, undefined, "registration-2");
    await ep.enqueueEvent("sess-1", {
      type: "assistant_message",
      content: "next execution",
      timestamp: 5,
    } as unknown as SSEEventPayload, {
      kind: "execution_registration",
      registration_id: "registration-1",
      execution_command_id: "command-2",
      review_state: "not_required",
      updated_at: "2026-10-29T00:00:01.000Z",
    });
    await ep.enqueueEvent("sess-1", {
      type: "prompt_suggestion",
      timestamp: 6,
    } as unknown as SSEEventPayload, undefined, "registration-1");

    const appendInputs = ingress.append.mock.calls.map(([input]) => input);
    expect(appendInputs[0]).toMatchObject({
      registration_id: "registration-1",
      session_effect: terminalEffect,
    });
    expect(appendInputs[1]).not.toHaveProperty("registration_id");
    expect(appendInputs[2].registration_id).toBe("registration-1");
    expect(appendInputs[3].registration_id).toBe("registration-2");
    expect(appendInputs[4]).toMatchObject({
      session_effect: {
        kind: "execution_registration",
        registration_id: "registration-1",
      },
    });
    expect(appendInputs[5].registration_id).toBe("registration-1");
  });

  it("keeps the registration active when appending a terminal transition fails", async () => {
    const ingress = makeMockIngress();
    ingress.append.mockResolvedValueOnce(ingress.record);
    ingress.append.mockRejectedValueOnce(new Error("outbox append failed"));
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await ep.enqueueEvent("sess-1", {
      type: "session_ended",
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      timestamp: 0,
    } as unknown as SSEEventPayload, {
      kind: "terminal_transition",
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      review_state: "acknowledged",
      updated_at: "2026-10-29T00:00:00.000Z",
    }, "registration-1");
    await expect(ep.enqueueEvent("sess-1", {
      type: "session_ended",
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      timestamp: 1,
    } as unknown as SSEEventPayload, {
      kind: "terminal_transition",
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      review_state: "acknowledged",
      updated_at: "2026-10-29T00:00:00.000Z",
    }, "registration-2")).rejects.toThrow("outbox append failed");
    await ep.enqueueEvent("sess-1", {
      type: "prompt_suggestion",
      timestamp: 2,
    } as unknown as SSEEventPayload, undefined, "registration-2");

    expect(ingress.append.mock.calls[0]![0].registration_id).toBe("registration-1");
    expect(ingress.append.mock.calls[2]![0].registration_id).toBe("registration-2");
  });

  it.each([
    ["missing", undefined],
    ["false", false],
  ] as const)(
    "does not project a %s-final realtime transcript into last_message",
    (_label, final) => {
      const event = {
        type: "realtime_transcript",
        role: "user",
        text: "still a preview",
        timestamp: 1,
        ...(final === undefined ? {} : { final }),
      } as unknown as SSEEventPayload;

      expect(buildEventOutboxAppendInput("sess-1", event).appendInput.session_effect).toBeNull();
    },
  );

  it("projects only an explicitly final realtime transcript", () => {
    const event = {
      type: "realtime_transcript",
      role: "assistant",
      text: "confirmed answer",
      final: true,
      timestamp: 1,
    } as unknown as SSEEventPayload;

    expect(buildEventOutboxAppendInput("sess-1", event).appendInput.session_effect).toMatchObject({
      kind: "last_message",
      last_message: {
        type: "assistant_message",
        preview: "confirmed answer",
      },
    });
  });

  describe("last_message projection skips text hidden from the conversation", () => {
    const effectOf = (event: object) =>
      buildEventOutboxAppendInput("sess-1", { timestamp: 1, ...event } as unknown as SSEEventPayload).appendInput.session_effect;
    const firstInstruction =
      "업무 현황을 파악한 후, 사용자의 다음 지시를 이행해주세요.\n새 영구 에이전트 세션입니다. 도구를 쓰지 말고 짧게 인사한 뒤 다음 지시를 기다려 주십시오.";

    it.each([
      ["a [SILENT] assistant_message", { type: "assistant_message", content: "  [SILENT]\n" }],
      ["a final [SILENT] assistant transcript", { type: "realtime_transcript", role: "assistant", final: true, text: "[SILENT]" }],
      ["a cache keepalive purpose input", { type: "user_message", text: "아무 글", purpose: "cache_keepalive" }],
      ["a legacy cache keepalive text", { type: "user_message", text: "캐시 유지용 호출입니다. 도구를 쓰지 말고 '[SILENT]'만 답하십시오." }],
      ["a keepalive intervention", { type: "intervention_sent", text: "ok", purpose: "cache_keepalive" }],
      ["a card notice input", { type: "user_message", text: "[카드 검수 대기] 맡긴 카드 #1 확인", caller_info: { source: "system" } }],
      ["a first instruction user_message", { type: "user_message", text: firstInstruction }],
      ["a first instruction intervention", { type: "intervention_sent", text: ` ${firstInstruction}\n` }],
    ])("returns no effect for %s", (_label, event) => {
      expect(effectOf(event)).toBeNull();
    });

    it("still projects ordinary human input and ordinary answers", () => {
      expect(effectOf({ type: "user_message", text: "결과를 알려줘", caller_info: { source: "browser" } })).toMatchObject({
        kind: "last_message",
        last_message: { type: "user_message", preview: "결과를 알려줘" },
      });
      expect(effectOf({ type: "user_message", text: "업무 현황을 파악한 후, 사용자의 다음 지시를 이행해주세요.\n결과를 표로 정리해줘." })).toMatchObject({
        last_message: { type: "user_message" },
      });
      expect(effectOf({ type: "assistant_message", content: "[SILENT] 라고 쓰면 조용해집니다" })).toMatchObject({
        last_message: { type: "assistant_message", preview: "[SILENT] 라고 쓰면 조용해집니다" },
      });
      expect(effectOf({ type: "assistant_message", content: "안녕하세요" })).toMatchObject({
        last_message: { type: "assistant_message", preview: "안녕하세요" },
      });
    });
  });

  it("accepts a legacy persistence ACK and rejects an explicit denial", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(silentLogger, ingress.outbox, ingress.pump);
    const enable = () => ep.enqueueMetadataEffect("sess-1", {
      type: "persistent_session", value: { enabled: true },
    }, { waitForAck: true });

    ingress.waitForAcknowledgementResult.mockResolvedValueOnce({ source_seq: 7, event_id: 42 });
    await expect(enable()).resolves.toBe(42);
    ingress.waitForAcknowledgementResult.mockResolvedValueOnce({
      source_seq: 7, event_id: 43, effect_application: { applied: false },
    });
    await expect(enable()).rejects.toThrow("requires an active owner");
  });

  it("maps runner snapshot correlation to semantic dedupe without leaking it into payload", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await ep.enqueueMetadataEffect("sess-1", {
      type: "agents_run_state",
      value: { serialized: "state" },
    }, {
      replaceExistingType: "agents_run_state",
      semanticDedupeKey: "runner:snapshot:1",
    });

    expect(ingress.append).toHaveBeenCalledWith(expect.objectContaining({
      session_id: "sess-1",
      event_type: "metadata",
      semantic_dedupe_key: "runner:snapshot:1",
      payload: expect.not.objectContaining({ _dedupe_key: expect.anything() }),
      session_effect: expect.objectContaining({
        kind: "append_metadata",
        replace_existing_type: "agents_run_state",
      }),
    }));
  });

  it("persists chat UI payload with registration and semantic dedupe", () => {
    const ui = {
      schema_version: 1,
      ui_id: "ui_0123456789abcdef0123456789abcdef",
      hash: "a".repeat(64),
      revision: 1,
      document: { schema_version: 1, body: [] },
    };
    const event = {
      type: "assistant_message",
      content: "선택 화면",
      ui,
      timestamp: 1731700000,
      _dedupe_key: `chat-ui:${ui.ui_id}`,
    } as unknown as SSEEventPayload;

    const { appendInput: input } = buildEventOutboxAppendInput("sess-1", event, undefined, "registration-1");

    expect(input).toMatchObject({
      session_id: "sess-1",
      registration_id: "registration-1",
      event_type: "assistant_message",
      semantic_dedupe_key: `chat-ui:${ui.ui_id}`,
      payload: {
        type: "assistant_message",
        content: "선택 화면",
        ui,
        timestamp: 1731700000,
      },
    });
    expect(input.payload).not.toHaveProperty("_dedupe_key");
  });

  it("truncates a 3 MiB tool result before outbox serialization and returns its archive", () => {
    const original = "x".repeat(3 * 1024 * 1024);
    const event = {
      type: "tool_result",
      tool_name: "Bash",
      tool_use_id: "tool-large",
      result: original,
      is_error: false,
      timestamp: 1,
    } as unknown as SSEEventPayload;

    const { appendInput, archive } = buildEventOutboxAppendInput("sess-1", event);

    expect(Buffer.byteLength(JSON.stringify(appendInput), "utf8")).toBeLessThan(2 * 1024 * 1024);
    expect(Buffer.byteLength((appendInput.payload as ToolResultEvent).result as string, "utf8"))
      .toBe(EVENT_STRING_MAX_BYTES);
    expect(((appendInput.payload as ToolResultEvent).result as string).endsWith("\n[잘림]")).toBe(true);
    expect((appendInput.payload as ToolResultEvent).truncation).toEqual({
      original_bytes: Buffer.byteLength(archive!.body, "utf8"),
      attachment: null,
    });
    expect(archive).toEqual({ body: original, mimeType: "text/plain", extension: "txt" });
    expect(appendInput.searchable_text).not.toContain(original);
  });

  it.each(["mcp__soulstream__search_team", "mcp/soulstream/search_team"])(
    "keeps personal team search output out of stored events, archives, and search for %s",
    tool_name => {
      const result = JSON.stringify({
        results: [{ kind: "atom", title: "Private title", excerpt: "x".repeat(300_000), path: ["Private path"] }],
      });
      const event = { type: "tool_result", tool_name, result, timestamp: 1 } as unknown as SSEEventPayload;
      const { appendInput, archive } = buildEventOutboxAppendInput("sess-1", event);
      expect(appendInput.payload).toMatchObject({ result: "[Team search result omitted from session history]" });
      expect(appendInput.searchable_text).not.toContain("Private title");
      expect(archive).toBeNull();
      expect(event).toMatchObject({ result });
    },
  );

  it("omits image bytes before truncation, archive creation, and searchable-text extraction", () => {
    const original = "A".repeat(300 * 1024);
    const result = JSON.stringify([{
      type: "image",
      source: { type: "base64", data: original, media_type: "image/png" },
    }]);
    const event = {
      type: "tool_result",
      tool_name: "Read",
      tool_use_id: "tool-image",
      result,
      is_error: false,
      timestamp: 1,
    } as unknown as SSEEventPayload;

    const { appendInput, archive } = buildEventOutboxAppendInput("sess-1", event);

    expect((appendInput.payload as ToolResultEvent).result).toContain("[omitted image]");
    expect((appendInput.payload as ToolResultEvent).result).not.toContain(original);
    expect(appendInput.payload).not.toHaveProperty("truncation");
    expect(archive).toBeNull();
    expect(appendInput.searchable_text).not.toContain(original);
  });

  it("preserves non-image base64 and image-free tool results", () => {
    const documentBytes = "D".repeat(80);
    const event = {
      type: "tool_result",
      tool_name: "Read",
      tool_use_id: "tool-document",
      result: JSON.stringify([{ type: "document", data: documentBytes }]),
      is_error: false,
      timestamp: 1,
    } as unknown as SSEEventPayload;

    const result = buildEventOutboxAppendInput("sess-1", event);

    expect((result.appendInput.payload as ToolResultEvent).result).toBe((event as ToolResultEvent).result);
    expect(result.archive).toBeNull();
    expect(result.appendInput.payload).not.toHaveProperty("truncation");
  });

  it("leaves small events without archive or truncation metadata", () => {
    const result = buildEventOutboxAppendInput("sess-1", {
      type: "tool_result",
      tool_name: "Bash",
      tool_use_id: "tool-small",
      result: "small result",
      is_error: false,
      timestamp: 1,
    } as unknown as SSEEventPayload);

    expect(result.archive).toBeNull();
    expect(result.appendInput.payload).not.toHaveProperty("truncation");
  });

  it("keeps a short well-formed event unchanged through outbox append input", () => {
    const content = "한글 답변 😀\n둘째 줄";
    const { appendInput, archive } = buildEventOutboxAppendInput("sess-1", {
      type: "assistant_message",
      content,
      timestamp: 1,
    } as unknown as SSEEventPayload);

    expect(archive).toBeNull();
    expect((appendInput.payload as { content?: unknown }).content).toBe(content);
    expect(appendInput.payload).not.toHaveProperty("truncation");
  });

  it("truncates a large Korean tool result by UTF-8 bytes and archives the exact original", () => {
    const original = "한글 도구 결과 😀\n".repeat(20_000);
    const event = {
      type: "tool_result",
      tool_name: "Bash",
      tool_use_id: "tool-large-korean",
      result: original,
      is_error: false,
      timestamp: 1,
    } as unknown as SSEEventPayload;

    const { appendInput, archive } = buildEventOutboxAppendInput("sess-1", event);
    const truncated = (appendInput.payload as ToolResultEvent).result as string;

    expect(Buffer.byteLength(truncated, "utf8")).toBeLessThanOrEqual(EVENT_STRING_MAX_BYTES);
    expect(Buffer.byteLength(truncated, "utf8")).toBeGreaterThan(EVENT_STRING_MAX_BYTES - 4);
    expect(truncated.endsWith("\n[잘림]")).toBe(true);
    expect(truncated.startsWith(original.slice(0, 1024))).toBe(true);
    expect(archive).toEqual({ body: original, mimeType: "text/plain", extension: "txt" });
    expect((appendInput.payload as ToolResultEvent).truncation).toEqual({
      original_bytes: Buffer.byteLength(original, "utf8"),
      attachment: null,
    });
  });

  it("uses only the truncated append input on the host-direct enqueue path", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await ep.enqueueEvent("sess-1", {
      type: "assistant_message",
      content: "x".repeat(EVENT_STRING_MAX_BYTES + 1),
      timestamp: 1,
    } as unknown as SSEEventPayload);

    expect(ingress.append).toHaveBeenCalledOnce();
    const appendInput = ingress.append.mock.calls[0]?.[0];
    expect(appendInput).not.toHaveProperty("archive");
    expect(appendInput?.payload.truncation).toMatchObject({ attachment: null });
    expect(Buffer.byteLength(JSON.stringify(appendInput), "utf8"))
      .toBeLessThan(2 * 1024 * 1024);
  });

  it("sanitizes and fsync-enqueues persistent events without direct event DB calls", async () => {
    const { appendEvent, findEventIdByDedupeKey } = makeMockDB();
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );
    const event = {
      type: "assistant_message",
      content: "hi",
      timestamp: 1731700000,
      _dedupe_key: "claude-sdk:assistant:msg-1:0",
    } as unknown as SSEEventPayload;

    await expect(ep.enqueueEvent("sess-1", event)).resolves.toBe(ingress.record);

    expect(ingress.append).toHaveBeenCalledWith({
      session_id: "sess-1",
      event_type: "assistant_message",
      payload: {
        type: "assistant_message",
        content: "hi",
        timestamp: 1731700000,
      },
      searchable_text: "hi",
      created_at: "2024-11-15T19:46:40.000Z",
      semantic_dedupe_key: "claude-sdk:assistant:msg-1:0",
      session_effect: {
        kind: "last_message",
        last_message: {
          type: "assistant_message",
          preview: "hi",
          timestamp: "2024-11-15T19:46:40.000Z",
        },
        updated_at: "2024-11-15T19:46:40.000Z",
      },
    });
    expect(appendEvent).not.toHaveBeenCalled();
    expect(findEventIdByDedupeKey).not.toHaveBeenCalled();
  });

  it("generation_started is stored through the durable event outbox", async () => {
    const { appendEvent } = makeMockDB();
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await ep.enqueueEvent("sess-1", {
      type: "generation_started",
      generation: 2,
      reason: "weekly_headroom",
      previous: { model_preset: "claude-sigma", backend: "claude" },
      current: {
        model_preset: "codex-sol",
        backend: "codex",
        model: "gpt-6.1-sol",
      },
      checkpoint: {
        estimated_tokens: 120,
        chars: 480,
        sections: { state: 80, story: 100, summaries: 120, recent: 180 },
        summarized_through_turn: 4,
        recent_from_event_id: 21,
        recent_to_event_id: 28,
      },
      timestamp: 1731700000,
    } as unknown as SSEEventPayload);

    expect(ingress.append).toHaveBeenCalledWith(expect.objectContaining({
      session_id: "sess-1",
      event_type: "generation_started",
      payload: expect.objectContaining({
        type: "generation_started",
        generation: 2,
      }),
    }));
    expect(appendEvent).not.toHaveBeenCalled();
  });

  it("sanitizes payload, searchable text, and typed effects before outbox append", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await ep.enqueueEvent(
      "sess-1",
      {
        type: "assistant_message",
        content: "before\u0000middle\ud800after 😀",
        timestamp: 1731700000,
      } as unknown as SSEEventPayload,
    );

    expect(ingress.append).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({
        content: "beforemiddle�after 😀",
      }),
      searchable_text: "beforemiddle�after 😀",
      session_effect: expect.objectContaining({
        last_message: expect.objectContaining({
          preview: "beforemiddle�after 😀",
        }),
      }),
    }));
  });

  it("returns the exact DB event id only after the session ACK barrier", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await expect(ep.enqueueEventAndWaitForSessionAck(
      "sess-1",
      { type: "assistant_message", content: "hi" } as unknown as SSEEventPayload,
    )).resolves.toEqual({ record: ingress.record, eventId: 42 });
    expect(ingress.waitForAcknowledgement).toHaveBeenCalledWith(ingress.record);
  });

  it("persists an idempotent running transition without waiting for host recovery", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await expect(ep.enqueueRunningTransition("sess-1", {
      reviewState: "not_required",
      transitionId: "resume:7",
      expectedTerminalEventId: 41,
      updatedAt: new Date("2026-08-11T00:00:00.000Z"),
    })).resolves.toBe(ingress.record);

    expect(ingress.append).toHaveBeenCalledWith(expect.objectContaining({
      session_id: "sess-1",
      semantic_dedupe_key: "running_transition:sess-1:resume:7",
      session_effect: expect.objectContaining({
        kind: "running_transition",
        expected_terminal_event_id: 41,
      }),
    }));
    expect(ingress.waitForAcknowledgement).not.toHaveBeenCalled();
  });

  it("persists an idempotent runner-adopt transition and waits for its ACK", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await expect(ep.enqueueRunningTransitionAndWaitForAck("sess-1", {
      reviewState: "not_required",
      transitionId: "adopt:command-1",
      updatedAt: new Date("2026-08-11T00:00:00.000Z"),
    })).resolves.toBe(42);

    expect(ingress.append).toHaveBeenCalledWith({
      session_id: "sess-1",
      event_type: "metadata",
      payload: {
        type: "metadata",
        metadata_type: "session_status_transition",
        value: { status: "running", transition_id: "adopt:command-1" },
        timestamp: "2026-08-11T00:00:00.000Z",
      },
      searchable_text: "",
      created_at: "2026-08-11T00:00:00.000Z",
      semantic_dedupe_key: "running_transition:sess-1:adopt:command-1",
      session_effect: {
        kind: "running_transition",
        review_state: "not_required",
        updated_at: "2026-08-11T00:00:00.000Z",
      },
    });
    expect(ingress.waitForAcknowledgementResult).toHaveBeenCalledWith(
      ingress.record,
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
  });

  it("returns the canonical session when a running transition CAS is rejected", async () => {
    const ingress = makeMockIngress();
    ingress.waitForAcknowledgementResult.mockResolvedValueOnce({
      source_seq: 7,
      event_id: 42,
      effect_application: {
        applied: false,
        canonical_session: {
          status: "completed",
          termination_reason: "completed_ok",
          termination_detail: null,
          review_state: "needs_review",
          last_assistant_text: "done",
          termination_event_id: 41,
          updated_at: "2026-08-11T00:00:00.000Z",
          last_event_id: 42,
        },
      },
    });
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await expect(ep.enqueueRunningTransitionAndWaitForApplication("sess-1", {
      reviewState: "acknowledged",
      transitionId: "resume:wrong-receipt",
      expectedTerminalEventId: 999,
    })).resolves.toMatchObject({
      eventId: 42,
      applied: false,
      canonicalSession: {
        status: "completed",
        termination_event_id: 41,
      },
    });
  });

  it("maps a legacy ownership ACK onto the canonical registration", async () => {
    const ingress = makeMockIngress();
    ingress.waitForAcknowledgementResult.mockResolvedValueOnce({
      source_seq: 7,
      event_id: 42,
      effect_application: {
        applied: false,
        canonical_session: {
          status: "initializing",
          termination_reason: null,
          termination_detail: null,
          review_state: "not_required",
          last_assistant_text: null,
          termination_event_id: null,
          updated_at: "2026-08-18T00:00:00.000Z",
          last_event_id: 42,
        },
        canonical_execution_ownership: {
          ownership_generation: 17,
          owner_kind: "runner_process",
          manifest_id: "release-a",
          runtime_env_identity: "env-a",
          registration_id: "registration-a",
          pid: 4101,
          start_identity: "start-a",
          execution_command_id: "owner-a",
          phase: "active",
          failure_reason: null,
        },
      },
    });
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await expect(ep.recordExecutionRegistrationAndWaitForApplication("sess-1", {
      registrationId: "registration-a",
      executionCommandId: "owner-a",
      reviewState: "not_required",
    })).resolves.toMatchObject({
      applied: false,
      canonicalExecutionRegistration: {
        registrationId: "registration-a",
        executionCommandId: "owner-a",
      },
    });
  });

  it("returns the canonical session when a terminal transition CAS is rejected", async () => {
    const ingress = makeMockIngress();
    ingress.waitForAcknowledgementResult.mockResolvedValueOnce({
      source_seq: 7,
      event_id: 43,
      effect_application: {
        applied: false,
        canonical_session: {
          status: "interrupted",
          termination_reason: "killed",
          termination_detail: "operator stop",
          review_state: "needs_review",
          last_assistant_text: "canonical answer",
          termination_event_id: 41,
          updated_at: "2026-08-11T00:00:00.000Z",
          last_event_id: 42,
        },
      },
    });
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );

    await expect(ep.enqueueTerminalTransitionAndWaitForApplication(
      "sess-1",
      {
        type: "session_ended",
        status: "completed",
        termination_reason: "completed_ok",
        termination_detail: null,
        timestamp: 1,
      },
      {
        kind: "terminal_transition",
        status: "completed",
        termination_reason: "completed_ok",
        termination_detail: null,
        review_state: "acknowledged",
        last_assistant_text: "stale answer",
        updated_at: "2026-08-12T00:00:00.000Z",
      },
    )).resolves.toMatchObject({
      eventId: 43,
      applied: false,
      canonicalSession: {
        status: "interrupted",
        termination_event_id: 41,
        last_event_id: 42,
      },
    });
    expect(ingress.waitForAcknowledgementResult).toHaveBeenCalledWith(
      ingress.record,
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
  });

  it("waits for the last event enqueued for the session at the turn boundary", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );
    await ep.enqueueEvent(
      "sess-1",
      { type: "assistant_message", content: "hi" } as unknown as SSEEventPayload,
    );

    await expect(ep.waitForSessionAck("sess-1")).resolves.toBe(42);
    expect(ingress.waitForAcknowledgement).toHaveBeenCalledWith(ingress.record, { timeoutMs: 300_000 });
    await expect(ep.waitForSessionAck("sess-1")).resolves.toBeNull();
  });
});

describe("extractSearchableText", () => {
  it("text_delta는 durable 검색 대상이 아니다", () => {
    expect(
      extractSearchableText({ type: "text_delta", text: "x" } as SSEEventPayload),
    ).toBe("");
  });
  it("app-server live-only delta는 생성 중 wire 전용이라 검색 대상에서 제외한다", () => {
    expect(
      extractSearchableText({
        type: "text_delta",
        text: "partial",
        _live_only: true,
      } as unknown as SSEEventPayload),
    ).toBe("");
  });
  it("assistant_message content를 검색 대상으로 사용한다", () => {
    expect(
      extractSearchableText({
        type: "assistant_message",
        content: "answer text",
      } as unknown as SSEEventPayload),
    ).toBe("answer text");
  });
  it("user_message messages 배열에서 텍스트를 추출한다", () => {
    expect(
      extractSearchableText({
        type: "user_message",
        messages: [
          { role: "system", content: "system" },
          { role: "user", content: [{ type: "text", text: "user text" }] },
        ],
      } as unknown as SSEEventPayload),
    ).toBe("system user text");
  });

});

describe("EventPersistence transient boundary", () => {
  it("§7의 wire-schema SSE 이벤트 전체를 persistence 분류와 대조한다", () => {
    expect(SECTION_7_ALL_EVENT_TYPES).toHaveLength(61);

    const transientTypes = new Set<string>(SECTION_7_TRANSIENT_STREAMING_TYPES);
    for (const eventType of SECTION_7_ALL_EVENT_TYPES) {
      const expectedDurability = transientTypes.has(eventType) ? "transient" : "durable";
      const event = {
        type: eventType,
        ...(transientTypes.has(eventType) ? { _live_only: true } : {}),
      } as unknown as SSEEventPayload;
      expect(EVENT_DURABILITY[eventType]).toBe(expectedDurability);
      expect(shouldPersistEvent(event)).toBe(expectedDurability === "durable");
    }
  });

  it("SSE 밖에서 outbox를 쓰는 내부 이벤트도 같은 분류 정본에 고정한다", () => {
    expect(PERSISTENCE_ONLY_EVENT_TYPES).toHaveLength(1);
    expect(new Set(Object.keys(EVENT_DURABILITY))).toEqual(
      new Set(ALL_PERSISTENCE_EVENT_TYPES),
    );

    for (const eventType of PERSISTENCE_ONLY_EVENT_TYPES) {
      const event = { type: eventType } as unknown as SSEEventPayload;
      expect(EVENT_DURABILITY[eventType]).toBe("durable");
      expect(shouldPersistEvent(event)).toBe(true);
    }
  });

  it("worker durability 판정은 producer의 _live_only 표기를 존중한다", () => {
    const event = {
      type: "progress",
      _live_only: true,
    } as unknown as SSEEventPayload;

    expect(isLiveOnlyEvent(event)).toBe(true);
    expect(shouldPersistEvent(event)).toBe(false);
  });

  it("live-only event는 durable outbox 대상이 아니다", async () => {
    const { appendEvent } = makeMockDB();
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );
    const event = {
      type: "text_delta",
      text: "partial",
      _live_only: true,
    } as unknown as SSEEventPayload;

    expect(isLiveOnlyEvent(event)).toBe(true);
    expect(shouldPersistEvent(event)).toBe(false);
    await expect(ep.enqueueEvent("sess-1", event)).rejects.toThrow(
      /transient live events must not be persisted/,
    );
    expect(ingress.append).not.toHaveBeenCalled();
    expect(appendEvent).not.toHaveBeenCalled();
  });

  it("text lifecycle event는 _live_only가 없어도 durable outbox 대상이 아니다", async () => {
    const { appendEvent } = makeMockDB();
    const ingress = makeMockIngress();
    const ep = new EventPersistence(
      silentLogger,
      ingress.outbox,
      ingress.pump,
    );
    const personal = {
      type:"personal_atom_matches", input_id:"input",
      matches:[{card_id:"private",node_id:null,label:"private",line:"private",score:3,may_be_out_of_date:false}],
    } as SSEEventPayload;
    expect(extractSearchableText(personal)).toBe("");
    await expect(ep.enqueueEvent("sess-1", personal)).rejects.toThrow(/transient live events must not be persisted/);
    const event = { type: "text_delta", text: "partial" } as SSEEventPayload;

    expect(shouldPersistEvent(event)).toBe(false);
    await expect(ep.enqueueEvent("sess-1", event)).rejects.toThrow(
      /transient live events must not be persisted/,
    );
    expect(ingress.append).not.toHaveBeenCalled();
    expect(appendEvent).not.toHaveBeenCalled();
  });
});

describe("EventPersistence.handleSideEffects", () => {
  it("text_delta는 last_message 없이 task.lastAssistantText만 갱신", async () => {
    const { updateLastMessage } = makeMockDB();
    const ep = makeEventPersistence();
    const task = makeTask();
    await ep.handleSideEffects(
      "sess-1",
      { type: "text_delta", text: "hello", timestamp: 1731700000 } as SSEEventPayload,
      task,
    );
    expect(updateLastMessage).not.toHaveBeenCalled();
    expect(task.lastAssistantText).toBe("hello");
  });

  it("progress는 last_message 없이 task.lastProgressText만 갱신", async () => {
    const { updateLastMessage } = makeMockDB();
    const ep = makeEventPersistence();
    const task = makeTask();
    await ep.handleSideEffects(
      "sess-1",
      { type: "progress", text: "Analyzing module", timestamp: 1731700000 } as SSEEventPayload,
      task,
    );
    expect(updateLastMessage).not.toHaveBeenCalled();
    expect(task.lastProgressText).toBe("Analyzing module");
  });

  it("text_end (text 없음) — last_message 갱신 안 함 + lastAssistantText 변경 안 함", async () => {
    const { updateLastMessage } = makeMockDB();
    const ep = makeEventPersistence();
    const task = makeTask({ lastAssistantText: "previous" });
    await ep.handleSideEffects(
      "sess-1",
      { type: "text_end", timestamp: 1731700001 } as SSEEventPayload,
      task,
    );
    expect(updateLastMessage).not.toHaveBeenCalled();
    expect(task.lastAssistantText).toBe("previous");  // 변경 없음
  });

  it("prompt_suggestion은 영속 대상이지만 last_message와 lastAssistantText는 건드리지 않는다", async () => {
    const { updateLastMessage } = makeMockDB();
    const ep = makeEventPersistence();
    const task = makeTask({ lastAssistantText: "previous" });
    await ep.handleSideEffects(
      "sess-1",
      { type: "prompt_suggestion", text: "next", timestamp: 1731700002 } as SSEEventPayload,
      task,
    );
    expect(updateLastMessage).not.toHaveBeenCalled();
    expect(task.lastAssistantText).toBe("previous");
  });

  it("legacy cumulative text_delta는 매번 덮어쓴다", async () => {
    const ep = makeEventPersistence();
    const task = makeTask();
    await ep.handleSideEffects(
      "sess-1",
      { type: "text_delta", text: "A", timestamp: 1 } as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("A");
    await ep.handleSideEffects(
      "sess-1",
      { type: "text_delta", text: "AB", timestamp: 2 } as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("AB");
    await ep.handleSideEffects(
      "sess-1",
      { type: "text_delta", text: "ABC", timestamp: 3 } as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("ABC");
  });

  it("app-server text_delta chunk는 text_start 이후 누적한다", async () => {
    const ep = makeEventPersistence();
    const task = makeTask({ lastAssistantText: "previous turn" });
    await ep.handleSideEffects(
      "sess-1",
      { type: "text_start", timestamp: 1 } as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("");
    await ep.handleSideEffects(
      "sess-1",
      {
        type: "text_delta",
        text: "Hello",
        raw_event_type: "item/agentMessage/delta",
        timestamp: 2,
      } as SSEEventPayload,
      task,
    );
    await ep.handleSideEffects(
      "sess-1",
      {
        type: "text_delta",
        text: ".",
        raw_event_type: "item/agentMessage/delta",
        timestamp: 3,
      } as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("Hello.");
  });

  it("Claude 조각 delta는 누적하고 최종 assistant_message가 전문으로 덮는다", async () => {
    const ep = makeEventPersistence();
    const task = makeTask({ lastAssistantText: "previous turn" });
    await ep.handleSideEffects(
      "sess-1",
      {
        type: "text_start",
        item_id: "claude-item-1",
        raw_event_type: "claude/stream_event",
        _live_only: true,
        timestamp: 1,
      } as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("");
    await ep.handleSideEffects(
      "sess-1",
      {
        type: "text_delta",
        text: "안녕",
        item_id: "claude-item-1",
        raw_event_type: "claude/stream_event",
        _live_only: true,
        timestamp: 2,
      } as SSEEventPayload,
      task,
    );
    await ep.handleSideEffects(
      "sess-1",
      {
        type: "text_delta",
        text: " 하세요",
        item_id: "claude-item-1",
        raw_event_type: "claude/stream_event",
        _live_only: true,
        timestamp: 3,
      } as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("안녕 하세요");
    await ep.handleSideEffects(
      "sess-1",
      {
        type: "assistant_message",
        content: "안녕 하세요!",
        item_id: "claude-item-1",
        raw_event_type: "claude/assistant_message",
        _final_for_live_stream: true,
        timestamp: 4,
      } as unknown as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("안녕 하세요!");
  });

  it("Antigravity 조각 delta도 lastAssistantText에 누적한다", async () => {
    const ep = makeEventPersistence();
    const task = makeTask({ lastAssistantText: "previous turn" });
    const identity = {
      item_id: "0",
      thread_id: "conversation-1",
      turn_id: "turn-1",
      raw_event_type: "antigravity/agent_response",
      _live_only: true,
    };
    await ep.handleSideEffects(
      "sess-1",
      { type: "text_start", ...identity, timestamp: 1 } as SSEEventPayload,
      task,
    );
    await ep.handleSideEffects(
      "sess-1",
      { type: "text_delta", text: "이미지와 ", ...identity, timestamp: 2 } as SSEEventPayload,
      task,
    );
    await ep.handleSideEffects(
      "sess-1",
      { type: "text_delta", text: "상단 HUD", ...identity, timestamp: 3 } as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("이미지와 상단 HUD");
  });

  it("[SILENT] 답은 앞 턴의 답을 지우고 빈 글로 둔다", async () => {
    const ep = makeEventPersistence();
    const task = makeTask({ lastAssistantText: "previous turn" });
    await ep.handleSideEffects(
      "sess-1",
      { type: "assistant_message", content: " [SILENT]\n", timestamp: 1 } as unknown as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("");
  });

  it("[SILENT]로 시작하지만 더 긴 답은 그대로 둔다", async () => {
    const ep = makeEventPersistence();
    const task = makeTask();
    await ep.handleSideEffects(
      "sess-1",
      { type: "assistant_message", content: "[SILENT] 이 아닌 보통 답", timestamp: 1 } as unknown as SSEEventPayload,
      task,
    );
    expect(task.lastAssistantText).toBe("[SILENT] 이 아닌 보통 답");
  });

  it("assistant_message is captured in runtime state without a worker DB mutation", async () => {
    const { updateLastMessage } = makeMockDB();
    const ep = makeEventPersistence();
    const task = makeTask({ lastAssistantText: "Hel" });
    const event = {
      type: "assistant_message",
      content: "Hello final answer",
      timestamp: 4,
      raw_event_type: "item/completed",
      tool_use_id: "item-1",
      _final_for_live_stream: true,
    } as unknown as SSEEventPayload;

    await ep.handleSideEffects("sess-1", event, task);

    expect(task.lastAssistantText).toBe("Hello final answer");
    expect(updateLastMessage).not.toHaveBeenCalled();
    expect(extractSearchableText(event)).toBe("Hello final answer");
  });

  it("preview 200자 cap preserves surrogate pairs in the typed effect", async () => {
    const ingress = makeMockIngress();
    const ep = new EventPersistence(silentLogger, ingress.outbox, ingress.pump);
    const long = `${"a".repeat(199)}😀tail`;
    await ep.enqueueEvent(
      "sess-1",
      {
        type: "assistant_message",
        content: long,
        timestamp: 1,
      } as unknown as SSEEventPayload,
    );
    const effect = ingress.append.mock.calls[0]?.[0].session_effect;
    expect(effect.last_message.preview).toBe(`${"a".repeat(199)}😀`);
    expect(Array.from(effect.last_message.preview)).toHaveLength(200);
  });

  it("F-3A T3: preview 없는 이벤트 (text_start/text_end/session 등) — broadcaster 호출 안 함", async () => {
    const { updateLastMessage } = makeMockDB();
    const { emitSessionMessageUpdated } = makeMockBroadcaster();
    const ep = makeEventPersistence();

    for (const ev of [
      { type: "text_start", timestamp: 1 },
      { type: "text_end", timestamp: 2 },
      { type: "session", session_id: "thr-1", timestamp: 3 },
      { type: "tool_start", timestamp: 4 },
    ] as SSEEventPayload[]) {
      await ep.handleSideEffects("sess-1", ev, makeTask());
    }

    expect(updateLastMessage).not.toHaveBeenCalled();
    expect(emitSessionMessageUpdated).not.toHaveBeenCalled();
  });

});
