import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  EventIngressProtocolConflict,
  EventIngressRepository,
  type EventIngressQuerySql,
  type EventIngressSql,
  LiveEventIngressSqlProvider,
} from "../src/node/event_ingress_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { resolverFor } from "./sql_test_helpers.js";
import { FileEventIngressDeadLetterStore } from "../src/node/event_ingress_dead_letter_store.js";
import type { EventAppendBatch } from "../src/node/event_ingress_types.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalogStore();

const STREAM_ID = "018f47b7-c6de-7d64-9c8d-0b62cbbb2e10";

/** 문지기가 읽는 잠근 세션 줄. 상태 사건 시험은 이 줄을 세운다. */
const GATE_ROW = {
  node_id: null,
  status: "running",
  termination_reason: null,
  termination_detail: null,
  review_state: "not_required",
  last_assistant_text: null,
  termination_event_id: null,
  last_event_id: null,
  updated_at: new Date("2026-08-06T00:00:00.000Z"),
  worktree_id: null,
  execution_registration_id: null,
  execution_command_id: null,
};

/** 등록 번호가 달라도 기록하는 사건 가운데 세션 행 효과를 가진 하나. */
const LAST_MESSAGE_EFFECT = {
  kind: "last_message" as const,
  last_message: {
    type: "assistant_message",
    preview: "done",
    timestamp: "2026-08-06T00:00:00.000Z",
  },
  updated_at: "2026-08-06T00:00:00.000Z",
};

/** 등록 번호가 다르면 지금처럼 거절하는 상태 사건. */
const TERMINAL_EFFECT = {
  kind: "terminal_transition" as const,
  status: "completed",
  termination_reason: "completed_ok",
  termination_detail: null,
  review_state: "not_required",
  updated_at: "2026-08-06T00:00:00.000Z",
};

const STALE_IDENTITIES = [
  {
    identityLabel: "differs from the session",
    envelopeRegistrationId: "registration-stale",
    currentRegistrationId: "registration-current",
  },
  {
    identityLabel: "is explicitly null",
    envelopeRegistrationId: null,
    currentRegistrationId: "registration-current",
  },
  {
    identityLabel: "has no sessions-row counterpart",
    envelopeRegistrationId: "registration-stale",
    currentRegistrationId: null,
  },
] as const;

