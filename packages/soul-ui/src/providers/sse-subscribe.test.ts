import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
} from "vitest";

/**
 * 각 테스트에서 MockEventSource의 모든 인스턴스에 접근하기 위한 저장소.
 * createSSESubscribe는 내부에서 `new EventSource(url)`을 호출하는데, 우리는
 * 외부에서 해당 인스턴스의 onerror / listener를 직접 호출해야 한다.
 */
const instances: MockEventSource[] = [];
let onlineEvents: EventTarget;

class MockEventSource {
  url: string;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  closed = false;
  listeners = new Map<string, Array<(e: MessageEvent) => void>>();

  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;

  constructor(url: string) {
    this.url = url;
    instances.push(this);
  }

  addEventListener(type: string, cb: (e: MessageEvent) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }

  // Test helpers
  emitOpen() {
    this.readyState = 1;
    this.onopen?.();
  }

  emit(type: string, data: unknown, lastEventId: number) {
    const list = this.listeners.get(type) ?? [];
    const evt = {
      data: JSON.stringify(data),
      lastEventId: String(lastEventId),
    } as unknown as MessageEvent;
    for (const cb of list) cb(evt);
  }

  /**
   * Non-MessageEvent 형태의 오류 — 실제 네트워크 끊김 시 브라우저가 보내는 형태.
   * createSSESubscribe는 이 경우 close() + 지수 백오프 재연결을 스케줄한다.
   */
  emitError() {
    // 반드시 MessageEvent가 아니어야 한다 (MessageEvent면 재연결하지 않음)
    this.onerror?.(new Event("error"));
  }
}

