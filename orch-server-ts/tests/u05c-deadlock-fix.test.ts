import { describe, expect, it, vi } from "vitest";

import { CardMutationCore } from "../src/cards/control_plane/card_mutation_core.js";
import type { CardRepository } from "../src/cards/control_plane/card_repository.js";
import { CardRepositoryRead } from "../src/cards/control_plane/card_repository_read.js";
import type { SqlClient } from "../src/cards/control_plane/card_types.js";
import { CardVersionConflict } from "../src/cards/control_plane/card_models.js";
import {
  EventIngressRepository,
  LiveEventIngressSqlProvider,
} from "../src/node/event_ingress_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";
import { resolverFor } from "./sql_test_helpers.js";

const STREAM_ID = "018f47b7-c6de-7d64-9c8d-0b62cbbb2e10";

describe("event ingress batch lock order", () => {
  it("locks every distinct session in byte order before the first envelope", async () => {
    const log: unknown[] = [];
    let nextEventId = 0;
    const query = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("?").replace(/\s+/g, " ").trim();
      if (text.includes("FROM sessions") && text.includes("FOR NO KEY UPDATE")) {
        if (text.includes("ANY(")) log.push({ lock: text, ids: values[0] });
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
      begin: async <T>(callback: (sql: unknown) => Promise<T>): Promise<T> =>
        await callback(transaction),
    }) as unknown as LivePostgresSql;
    const repository = new EventIngressRepository(
      new LiveEventIngressSqlProvider(resolverFor(root)),
      undefined,
      undefined,
      { modelCatalog: sampleModelCatalogStore() },
    );
    const events = ["sess-c", "sess-a", "sess-b", "sess-a"].map((sessionId, index) => ({
      stream_id: STREAM_ID,
      source_seq: index + 1,
      session_id: sessionId,
      event_type: "assistant_message",
      payload: { type: "assistant_message", content: "done" },
      searchable_text: "done",
      created_at: "2026-08-06T00:00:00.000Z",
      semantic_dedupe_key: null,
      session_effect: null,
      payload_hash: "a".repeat(64),
    }));

    await repository.commitBatch("node-a", {
      type: "event_append_batch",
      protocol_version: 1,
      stream_id: STREAM_ID,
      first_seq: 1,
      events,
    });

    expect(log).toEqual([
      "SET CONSTRAINTS ALL IMMEDIATE",
      {
        lock: "SELECT session_id FROM sessions WHERE session_id = ANY(?::text[]) "
          + "ORDER BY session_id COLLATE \"C\" FOR NO KEY UPDATE",
        ids: ["sess-a", "sess-b", "sess-c"],
      },
      "savepoint",
      "savepoint",
      "savepoint",
      "savepoint",
    ]);
  });
});

describe("card transaction lock order", () => {
  const actor = { actorKind: "agent" as const, actorSessionId: "sess-actor" };

  function harness() {
    const order: string[] = [];
    const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("?").replace(/\s+/g, " ").trim();
      if (text === "SELECT session_id FROM sessions WHERE session_id = ? FOR NO KEY UPDATE") {
        order.push(`session-lock:${String(values[0])}`);
      }
      return [];
    }) as unknown as SqlClient;
    const repo = {
      transaction: async <T>(callback: (tx: SqlClient) => Promise<T>) => await callback(sql),
      getFolderForUpdateTx: async () => {
        order.push("folder-lock");
        return { id: "folder-a", version: 1 };
      },
      setFolderStatusTx: async () => undefined,
      appendOperationTx: async () => ({ target_kind: "folder", target_id: "folder-a" }),
      getMutationSnapshot: async () => ({ folder: { id: "folder-a" }, card: null }),
    } as unknown as CardRepository;
    const core = new CardMutationCore({
      appendEventTx: async () => {
        order.push("event-append");
        return 1;
      },
    }, repo);
    return { order, sql, core };
  }

  it("locks the actor session before the card preflight", async () => {
    const { order, sql, core } = harness();

    await core.mutateTx(sql, {
      folderId: "folder-a",
      targetKind: "card",
      targetId: "card-a",
      operationType: "update_card_now",
      actor,
      payload: {},
      preflight: async () => {
        order.push("card-lock");
      },
      apply: async () => undefined,
    });

    expect(order).toEqual(["session-lock:sess-actor", "card-lock", "event-append"]);
  });

  it("locks the actor session before the folder row", async () => {
    const { order, core } = harness();

    await core.setFolderStatus({
      ...actor,
      folderId: "folder-a",
      expectedVersion: 1,
      status: "open",
    });

    expect(order).toEqual(["session-lock:sess-actor", "folder-lock", "event-append"]);
  });
});

describe("card transaction retry", () => {
  function repositoryFailing(...errors: unknown[]) {
    const begin = vi.fn(async (callback: (sql: unknown) => Promise<unknown>) => {
      const error = errors.shift();
      if (error) throw error;
      return await callback({});
    });
    const repository = new CardRepositoryRead({ begin } as unknown as SqlClient);
    return { begin, run: () => repository.transaction(async () => "saved") };
  }
  const sqlError = (code: string) => Object.assign(new Error(`sqlstate ${code}`), { code });

  it("returns the result after two deadlocks", async () => {
    const { begin, run } = repositoryFailing(sqlError("40P01"), sqlError("40P01"));
    await expect(run()).resolves.toBe("saved");
    expect(begin).toHaveBeenCalledTimes(3);
  });

  it("returns the result after one serialization failure", async () => {
    const { begin, run } = repositoryFailing(sqlError("40001"));
    await expect(run()).resolves.toBe("saved");
    expect(begin).toHaveBeenCalledTimes(2);
  });

  it("throws the original error after the fourth deadlock", async () => {
    const last = sqlError("40P01");
    const { begin, run } = repositoryFailing(
      sqlError("40P01"), sqlError("40P01"), sqlError("40P01"), last,
    );
    await expect(run()).rejects.toBe(last);
    expect(begin).toHaveBeenCalledTimes(4);
  });

  it.each([
    sqlError("23505"),
    new CardVersionConflict("card", "card-a", 1, 2),
  ])("throws a non-retryable error at once: %s", async (error) => {
    const { begin, run } = repositoryFailing(error);
    await expect(run()).rejects.toBe(error);
    expect(begin).toHaveBeenCalledTimes(1);
  });
});