describe("EventIngressRepository", () => {
  it("commits a full 64-event batch in one transaction with immediate constraints and a savepoint each", async () => {
    const log: string[] = [];
    let nextEventId = 0;
    const query = async (strings: TemplateStringsArray) => {
      const text = strings.join("?");
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null }];
      }
      if (text.includes("SELECT event_append")) return [{ event_id: ++nextEventId }];
      return [];
    };
    const transaction = Object.assign(query.bind(null), {
      json: (value: unknown) => value,
      unsafe: async (text: string) => {
        log.push(text);
        return [];
      },
      savepoint: async <T>(callback: (sql: unknown) => Promise<T>): Promise<T> => {
        log.push("savepoint");
        return await callback(transaction);
      },
    });
    const root = Object.assign(query.bind(null), {
      json: (value: unknown) => value,
      begin: async <T>(callback: (sql: unknown) => Promise<T>): Promise<T> => {
        log.push("begin");
        const result = await callback(transaction);
        log.push("commit");
        return result;
      },
    }) as unknown as LivePostgresSql;
    const repository = new EventIngressRepository(
      new LiveEventIngressSqlProvider(resolverFor(root)),
      undefined,
      undefined,
      { modelCatalog: catalog },
    );
    const events = Array.from({ length: 64 }, (_, index) => ({
      ...batch().events[0]!,
      source_seq: index + 1,
      session_id: `session-${index % 3}`,
      event_type: "assistant_message",
      session_effect: null,
    }));

    const results = await repository.commitBatch("node-a", { ...batch(), events });

    expect(results.map((result) => result.outcome)).toEqual(events.map(() => "committed"));
    expect(log).toEqual([
      "begin",
      "SET CONSTRAINTS ALL IMMEDIATE",
      ...events.map(() => "savepoint"),
      "commit",
    ]);
  });

  it("commits event append, typed effect, and receipt in one transaction", async () => {
    const order: string[] = [];
    const sql = fakeSql(async (text, values) => {
      if (text.includes("FROM event_ingress_receipts")) {
        order.push("receipt-read");
        expect(values).toEqual(["node-a", STREAM_ID, 2]);
        return [];
      }
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        order.push("session-lock");
        return [{ execution_registration_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) {
        order.push("semantic-lock");
        return [];
      }
      if (text.includes("FROM events") && text.includes("dedupe_key")) {
        order.push("semantic-read");
        return [];
      }
      if (text.includes("SELECT event_append")) {
        order.push("event-append");
        expect(values.slice(0, 3)).toEqual([
          "session-a",
          "assistant_message",
          JSON.stringify({ type: "assistant_message", content: "done" }),
        ]);
        expect(values[5]).toBe("semantic-1");
        return [{ event_id: 41 }];
      }
      if (text.includes("INSERT INTO event_ingress_receipts")) {
        order.push("receipt-insert");
        expect(values).toEqual([
          "node-a",
          STREAM_ID,
          2,
          "session-a",
          "a".repeat(64),
          41,
          null,
        ]);
        return [];
      }
      throw new Error(`unexpected SQL: ${text}`);
    });
    const effect = vi.fn(async () => {
      order.push("session-effect");
      return { applied: true, canonicalSession: null };
    });
    const feedProjection = vi.fn(async () => {
      order.push("feed-projection");
      return null;
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      effect,
      undefined,
      { modelCatalog: catalog },
      feedProjection,
    );

    const committed = await repository.commitBatch("node-a", batch({
      session_effect: {
        kind: "last_message",
        last_message: { type: "assistant_message", preview: "done", timestamp: "2026-08-06T00:00:00.000Z" },
        updated_at: "2026-08-06T00:00:00.000Z",
      },
    }, 2));

    expect(sql.begin).toHaveBeenCalledTimes(1);
    expect(order).toEqual([
      "session-lock",
      "receipt-read",
      "session-lock",
      "semantic-lock",
      "semantic-read",
      "event-append",
      "session-effect",
      "feed-projection",
      "receipt-insert",
    ]);
    expect(feedProjection).toHaveBeenCalledWith(sql, expect.objectContaining({
      nodeId: "node-a",
      eventId: 41,
      sessionEffectApplication: { applied: true, canonicalSession: null },
    }));
    expect(committed).toEqual([{ envelope: batch({
      session_effect: {
        kind: "last_message",
        last_message: { type: "assistant_message", preview: "done", timestamp: "2026-08-06T00:00:00.000Z" },
        updated_at: "2026-08-06T00:00:00.000Z",
      },
    }, 2).events[0], outcome: "committed", eventId: 41, duplicateReceipt: false,
    sessionEffectApplication: { applied: true, canonicalSession: null } }]);
  });

  it("projects a newly appended usage event before its ingress receipt", async () => {
    const order: string[] = [];
    const sql = fakeSql(async (text, values) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) return [];
      if (text.includes("SELECT event_append")) {
        order.push("event-append");
        return [{ event_id: 41 }];
      }
      if (text.includes("INSERT INTO session_statistics_facts")) {
        order.push("statistics-facts");
        expect(values).toMatchObject([{
          __jsonParameter: [expect.objectContaining({ session_id: "session-a", event_id: "41" })],
        }]);
        return [];
      }
      if (text.includes("INSERT INTO event_ingress_receipts")) {
        order.push("receipt-insert");
        return [];
      }
      throw new Error(`unexpected SQL: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      undefined,
      { modelCatalog: catalog },
    );

    await repository.commitBatch("node-a", batch({
      event_type: "complete",
      payload: {
        type: "complete",
        output_command_id: "command-statistics",
        usage_snapshot: {
          schema_version: 1,
          backend: "codex",
          provider: "codex",
          preset_id: null,
          requested_model: "gpt-model-o2",
          provider_attribution: "configured_alias",
        },
        usage: {
          input_tokens: 10,
          cached_input_tokens: 0,
          cache_write_input_tokens: 0,
          output_tokens: 2,
          reasoning_output_tokens: 0,
        },
      },
      semantic_dedupe_key: null,
    }));

    expect(order).toEqual(["event-append", "statistics-facts", "receipt-insert"]);
  });

  it("does not project facts for a semantic duplicate or a receipt replay", async () => {
    const receipts = new Set<number>();
    let semanticEventId: number | undefined;
    let factInsertCount = 0;
    const sql = fakeSql(async (text, values) => {
      if (text.includes("FROM event_ingress_receipts")) {
        const sourceSeq = Number(values[2]);
        return receipts.has(sourceSeq)
          ? [{ session_id: "session-a", payload_hash: "a".repeat(64), event_id: 41 }]
          : [];
      }
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) {
        return semanticEventId === undefined ? [] : [{ event_id: semanticEventId }];
      }
      if (text.includes("SELECT event_append")) {
        semanticEventId = 41;
        return [{ event_id: semanticEventId }];
      }
      if (text.includes("INSERT INTO session_statistics_facts")) {
        factInsertCount += 1;
        return [];
      }
      if (text.includes("INSERT INTO event_ingress_receipts")) {
        receipts.add(Number(values[2]));
        return [];
      }
      throw new Error("unexpected SQL in statistics duplicate test");
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      undefined,
      { modelCatalog: catalog },
    );
    const input = {
      event_type: "complete",
      semantic_dedupe_key: "same-statistics-command",
      payload: {
        type: "complete",
        output_command_id: "same-statistics-command",
        usage_snapshot: {
          schema_version: 1,
          backend: "codex",
          provider: "codex",
          preset_id: null,
          requested_model: "gpt-model-o2",
          provider_attribution: "configured_alias",
        },
        usage: { input_tokens: 10, output_tokens: 2 },
      },
    };

    const first = await repository.commitBatch("node-a", batch(input, 1));
    const semanticDuplicate = await repository.commitBatch("node-a", batch(input, 2));
    const receiptReplay = await repository.commitBatch("node-a", batch(input, 1));

    expect(first).toMatchObject([{ eventId: 41, duplicateReceipt: false }]);
    expect(semanticDuplicate).toMatchObject([{ eventId: 41, duplicateReceipt: true }]);
    expect(receiptReplay).toMatchObject([{ eventId: 41, duplicateReceipt: true }]);
    expect(factInsertCount).toBe(1);
  });

  it("returns a raw-coordinate watermark only after an actual feed semantic projection", async () => {
    const order: string[] = [];
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null, execution_command_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) return [];
      if (text.includes("SELECT event_append")) return [{ event_id: 41 }];
      if (text.includes("INSERT INTO session_feed_state")) {
        order.push("feed-watermark");
        return [{ feed_last_event_id: 41 }];
      }
      if (text.includes("INSERT INTO event_ingress_receipts")) {
        order.push("receipt");
        return [];
      }
      throw new Error(`unexpected SQL: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      async () => ({
        applied: true,
        canonicalSession: null,
        canonicalLastMessage: {
          type: "assistant_message",
          preview: "done",
          timestamp: "2026-08-06T00:00:00.000Z",
        },
      }),
      undefined,
      { modelCatalog: catalog },
      async () => null,
    );
    const input = batch({
      session_effect: {
        kind: "last_message",
        last_message: {
          type: "assistant_message",
          preview: "done",
          timestamp: "2026-08-06T00:00:00.000Z",
        },
        updated_at: "2026-08-06T00:00:00.000Z",
      },
    });

    await expect(repository.commitBatch("node-a", input)).resolves.toMatchObject([{
      eventId: 41,
      feedLastEventId: 41,
    }]);
    expect(order).toEqual(["feed-watermark", "receipt"]);
  });

  it("does not manufacture a feed watermark for a no-op cleanup", async () => {
    const statements: string[] = [];
    const sql = fakeSql(async (text) => {
      statements.push(text);
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null, execution_command_id: null }];
      }
      if (text.includes("SELECT event_append")) return [{ event_id: 42 }];
      if (text.includes("INSERT INTO session_statistics_facts")) return [];
      if (text.includes("INSERT INTO event_ingress_receipts")) return [];
      throw new Error(`unexpected SQL: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      undefined,
      { modelCatalog: catalog },
      async () => null,
    );

    await expect(repository.commitBatch("node-a", batch({
      event_type: "tool_result",
      semantic_dedupe_key: null,
      session_effect: null,
    }))).resolves.toMatchObject([{ eventId: 42 }]);
    expect(statements.some((statement) => statement.includes("session_feed_state"))).toBe(false);
  });

  it("atomically hands active generations from an ownerless terminal turn to the next command", async () => {
    const order: string[] = [];
    const sql = fakeSql(async (text, values) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM claude_background_task_generations")
        && text.includes("FOR UPDATE")) {
        order.push("generation-lock");
        expect(values).toEqual(["node-a", "session-a", "registration-R"]);
        return [{
          sdk_session_id: "sdk-a",
          task_id: "task-a",
          initiating_tool_use_id: "toolu-a",
          execution_command_id: "execution-E1",
        }];
      }
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        order.push("session-lock");
        return [GATE_ROW];
      }
      if (text.includes("SELECT event_append")) return [{ event_id: 41 }];
      if (text.includes("UPDATE claude_background_task_generations")) {
        order.push("generation-handoff");
        return [{ initiating_tool_use_id: "toolu-a" }];
      }
      if (text.includes("INSERT INTO event_ingress_receipts")) {
        order.push("receipt-insert");
        return [];
      }
      throw new Error(`unexpected SQL: ${text}`);
    });
    const effect = vi.fn(async () => ({
      applied: true,
      canonicalSession: null,
      canonicalExecutionRegistration: {
        registration_id: "registration-R",
        execution_command_id: "execution-E2",
      },
    }));
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      effect,
      undefined,
      { modelCatalog: catalog },
    );

    await repository.commitBatch("node-a", batch({
      semantic_dedupe_key: null,
      session_effect: {
        kind: "execution_registration",
        registration_id: "registration-R",
        execution_command_id: "execution-E2",
        review_state: "not_required",
        updated_at: "2026-09-05T00:00:00.000Z",
      },
    }));

    expect(order).toEqual([
      "session-lock", "generation-lock", "session-lock", "generation-handoff", "receipt-insert",
    ]);
  });

  it("returns an existing receipt without re-appending the semantic event", async () => {
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts")) {
        return [{ session_id: "session-a", payload_hash: "a".repeat(64), event_id: 17 }];
      }
      if (text.includes("ORDER BY session_id COLLATE")) return [];
      throw new Error("duplicate receipt must not execute another statement");
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      undefined,
      { modelCatalog: catalog },
    );

    await expect(repository.commitBatch("node-a", batch())).resolves.toMatchObject([
      { eventId: 17, duplicateReceipt: true },
    ]);
  });

  it.each([
    { label: "matches", envelopeRegistrationId: "registration-current", expected: "committed" },
    { label: "is absent for a pre-registration event", envelopeRegistrationId: undefined, expected: "committed" },
  ])("commits when the registration identity $label", async ({ envelopeRegistrationId, expected }) => {
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: "registration-current" }];
      }
      if (text.includes("SELECT event_append")) return [{ event_id: 41 }];
      if (text.includes("INSERT INTO event_ingress_receipts")) return [];
      throw new Error(`unexpected SQL: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      undefined,
      { modelCatalog: catalog },
    );
    const input = batch({
      semantic_dedupe_key: null,
      ...(envelopeRegistrationId === undefined
        ? {}
        : { registration_id: envelopeRegistrationId }),
    });

    await expect(repository.commitBatch("node-a", input)).resolves.toMatchObject([
      { outcome: expected, eventId: 41 },
    ]);
  });

  it.each(STALE_IDENTITIES)(
    "dead-letters a state event when the envelope registration identity $identityLabel",
    async ({ envelopeRegistrationId, currentRegistrationId }) => {
      const statements: string[] = [];
      const sql = fakeSql(async (text) => {
        statements.push(text);
        if (text.includes("FROM event_ingress_receipts")) return [];
        if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
          return [{ ...GATE_ROW, execution_registration_id: currentRegistrationId }];
        }
        throw new Error(`stale registration must not reach another statement: ${text}`);
      });
      const repository = new EventIngressRepository(
        { resolveSql: async () => sql },
        undefined,
        undefined,
        { modelCatalog: catalog },
      );

      await expect(repository.commitBatch("node-a", batch({
        registration_id: envelopeRegistrationId,
        semantic_dedupe_key: null,
        session_effect: TERMINAL_EFFECT,
      }))).resolves.toMatchObject([{
        outcome: "dead_lettered",
        deadLetter: {
          code: "STALE_REGISTRATION",
          path: "registration_id",
        },
        registrationMismatch: {
          eventRegistrationId: envelopeRegistrationId,
          sessionExecutionRegistrationId: currentRegistrationId,
        },
      }]);
      expect(statements.some((text) => text.includes("SELECT event_append"))).toBe(false);
    },
  );

  it("dead-letters a stale set_backend_session_id state event", async () => {
    const statements: string[] = [];
    const sql = fakeSql(async (text) => {
      statements.push(text);
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ ...GATE_ROW, execution_registration_id: "registration-current" }];
      }
      throw new Error(`stale state event must not reach another statement: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      undefined,
      { modelCatalog: catalog },
    );

    await expect(repository.commitBatch("node-a", batch({
      registration_id: "registration-stale",
      semantic_dedupe_key: null,
      session_effect: {
        kind: "set_backend_session_id",
        backend_session_id: "backend-1",
      },
    }))).resolves.toMatchObject([{
      outcome: "dead_lettered",
      deadLetter: { code: "STALE_REGISTRATION" },
    }]);
    expect(statements.some((text) => text.includes("SELECT event_append"))).toBe(false);
  });

  // 설계 R5는 낡은 등록이 새 실행의 중앙 상태를 덮지 않는다고 정한다. 세션 행을
  // 바꾸지 않는 기록 사건(효과 없음, last_message)은 그 위험이 없으므로 늦게 닿아도
  // 기록한다. session_apply_last_chat_message의 (created_at, event_id) 순서 보호가
  // last_message의 늦은 도착을 정리한다.
  it.each([
    { effectLabel: "an effect-less", sessionEffect: null },
    { effectLabel: "a last_message", sessionEffect: LAST_MESSAGE_EFFECT },
  ].flatMap((effectCase) => STALE_IDENTITIES.map((identity) => ({
    ...effectCase,
    ...identity,
  }))))(
    "records $effectLabel event whose registration identity $identityLabel",
    async ({ sessionEffect, envelopeRegistrationId, currentRegistrationId }) => {
      const statements: string[] = [];
      const sql = fakeSql(async (text) => {
        statements.push(text);
        if (text.includes("FROM event_ingress_receipts")) return [];
        if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
          return [{ ...GATE_ROW, execution_registration_id: currentRegistrationId }];
        }
        if (text.includes("SELECT event_append")) return [{ event_id: 41 }];
        if (text.includes("INSERT INTO event_ingress_receipts")) return [];
        throw new Error(`unexpected SQL: ${text}`);
      });
      const effect = vi.fn(async () => ({ applied: true, canonicalSession: null }));
      const repository = new EventIngressRepository(
        { resolveSql: async () => sql },
        sessionEffect === null ? undefined : effect,
        undefined,
        { modelCatalog: catalog },
      );

      await expect(repository.commitBatch("node-a", batch({
        registration_id: envelopeRegistrationId,
        semantic_dedupe_key: null,
        session_effect: sessionEffect,
      }))).resolves.toMatchObject([{
        outcome: "committed",
        eventId: 41,
        duplicateReceipt: false,
        registrationMismatch: {
          eventRegistrationId: envelopeRegistrationId,
          sessionExecutionRegistrationId: currentRegistrationId,
        },
      }]);
      expect(statements.some((text) => text.includes("INSERT INTO event_ingress_receipts")))
        .toBe(true);
      if (sessionEffect === null) {
        expect(effect).not.toHaveBeenCalled();
      } else {
        expect(effect).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ effect: LAST_MESSAGE_EFFECT }),
        );
      }
    },
  );

  it("replays the exact canonical effect application from a durable transport receipt", async () => {
    const canonicalSession = {
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      review_state: "needs_review",
      last_assistant_text: "done",
      termination_event_id: 41,
      updated_at: "2026-08-06T00:01:00.000Z",
      last_event_id: 42,
    };
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts")) {
        return [{
          session_id: "session-a",
          payload_hash: "a".repeat(64),
          event_id: 42,
          effect_application: {
            applied: false,
            canonical_session: canonicalSession,
          },
        }];
      }
      if (text.includes("ORDER BY session_id COLLATE")) return [];
      throw new Error("durable receipt replay must not execute another statement");
    });
    const effect = vi.fn();
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      effect,
      undefined,
      { modelCatalog: catalog },
    );

    await expect(repository.commitBatch("node-a", batch({
      event_type: "metadata",
      session_effect: {
        kind: "running_transition",
        review_state: "acknowledged",
        expected_terminal_event_id: 999,
        updated_at: "2026-08-06T00:00:00.000Z",
      },
    }))).resolves.toMatchObject([{
      eventId: 42,
      duplicateReceipt: true,
      sessionEffectApplication: {
        applied: false,
        canonicalSession,
      },
    }]);
    expect(effect).not.toHaveBeenCalled();
  });

  it("raises a 409 protocol conflict for the same ingress key with another hash", async () => {
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts")) {
        return [{ session_id: "session-a", payload_hash: "b".repeat(64), event_id: 17 }];
      }
      return [];
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      undefined,
      { modelCatalog: catalog },
    );

    await expect(repository.commitBatch("node-a", batch())).rejects.toMatchObject({
      constructor: EventIngressProtocolConflict,
      statusCode: 409,
    });
  });

  it("applies a semantic event effect once across distinct transport receipts", async () => {
    let semanticEventId: number | undefined;
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) {
        return semanticEventId ? [{ event_id: semanticEventId }] : [];
      }
      if (text.includes("SELECT event_append")) {
        semanticEventId = 41;
        return [{ event_id: semanticEventId }];
      }
      if (text.includes("INSERT INTO event_ingress_receipts")) return [];
      throw new Error(`unexpected SQL: ${text}`);
    });
    const effect = vi.fn(async () => ({ applied: true, canonicalSession: null }));
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      effect,
      undefined,
      { modelCatalog: catalog },
    );
    const sessionEffect = {
      kind: "append_metadata" as const,
      entry: { type: "runner_snapshot", value: { state: "ready" } },
      updated_at: "2026-08-06T00:00:00.000Z",
    };

    const first = await repository.commitBatch(
      "node-a",
      batch({ session_effect: sessionEffect }, 2),
    );
    const replay = await repository.commitBatch("node-a", batch({
      session_effect: sessionEffect,
      payload_hash: "b".repeat(64),
    }, 3));

    expect(first[0]).toMatchObject({ outcome: "committed", duplicateReceipt: false });
    expect(replay[0]).toMatchObject({ outcome: "committed", duplicateReceipt: true });
    expect(effect).toHaveBeenCalledOnce();
  });

  it("writes effect_application as a JSONB parameter instead of a pre-serialised string", async () => {
    const canonicalSession = {
      status: "completed",
      termination_reason: "completed_ok",
      termination_detail: null,
      review_state: "needs_review",
      last_assistant_text: "done",
      termination_event_id: 41,
      updated_at: "2026-08-06T00:00:00.000Z",
      last_event_id: 41,
    };
    let receiptStatement = "";
    let receiptValues: unknown[] = [];
    const sql = fakeSql(async (text, values) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [GATE_ROW];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) return [];
      if (text.includes("SELECT event_append")) return [{ event_id: 41 }];
      if (text.includes("INSERT INTO session_feed_state")) {
        return [{ feed_last_event_id: 41 }];
      }
      if (text.includes("INSERT INTO event_ingress_receipts")) {
        receiptStatement = text;
        receiptValues = values;
        return [];
      }
      throw new Error(`unexpected SQL: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      async () => ({ applied: true, canonicalSession }),
      undefined,
      { modelCatalog: catalog },
    );

    await repository.commitBatch("node-a", batch({
      session_effect: {
        kind: "terminal_transition",
        status: "completed",
        termination_reason: "completed_ok",
        termination_detail: null,
        review_state: "needs_review",
        updated_at: "2026-08-06T00:00:00.000Z",
      },
    }, 2));

    // A JS string bound to a JSONB parameter is stored as a JSON *string*, so the
    // value must reach the driver as an object routed through json().
    expect(sql.json).toHaveBeenCalledWith({
      applied: true,
      canonical_session: canonicalSession,
    });
    expect(receiptValues.at(-1)).toEqual({
      __jsonParameter: { applied: true, canonical_session: canonicalSession },
    });
    expect(typeof receiptValues.at(-1)).not.toBe("string");
    expect(receiptStatement).toContain("::jsonb");
  });

  it("keeps a null effect_application a SQL NULL so canonical lookups skip the row", async () => {
    let receiptValues: unknown[] = [];
    const sql = fakeSql(async (text, values) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) return [];
      if (text.includes("SELECT event_append")) return [{ event_id: 41 }];
      if (text.includes("INSERT INTO event_ingress_receipts")) {
        receiptValues = values;
        return [];
      }
      throw new Error(`unexpected SQL: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      async () => ({ applied: true, canonicalSession: null }),
      undefined,
      { modelCatalog: catalog },
    );

    await repository.commitBatch("node-a", batch({
      session_effect: {
        kind: "last_message",
        last_message: {
          type: "assistant_message",
          preview: "done",
          timestamp: "2026-08-06T00:00:00.000Z",
        },
        updated_at: "2026-08-06T00:00:00.000Z",
      },
    }, 2));

    // json(null) would emit a JSON null, which passes `IS NOT NULL` and then fails
    // to parse as a record -- exactly the shape that poisons the stream.
    expect(sql.json).not.toHaveBeenCalled();
    expect(receiptValues.at(-1)).toBeNull();
  });

  it("raises a protocol conflict when a replayed transition has no canonical effect", async () => {
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts") && text.includes("FOR UPDATE")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) {
        return [{ event_id: 41 }];
      }
      // The canonical lookup finds nothing readable.
      if (text.includes("FROM event_ingress_receipts")) return [];
      throw new Error(`unexpected SQL: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      undefined,
      { modelCatalog: catalog },
    );

    // Without a dead-letter store, the repository still exposes the invariant
    // violation to its caller instead of hiding a malformed durable row.
    await expect(repository.commitBatch("node-a", batch({
      session_effect: {
        kind: "terminal_transition",
        status: "completed",
        termination_reason: "completed_ok",
        termination_detail: null,
        review_state: "needs_review",
        updated_at: "2026-08-06T00:00:00.000Z",
      },
    }, 2))).rejects.toBeInstanceOf(EventIngressProtocolConflict);
  });

  it("raises a protocol conflict when the canonical row is double-encoded", async () => {
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts") && text.includes("FOR UPDATE")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) {
        return [{ event_id: 41 }];
      }
      if (text.includes("FROM event_ingress_receipts")) {
        // What the pre-fix writer actually stored: JSONB holding a JSON string.
        // It satisfies `IS NOT NULL` yet never parses back into a record.
        return [{
          effect_application: JSON.stringify({
            applied: true,
            canonical_session: { status: "completed" },
          }),
        }];
      }
      throw new Error(`unexpected SQL: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      undefined,
      { modelCatalog: catalog },
    );

    await expect(repository.commitBatch("node-a", batch({
      session_effect: {
        kind: "running_transition",
        review_state: "needs_review",
        updated_at: "2026-08-06T00:00:00.000Z",
      },
    }, 2))).rejects.toBeInstanceOf(EventIngressProtocolConflict);
  });

  it("dead-letters deleted-session events through the generic repeated-failure policy", async () => {
    const directory = await mkdtemp(join(tmpdir(), "event-ingress-dead-letter-"));
    try {
      const statements: string[] = [];
      const sql = fakeSql(async (text) => {
        statements.push(text);
        if (text.includes("FROM event_ingress_receipts")) return [];
        if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) return [];
        if (text.includes("SELECT 1 AS event_ingress_health")) return [{ event_ingress_health: 1 }];
        throw new Error(`deleted-session event must not reach another statement: ${text}`);
      });
      const store = new FileEventIngressDeadLetterStore(directory, () =>
        new Date("2026-08-13T00:00:00.000Z"));
      const repository = new EventIngressRepository(
        { resolveSql: async () => sql },
        undefined,
        store,
        {
          modelCatalog: catalog,
          failureThreshold: 3,
          retryDelaysMs: [0, 0],
          sleep: async () => undefined,
        },
      );
      const input = batch({}, 1);
      input.events.push({
        ...input.events[0]!,
        source_seq: 2,
        payload: { type: "assistant_message", content: "second" },
        payload_hash: "b".repeat(64),
      });

      const results = await repository.commitBatch("node-a", input);

      expect(results).toEqual([
        expect.objectContaining({
          outcome: "dead_lettered",
          envelope: expect.objectContaining({ source_seq: 1 }),
          deadLetter: expect.objectContaining({ code: "REPEATED_FAILURE" }),
        }),
        expect.objectContaining({
          outcome: "dead_lettered",
          envelope: expect.objectContaining({ source_seq: 2 }),
          deadLetter: expect.objectContaining({ code: "REPEATED_FAILURE" }),
        }),
      ]);
      expect(statements.some((text) => text.includes("SELECT event_append"))).toBe(false);
      const firstPath = results[0]!.outcome === "dead_lettered"
        ? results[0]!.deadLetter.path
        : "";
      const stored = JSON.parse(await readFile(firstPath, "utf8")) as Record<string, unknown>;
      expect(stored).toMatchObject({
        code: "REPEATED_FAILURE",
        state: "dead_lettered",
        failure_count: 3,
        node_id: "node-a",
        rejected_at: "2026-08-13T00:00:00.000Z",
        envelope: expect.objectContaining({
          source_seq: 1,
          session_id: "session-a",
          payload: { type: "assistant_message", content: "done" },
        }),
      });
      const statementCount = statements.length;
      const replay = await repository.commitBatch("node-a", input);
      expect(replay).toEqual(results);
      expect(statements).toHaveLength(statementCount);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("uses the same retry threshold for a previously unclassified database error", async () => {
    let failureCount = 0;
    const recordFailure = vi.fn(async (input: {
      failure: { errorCode?: string; reason: string };
      threshold: number;
    }) => {
      failureCount += 1;
      expect(input.failure).toMatchObject({
        errorCode: "23503",
        reason: "another foreign key failed",
      });
      return {
        failureCount,
        deadLetter: failureCount < input.threshold
          ? null
          : {
              code: "REPEATED_FAILURE" as const,
              reason: input.failure.reason,
              rejectedAt: "2026-08-13T00:00:00.000Z",
              path: "/dead-letter/generic.json",
            },
      };
    });
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) return [];
      if (text.includes("SELECT event_append")) {
        throw Object.assign(new Error("another foreign key failed"), { code: "23503" });
      }
      if (text.includes("SELECT 1 AS event_ingress_health")) return [{ event_ingress_health: 1 }];
      throw new Error(`unexpected SQL: ${text}`);
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      { find: vi.fn(async () => null), recordFailure },
      {
        modelCatalog: catalog,
        failureThreshold: 3,
        retryDelaysMs: [0, 0],
        sleep: async () => undefined,
      },
    );

    await expect(repository.commitBatch("node-a", batch())).resolves.toMatchObject([{
      outcome: "dead_lettered",
      deadLetter: { code: "REPEATED_FAILURE" },
    }]);
    expect(recordFailure).toHaveBeenCalledTimes(3);
  });

  it("routes a retrying-record cleanup failure to the injected warn sink", async () => {
    const warn = vi.fn();
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        return [{ execution_registration_id: null }];
      }
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) return [];
      if (text.includes("SELECT event_append")) return [{ event_id: 41 }];
      if (text.includes("INSERT INTO event_ingress_receipts")) return [];
      throw new Error(`unexpected SQL: ${text}`);
    });
    const removeRetrying = vi.fn(async () => {
      throw new Error("dead-letter file is locked");
    });
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      undefined,
      {
        find: vi.fn(async () => ({ state: "retrying" as const, path: "/dead-letter/a.json" })),
        recordFailure: vi.fn(),
        removeRetrying,
      },
      { modelCatalog: catalog, warn },
    );

    await expect(repository.commitBatch("node-a", batch())).resolves.toMatchObject([{
      outcome: "committed",
      eventId: 41,
    }]);
    expect(removeRetrying).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({
      cause_code: "EVENT_INGRESS_RETRYING_RECORD_REMOVE_FAILED",
      session_id: "session-a",
      source_seq: 1,
      error: "dead-letter file is locked",
    }, "event ingress retrying record remove failed");
  });

  it("routes a session machine ingress mismatch to the same injected warn sink", async () => {
    const warn = vi.fn();
    const sql = fakeSql(async (text) => {
      if (text.includes("FROM event_ingress_receipts")) return [];
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) return [GATE_ROW];
      if (text.includes("pg_advisory_xact_lock")) return [];
      if (text.includes("FROM events") && text.includes("dedupe_key")) return [];
      if (text.includes("SELECT event_append")) return [{ event_id: 41 }];
      if (text.includes("INSERT INTO event_ingress_receipts")) return [];
      throw new Error(`unexpected SQL: ${text}`);
    });
    const effect = vi.fn(async () => ({ applied: false, canonicalSession: null }));
    const repository = new EventIngressRepository(
      { resolveSql: async () => sql },
      effect,
      undefined,
      { modelCatalog: catalog, warn },
    );

    await expect(repository.commitBatch("node-a", batch({
      session_effect: TERMINAL_EFFECT,
    }, 2))).resolves.toMatchObject([{ outcome: "committed", eventId: 41 }]);

    expect(effect).toHaveBeenCalledWith(sql, expect.objectContaining({ warn }));
    expect(warn).toHaveBeenCalledWith({
      cause_code: "SESSION_MACHINE_INGRESS_MISMATCH",
      session_id: "session-a",
      command: "terminal_transition",
    }, "session machine ingress mismatch");
  });
});

function batch(
  overrides: Partial<EventAppendBatch["events"][number]> = {},
  sourceSeq = 1,
): EventAppendBatch {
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
      semantic_dedupe_key: "semantic-1",
      session_effect: null,
      payload_hash: "a".repeat(64),
      ...overrides,
    }],
  };
}

function fakeSql(
  execute: (text: string, values: unknown[]) => Promise<readonly Record<string, unknown>[]>,
): EventIngressSql & {
  begin: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
} {
  // Stands in for postgres.js sql.json(): the driver wraps the value in a
  // JSONB-typed parameter rather than pre-serialising it. Returning a distinct
  // wrapper lets a test prove the receipt travelled this path and was not
  // JSON.stringify()'d into a plain string first.
  const json = vi.fn((value: unknown) => ({ __jsonParameter: value }));
  const query = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.join("?").includes("SELECT s.pas_kind='team' AS team") ? [] :
    await execute(strings.join("?"), values)) as EventIngressQuerySql;
  const begin = vi.fn(async <T>(callback: (sql: EventIngressQuerySql) => Promise<T>) =>
    await callback(Object.assign(query, { json, fragment: (strings: TemplateStringsArray) => strings.join("?") }) as EventIngressQuerySql));
  return Object.assign(query, { begin, json }) as EventIngressSql & {
    begin: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  };
}