beforeEach(() => {
  instances.length = 0;
  onlineEvents = new EventTarget();
  (globalThis as unknown as { EventSource: typeof MockEventSource }).EventSource =
    MockEventSource;
  vi.stubGlobal("window", onlineEvents);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// EventSource mock이 먼저 적용된 뒤 로드되도록 동적 import를 사용한다.
const loadModule = async () => {
  vi.resetModules();
  const mod = await import("./sse-subscribe");
  return mod.createSSESubscribe;
};

describe("createSSESubscribe — 재연결 및 lastEventId 전달", () => {
  it("초기 연결은 lastEventId 쿼리 없이 baseUrl을 사용한다", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    const unsubscribe = createSSESubscribe({ baseUrl, onEvent: vi.fn() });

    expect(instances).toHaveLength(1);
    expect(instances[0].url).toBe(baseUrl);

    unsubscribe();
  });

  it("initialLastEventId > 0이면 초기 URL에 lastEventId 쿼리가 포함된다", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    const unsubscribe = createSSESubscribe({
      baseUrl,
      onEvent: vi.fn(),
      initialLastEventId: 42,
    });

    expect(instances[0].url).toBe(`${baseUrl}?lastEventId=42`);

    unsubscribe();
  });

  it("수신한 이벤트는 onEvent로 전달되고 eventId가 누적된다", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    const onEvent = vi.fn();
    const unsubscribe = createSSESubscribe({ baseUrl, onEvent });

    instances[0].emit(
      "folder_updated",
      {
        type: "folder_updated",
        folderId: "folder-1",
      },
      15,
    );

    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "folder_updated" }),
      15,
    );

    unsubscribe();
  });

  it("turn_summary named event를 durable eventId와 함께 전달한다", async () => {
    const createSSESubscribe = await loadModule();
    const onEvent = vi.fn();
    const unsubscribe = createSSESubscribe({
      baseUrl: "/api/sessions/abc/events",
      onEvent,
    });

    instances[0].emit(
      "turn_summary",
      {
        type: "turn_summary",
        content: "구현 방향을 확정하고 테스트를 시작했다.",
        turn_start_event_id: 101,
        final_response_event_id: 119,
        parent_event_id: 119,
        model: "gpt-5.6-terra",
        latency_ms: 800,
        attempts: 1,
        timestamp: 1785400000,
        _event_id: 140,
      },
      140,
    );

    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "turn_summary",
        final_response_event_id: 119,
      }),
      140,
    );

    unsubscribe();
  });

  it("context_manifest named event를 관측 이벤트로 전달한다", async () => {
    const createSSESubscribe = await loadModule();
    const onEvent = vi.fn();
    const unsubscribe = createSSESubscribe({
      baseUrl: "/api/sessions/abc/events",
      onEvent,
    });

    instances[0].emit(
      "context_manifest",
      {
        type: "context_manifest",
        compiler_version: "phase-a.v1",
        spec_hash: "a".repeat(64),
        source_count: 0,
        total_chars: 0,
        total_token_estimate: 0,
        sources: [],
      },
      141,
    );

    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "context_manifest", source_count: 0 }),
      141,
    );

    unsubscribe();
  });

  it("id 없는 _live_only 이벤트는 브라우저 lastEventId가 남아 있어도 eventId=0으로 전달한다", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    let committed = 0;
    const onEvent = vi.fn((_event: unknown, eventId: number) => {
      if (eventId > 0) committed = eventId;
    });
    const unsubscribe = createSSESubscribe({
      baseUrl,
      onEvent,
      getLastEventId: () => committed,
    });

    instances[0].emit(
      "user_message",
      { type: "user_message", text: "go", _event_id: 10 },
      10,
    );
    instances[0].emit(
      "text_start",
      {
        type: "text_start",
        _live_only: true,
        tool_use_id: "msg-live",
      },
      10,
    );
    instances[0].emit(
      "text_delta",
      {
        type: "text_delta",
        text: "streaming",
        _live_only: true,
        tool_use_id: "msg-live",
      },
      10,
    );

    expect(onEvent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ type: "user_message" }),
      10,
    );
    expect(onEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ type: "text_start" }),
      0,
    );
    expect(onEvent).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ type: "text_delta" }),
      0,
    );

    instances[0].emitError();
    vi.advanceTimersByTime(3000);
    expect(instances[1].url).toBe(`${baseUrl}?lastEventId=10`);

    unsubscribe();
  });

  it("연결 오류 후 재연결 URL에 lastEventId 쿼리가 포함된다", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    let committed = 0;
    const onEvent = vi.fn((_event: unknown, eventId: number) => {
      if (eventId > 0) committed = eventId;
    });
    const onStatusChange = vi.fn();
    const unsubscribe = createSSESubscribe({
      baseUrl,
      onEvent,
      onStatusChange,
      getLastEventId: () => committed,
    });

    instances[0].emit(
      "folder_updated",
      { type: "folder_updated", folderId: "folder-1" },
      15,
    );

    instances[0].emitError();
    expect(instances[0].closed).toBe(true);
    expect(onStatusChange).toHaveBeenCalledWith("error");

    vi.advanceTimersByTime(3000);
    expect(instances).toHaveLength(2);
    expect(instances[1].url).toBe(`${baseUrl}?lastEventId=15`);

    instances[1].emit(
      "folder_updated",
      {
        type: "folder_updated",
        folderId: "folder-1",
      },
      16,
    );

    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(onEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "folder_updated" }),
      16,
    );

    unsubscribe();
  });

  it("두 번째 재연결은 지수 백오프로 6000ms 대기한다", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    const unsubscribe = createSSESubscribe({ baseUrl, onEvent: vi.fn() });

    // 첫 번째 오류 → 3000ms 대기
    instances[0].emitError();
    vi.advanceTimersByTime(3000);
    expect(instances).toHaveLength(2);

    // 두 번째 오류 → 6000ms 대기
    instances[1].emitError();
    vi.advanceTimersByTime(5999);
    expect(instances).toHaveLength(2); // 아직 생성 안됨
    vi.advanceTimersByTime(1);
    expect(instances).toHaveLength(3); // 6000ms 경과 → 생성

    unsubscribe();
  });

  it("20회 재연결 예산 소진 뒤 online 전환은 연결 하나만 다시 연다", async () => {
    const createSSESubscribe = await loadModule();
    const unsubscribe = createSSESubscribe({
      baseUrl: "/api/sessions/abc/events",
      onEvent: vi.fn(),
    });

    for (let attempt = 0; attempt <= 20; attempt += 1) {
      instances.at(-1)?.emitError();
      if (attempt < 20) vi.advanceTimersByTime(30000);
    }

    expect(instances).toHaveLength(21);
    expect(instances[20].closed).toBe(true);

    onlineEvents.dispatchEvent(new Event("online"));
    onlineEvents.dispatchEvent(new Event("online"));

    expect(instances).toHaveLength(22);
    expect(instances[21].closed).toBe(false);

    unsubscribe();
  });

  it("reconnects from the externally committed cursor, not merely received events", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    let committed = 7;
    const unsubscribe = createSSESubscribe({
      baseUrl,
      onEvent: vi.fn(),
      getLastEventId: () => committed,
    });

    expect(instances[0].url).toBe(`${baseUrl}?lastEventId=7`);
    instances[0].emit(
      "assistant_message",
      { type: "assistant_message", text: "received but not committed", _event_id: 9 },
      9,
    );
    instances[0].emitError();
    vi.advanceTimersByTime(3000);
    expect(instances[1].url).toBe(`${baseUrl}?lastEventId=7`);

    committed = 9;
    instances[1].emitOpen();
    instances[1].emitError();
    vi.advanceTimersByTime(3000);
    expect(instances[2].url).toBe(`${baseUrl}?lastEventId=9`);

    unsubscribe();
  });

  it("does not treat history_sync receipt as a committed cursor", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    const unsubscribe = createSSESubscribe({
      baseUrl,
      onEvent: vi.fn(),
      initialLastEventId: 5,
      getLastEventId: () => 5,
    });

    instances[0].emit(
      "history_sync",
      { type: "history_sync", last_event_id: 99, is_live: true },
      0,
    );
    instances[0].emitError();
    vi.advanceTimersByTime(3000);

    expect(instances[1].url).toBe(`${baseUrl}?lastEventId=5`);
    unsubscribe();
  });

  it("구독 해제 시 EventSource가 close되고 pending reconnect도 취소된다", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    const unsubscribe = createSSESubscribe({
      baseUrl,
      onEvent: vi.fn(),
    });

    // 오류 → pending reconnect 타이머 생성
    instances[0].emitError();
    expect(instances[0].closed).toBe(true);

    // 구독 해제 후 reconnect 지연이 경과해도 새 연결이 만들어지지 않아야 함
    unsubscribe();
    vi.advanceTimersByTime(10000);
    expect(instances).toHaveLength(1);
  });

  it("uses a history_sync cursor only after the consumer commits it", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    let committed = 0;
    const onEvent = vi.fn((event: { type: string; last_event_id?: number }) => {
      if (event.type === "history_sync") committed = event.last_event_id ?? 0;
    });
    const unsubscribe = createSSESubscribe({
      baseUrl,
      onEvent,
      getLastEventId: () => committed,
    });

    // history_sync는 SSE id 필드 없이 (lastEventId=0) payload.last_event_id로 baseline 전달
    instances[0].emit(
      "history_sync",
      {
        type: "history_sync",
        last_event_id: 99,
        is_live: true,
        reset_required: true,
      },
      0,
    );

    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "history_sync", reset_required: true }),
      0,
    );

    // Consumer 처리 성공 뒤 commit된 baseline만 재연결 URL에 반영한다.
    instances[0].emitError();
    vi.advanceTimersByTime(3000);
    expect(instances).toHaveLength(2);
    expect(instances[1].url).toBe(`${baseUrl}?lastEventId=99`);

    unsubscribe();
  });

  it("subscribe URL에 mode 파라미터가 포함되지 않는다 (회귀 가드)", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    const unsubscribe = createSSESubscribe({
      baseUrl,
      onEvent: vi.fn(),
      initialLastEventId: 5,
    });

    // mode 파라미터는 양 서버에서 모두 제거됨 — URL에 포함되어선 안 됨
    expect(instances[0].url).not.toContain("mode=");
    expect(instances[0].url).toBe(`${baseUrl}?lastEventId=5`);

    unsubscribe();
  });

  it("서버가 named 'error' 이벤트(MessageEvent)를 보내면 재연결하지 않는다", async () => {
    const createSSESubscribe = await loadModule();
    const baseUrl = "/api/sessions/abc/events";
    const onStatusChange = vi.fn();
    const unsubscribe = createSSESubscribe({
      baseUrl,
      onEvent: vi.fn(),
      onStatusChange,
    });

    // 서버가 보낸 것처럼 MessageEvent 인스턴스를 전달
    const messageEvent = new MessageEvent("error", {
      data: "server-side error payload",
    });
    instances[0].onerror?.(messageEvent);

    // 연결은 유지되어야 함 (close되지 않음)
    expect(instances[0].closed).toBe(false);
    // 상태가 "error"로 바뀌지 않아야 함
    expect(onStatusChange).not.toHaveBeenCalledWith("error");

    unsubscribe();
  });
});

