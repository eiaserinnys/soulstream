import { getEventListeners } from "node:events";

import { describe, expect, it, vi } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import type { LiveSearchSql } from "../src/runtime/live_db_sql.js";
import { EventReadRepository } from "../src/control_plane/repositories/event_read_repository.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";

describe("session-data read repositories", () => {
  it("reads only existing session ids in one query", async () => {
    const { sql, calls } = createSql(() => [{ session_id: "s1" }]);
    const repository = new SessionReadRepository(sql);
    await expect(repository.listExistingSessionIds(["s1", "missing"])).resolves.toEqual(["s1"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.text).toContain("session_id = ANY(");
    expect(calls[0]?.values).toEqual([["s1", "missing"]]);
  });
  it("owns all four session read queries and normalizes numeric summary fields", async () => {
    const now = new Date("2026-08-06T00:00:00.000Z");
    const { sql, calls } = createSql((text) => {
      if (text.includes("session_get(")) return [{
        session_id: "s1",
        folder_id: null,
        predecessor_session_id: null,
      }];
      if (text.includes("WITH paged AS")) return [{
        session_id: "s1",
        display_name: "Session",
        created_at: now,
        updated_at: now,
        ...(text.includes("s.agent_id") ? { agent_id: "agent-q" } : {}),
        node_id: "node-a",
        event_count: "4",
        last_event_id: "9",
        last_read_event_id: "5",
        total_count: "12",
      }];
      if (text.includes("WITH filtered AS")) return [{
        session_id: "s2",
        display_name: "Running",
        updated_at: now,
        total_count: "1",
      }];
      if (text.includes("SELECT COUNT(*) AS count")) return [{ count: "1" }];
      if (text.includes("FROM sessions s")) return [{ session_id: "s1" }];
      return [];
    });
    const repository = new SessionReadRepository(sql);

    await expect(repository.getSession("s1")).resolves.toMatchObject({ session_id: "s1" });
    await expect(repository.listSessionsSummary({ limit: 10, offset: 0 }))
      .resolves.toMatchObject({
        total: 12,
        sessions: [{
          agent_id: "agent-q",
          node_id: "node-a",
          event_count: 4,
          last_event_id: 9,
          last_read_event_id: 5,
        }],
      });
    await expect(repository.listRunningSessionsSummary({ limit: 15, excludeSessionId: "s1" }))
      .resolves.toMatchObject({ total: 1, sessions: [{ session_id: "s2" }] });
    await expect(repository.listSessionsForUpstreamDump({ limit: 20, offset: 0, nodeId: "node-a" }))
      .resolves.toEqual({ sessions: [{ session_id: "s1", binding_warnings: [] }], total: 1 });

    expect(calls.map((call) => call.text)).toEqual(expect.arrayContaining([
      expect.stringContaining("session_get("),
      expect.stringContaining("WITH paged AS"),
      expect.stringContaining("WITH filtered AS"),
      expect.stringContaining("FROM sessions s"),
    ]));
    const summaryQuery = calls.find((call) => call.text.includes("WITH paged AS"))?.text;
    expect(summaryQuery).toBeDefined();
    expect(summaryQuery).not.toContain("session_list_summary(");
    expect(summaryQuery).toContain("s.agent_id");
    expect(summaryQuery!.indexOf("LIMIT")).toBeLessThan(summaryQuery!.indexOf("FROM events"));
  });

  it("reads the caller chain in one recursive query with a cycle guard", async () => {
    const { sql, calls } = createSql((text) => {
      if (!text.includes("WITH RECURSIVE chain")) return [];
      return [
        {
          session_id: "s1",
          caller_session_id: "caller",
          model_preset: "claude-sigma",
          model: "opus",
          agent_id: "agent-s",
          depth: 0,
        },
        {
          session_id: "caller",
          caller_session_id: null,
          model_preset: null,
          model: null,
          agent_id: "agent-q",
          depth: 1,
        },
      ];
    });
    const repository = new SessionReadRepository(sql);

    const chain = await repository.getSessionCallerChain("s1");

    expect(chain.root).toEqual({
      session_id: "s1",
      caller_session_id: "caller",
      model_preset: "claude-sigma",
      model: "opus",
      agent_id: "agent-s",
    });
    expect(chain.ancestors).toEqual([{
      session_id: "caller",
      caller_session_id: null,
      model_preset: null,
      model: null,
      agent_id: "agent-q",
    }]);
    const queries = calls.filter((call) => call.text.includes("WITH RECURSIVE chain"));
    expect(queries).toHaveLength(1);
    expect(queries[0]?.text).toContain("visited");
    expect(queries[0]?.text).toContain("depth <");
    expect(queries[0]?.values).toEqual(["s1"]);
  });

  it("reads only the owner node column and returns null for a missing session", async () => {
    const { sql, calls } = createSql((text) => {
      if (text.includes("SELECT node_id FROM sessions")) return [{ node_id: "node-a" }];
      return [];
    });
    const repository = new SessionReadRepository(sql);

    await expect(repository.getSessionOwnerNode("s1")).resolves.toEqual({ node_id: "node-a" });
    const query = calls.find((call) => call.text.includes("SELECT node_id FROM sessions"));
    expect(query?.text).not.toContain("SELECT *");
    expect(query?.values).toEqual(["s1"]);

    const { sql: emptySql } = createSql(() => []);
    await expect(new SessionReadRepository(emptySql).getSessionOwnerNode("missing"))
      .resolves.toBeNull();
  });

  it("returns an empty chain root when the session row is missing", async () => {
    const { sql } = createSql(() => []);
    const repository = new SessionReadRepository(sql);

    await expect(repository.getSessionCallerChain("missing")).resolves.toEqual({
      root: null,
      ancestors: [],
    });
  });

  it("owns event read operations and preserves payload contracts", async () => {
    const now = new Date("2026-08-06T00:00:00.000Z");
    const event = {
      id: 7,
      session_id: "s1",
      event_type: "user_message",
      payload: { text: "hello" },
      searchable_text: "hello",
      created_at: now,
    };
    const olderEvent = {
      ...event,
      id: 6,
      payload: { text: "older" },
      searchable_text: "older",
    };
    const rangeEvent = {
      ...event,
      id: 8,
      event_type: "error",
      payload: { error_code: "claude_rate_limit_stop_failure", resets_at: "2026-08-06T00:30:00Z" },
    };
    const { sql, calls } = createSql((text) => {
      if (text.includes("event_count(")) return [{ event_count: "8" }];
      if (text.includes("event_stream_raw(")) return [{
        id: 7,
        event_type: "user_message",
        payload_text: '{"text":"hello"}',
      }];
      if (text.includes("event_read_one(")) return [{ ...event, parent_event_id: 6 }];
      if (text.includes("AND id >") && text.includes("AND id <")) return [rangeEvent];
      if (text.includes("WITH picked AS")) {
        return text.includes("AND e.id >") ? [event] : [event, olderEvent];
      }
      if (text.includes("SELECT COUNT(*)::integer AS total_count")) {
        return [{ total_count: "3" }];
      }
      if (text.includes("event_search(") || text.includes("session_id_search(")) {
        return [{ ...event, score: "0.5" }];
      }
      if (text.includes("ORDER BY id DESC")) return [event, olderEvent];
      if (text.includes("event_read(")) return [event];
      return [];
    });
    const searchConnection = {
      sql: sql as unknown as LiveSearchSql,
      close: vi.fn(async () => undefined),
      discard: vi.fn(async () => undefined),
    };
    const repository = new EventReadRepository(sql, {
      open: vi.fn(async () => searchConnection),
    });

    await expect(repository.countEvents("s1")).resolves.toBe(8);
    await expect(repository.readEvents("s1", 0, 50, ["user_message"]))
      .resolves.toEqual([event]);
    await expect(repository.readRecentEvents("s1", 50, ["user_message"]))
      .resolves.toEqual([olderEvent, event]);
    await expect(repository.readRecentEventsAfter("s1", 5, 1, ["user_message"]))
      .resolves.toEqual({ events: [event], total: 3 });
    await expect(repository.readEventsBetween("s1", 5, 9, ["credential_alert", "error"]))
      .resolves.toEqual([rangeEvent]);
    await expect(repository.readOneEvent("s1", 7))
      .resolves.toMatchObject({ id: 7, parent_event_id: 6, payload: { text: "hello" } });
    await expect(repository.streamEventsRaw("s1"))
      .resolves.toEqual([{ id: 7, event_type: "user_message", payload_text: '{"text":"hello"}' }]);
    await expect(repository.searchEvents("hello", ["s1"], 10, ["user_message"]))
      .resolves.toMatchObject([{ score: 0.5 }]);
    await expect(repository.searchEventsBySessionId("s1", null, 10))
      .resolves.toMatchObject([{ score: 0.5 }]);

    expect(calls.map((call) => call.text)).toEqual(expect.arrayContaining([
      expect.stringContaining("event_count("),
      expect.stringContaining("event_read("),
      expect.stringContaining("WITH picked AS"),
      expect.stringContaining("ORDER BY e.id DESC"),
      expect.stringContaining("id > ? AND id < ?"),
      expect.stringContaining("event_read_one("),
      expect.stringContaining("event_stream_raw("),
      expect.stringContaining("event_search("),
      expect.stringContaining("session_id_search("),
    ]));
    expect(searchConnection.close).toHaveBeenCalledTimes(2);
    const rangeCall = calls.find((call) =>
      call.text.includes("AND id >") && call.text.includes("AND id <"));
    expect(rangeCall?.values).toEqual(["s1", 5, 9, ["credential_alert", "error"]]);
  });

  it("filters metadata rows by metadata_type in a direct SQL query", async () => {
    const now = new Date("2026-11-12T00:00:00.000Z");
    const event = {
      id: 12,
      session_id: "s1",
      event_type: "metadata",
      payload: { metadata_type: "persistent_generation" },
      searchable_text: "",
      created_at: now,
    };
    const { sql, calls } = createSql((text) => {
      if (text.includes("payload->>'metadata_type' = ANY")) return [event];
      if (text.includes("event_read(")) return [event];
      return [];
    });
    const repository = new EventReadRepository(sql);

    await expect(repository.readEvents(
      "s1",
      4,
      50,
      ["metadata"],
      undefined,
      ["persistent_generation"],
    )).resolves.toEqual([event]);
    await expect(repository.readEvents(
      "s1",
      4,
      50,
      ["metadata"],
      undefined,
      [],
    )).resolves.toEqual([event]);

    const filteredCall = calls.find((call) =>
      call.text.includes("payload->>'metadata_type' = ANY"));
    expect(filteredCall).toBeDefined();
    expect(filteredCall?.text).toContain("FROM events");
    expect(filteredCall?.text).toContain("AND id > ?");
    expect(filteredCall?.text).toContain("ORDER BY id ASC");
    expect(filteredCall?.text).not.toContain("event_read(");
    expect(filteredCall?.values).toEqual([
      "s1",
      4,
      ["metadata"],
      ["metadata"],
      ["persistent_generation"],
      50,
    ]);
    expect(calls.filter((call) => call.text.includes("event_read("))).toHaveLength(1);
  });

  it("reads metadata rows newest first only when order is desc", async () => {
    const now = new Date("2026-11-12T00:00:00.000Z");
    const event = {
      id: 12,
      session_id: "s1",
      event_type: "metadata",
      payload: { metadata_type: "persistent_generation" },
      searchable_text: "",
      created_at: now,
    };
    const { sql, calls } = createSql((text) => {
      if (text.includes("ORDER BY id DESC")) return [event];
      return [];
    });
    const repository = new EventReadRepository(sql);

    await expect(repository.readEvents(
      "s1",
      4,
      5,
      ["metadata"],
      undefined,
      ["persistent_generation"],
      "desc",
    )).resolves.toEqual([event]);

    const call = calls[0]!;
    expect(call.text).toContain("FROM events");
    expect(call.text).toContain("AND id > ?");
    expect(call.text).toContain("event_type = 'metadata'");
    // 플래너가 JSON 추출 비교의 기본 선택도(0.005)로 Bitmap Heap Scan + Sort를 고르지 않게
    // CASE boolean(선택도 0.5)으로 감싼 형태를 유지한다. ?는 바인딩 자리이고 뒤의 ::text[]는
    // 파라미터 배열 캐스트다.
    expect(call.text).toContain(
      "CASE WHEN payload->>'metadata_type' = ANY(?::text[]) THEN true ELSE false END",
    );
    expect(call.text).toContain("ORDER BY id DESC");
    expect(call.text).not.toContain("event_read(");
    expect(call.values).toEqual(["s1", 4, ["persistent_generation"], 5]);
  });

  it("cancels and discards its owned event search connection on request abort", async () => {
    let rejectPending!: (error: Error) => void;
    let resolveDispatched!: () => void;
    const dispatched = new Promise<void>((resolve) => { resolveDispatched = resolve; });
    const cancel = vi.fn(() => rejectPending(new Error("cancelled")));
    const pending = new Promise<readonly Record<string, unknown>[]>((_resolve, reject) => {
      rejectPending = reject;
    }) as Promise<readonly Record<string, unknown>[]> & {
      cancel: () => void;
      canceller: (query: unknown) => void;
    };
    pending.cancel = cancel;
    pending.canceller = () => cancel();
    const searchSql = vi.fn(() => {
      resolveDispatched();
      return pending;
    }) as unknown as LiveSearchSql;
    const connection = {
      sql: searchSql,
      close: vi.fn(async () => undefined),
      discard: vi.fn(async () => undefined),
    };
    const repository = new EventReadRepository(
      vi.fn() as unknown as SqlClient,
      { open: vi.fn(async () => connection) },
    );
    const controller = new AbortController();
    const result = repository.searchEvents("slow query", null, 10, null, controller.signal);
    await dispatched;
    controller.abort(new Error("caller disconnected"));

    await expect(result).rejects.toThrow("caller disconnected");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(connection.discard).toHaveBeenCalled();
    expect(connection.close).not.toHaveBeenCalled();
  });

  it("cancels only the shared-pool event read query on request abort", async () => {
    let rejectPending!: (error: Error) => void;
    let resolveDispatched!: () => void;
    const dispatched = new Promise<void>((resolve) => { resolveDispatched = resolve; });
    const cancelError = Object.assign(
      new Error("canceling statement due to user request"),
      { code: "57014" },
    );
    const canceller = vi.fn(() => rejectPending(cancelError));
    const pending = new Promise<readonly Record<string, unknown>[]>(
      (_resolve, reject) => { rejectPending = reject; },
    ) as Promise<readonly Record<string, unknown>[]> & {
      cancel: () => void;
      canceller: (query: unknown) => void;
    };
    pending.cancel = vi.fn();
    pending.canceller = canceller;
    const sql = vi.fn(() => {
      resolveDispatched();
      return pending;
    }) as unknown as SqlClient;
    const repository = new EventReadRepository(sql);
    const controller = new AbortController();
    const result = repository.readEvents(
      "s1", 0, 10, undefined, undefined, undefined, undefined, controller.signal,
    );
    await dispatched;
    controller.abort(new Error("caller disconnected"));

    // 취소로 난 57014가 아니라 신호의 이유(취소 오류)로 끝난다.
    await expect(result).rejects.toThrow("caller disconnected");
    expect(canceller).toHaveBeenCalledTimes(1);
    expect(sql).toHaveBeenCalledTimes(1);
  });

  it("removes the abort listener after a normal read and skips an already aborted query", async () => {
    const { sql } = createSql(() => []);
    const repository = new EventReadRepository(sql);
    const controller = new AbortController();

    await repository.readEvents(
      "s1", 0, 10, undefined, undefined, undefined, undefined, controller.signal,
    );
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);

    const abortedSql = vi.fn() as unknown as SqlClient;
    const abortedRepository = new EventReadRepository(abortedSql);
    const abortedController = new AbortController();
    abortedController.abort(new Error("already gone"));
    await expect(abortedRepository.countEvents("s1", abortedController.signal))
      .rejects.toThrow("already gone");
    expect(abortedSql).not.toHaveBeenCalled();
  });
});

interface FakeCall {
  text: string;
  values: unknown[];
}

// postgres.js는 sql`...` 조각을 값 자리에 끼우면 원문에 펼쳐 한 문장으로 만든다. 가짜도 같은 모양으로 펼쳐 기록한다.
function createSql(resultFor: (text: string, values: unknown[]) => unknown[]) {
  const calls: FakeCall[] = [];
  const parts = new WeakMap<object, { strings: readonly string[]; values: unknown[]; call: FakeCall }>();
  const flatten = (strings: readonly string[], values: unknown[]): { text: string; values: unknown[] } => {
    let text = strings[0]!;
    const flatValues: unknown[] = [];
    values.forEach((value, index) => {
      const part = typeof value === "object" && value !== null ? parts.get(value) : undefined;
      if (part) {
        const inner = flatten(part.strings, part.values);
        text += inner.text;
        flatValues.push(...inner.values);
        calls.splice(calls.indexOf(part.call), 1);
      } else {
        text += "?";
        flatValues.push(value);
      }
      text += strings[index + 1]!;
    });
    return { text, values: flatValues };
  };
  const sql = vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
    const flat = flatten(strings, values);
    const call = { text: flat.text.replace(/\s+/g, " ").trim(), values: flat.values };
    calls.push(call);
    const pending = Promise.resolve(resultFor(call.text, call.values));
    parts.set(pending, { strings, values, call });
    return pending;
  }) as unknown as SqlClient;
  return { sql, calls };
}