describe("personal Atom matches", () => {
  it("keeps the preceding numbered message when EventSource repeats its ID", async () => {
    const subscribe = await loadModule();
    const { processEventsBatch } = await import("../stores/event-processor");
    const { createProcessingContext } = await import("../stores/processing-context");
    const { flattenTree } = await import("../lib/flatten-tree");
    const { createI18n } = await import("@soulstream/i18n");
    const ctx = createProcessingContext();
    let batch = processEventsBatch([], ctx, null, "abc", null, 0);
    const stop = subscribe({
      baseUrl: "/api/sessions/abc/events",
      getLastEventId: () => batch.maxEventId,
      onEvent(event, eventId) {
        batch = processEventsBatch([{ event, eventId }], ctx, batch.root, "abc", null, batch.maxEventId);
      },
    });
    const input_id = "test-123456789012";
    instances[0].emit("user_message", { type: "user_message", input_id, text: "go", _event_id: 10 }, 10);
    instances[0].emit("personal_atom_matches", {
      type: "personal_atom_matches", input_id, _live_only: true,
      matches: [{ card_id: "a", node_id: null, label: "Plan", line: "Notes", score: 2.7, may_be_out_of_date: true }],
    }, 10);
    expect(batch.maxEventId).toBe(10);
    expect(batch.notifications).toEqual([]);
    const history = processEventsBatch([{ event: { type: "user_message", text: "old" } as never, eventId: 5 }],
      ctx, batch.root, "abc", null, 10, true);
    const rows = flattenTree(history.root, { text: { t: createI18n("en").t, language: "en" } });
    expect(rows.map(row => row.eventId)).toEqual([5, 10, undefined]);
    expect(rows[1].content).toBe("go");
    expect(rows[2].treeNodeType).toBe("personal_atom_matches");
    stop();
  });
});

it("resumes in order after repeated transport closes using only the committed cursor", async () => {
  const subscribe = await loadModule();
  const delivered: number[] = [];
  const baseUrl = "/api/sessions/abc/events";
  const dispose = subscribe({
    baseUrl,
    getLastEventId: () => delivered.at(-1) ?? 0,
    onEvent: (_, id) => { delivered.push(id); },
  });
  for (const id of [1, 2]) {
    const source = instances[id - 1];
    source.emitOpen();
    source.emit("assistant_message", { type: "assistant_message" }, id);
    source.emitError();
    vi.advanceTimersByTime(3000);
    expect(instances[id].url).toBe(`${baseUrl}?lastEventId=${id}`);
  }
  expect(delivered).toEqual([1, 2]);
  dispose();
});
