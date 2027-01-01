import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  LiveDbSqlResolver,
  LivePostgresSql,
} from "../src/runtime/live_db_sql.js";
import { TurnSummaryRepository } from
  "../src/turn-summary/turn_summary_repository.js";
import {
  createPagePostgresHarness,
  type PagePostgresHarness,
} from "./page/page_postgres_harness.js";

type EventSeed = readonly [
  id: number,
  eventType: string,
  payload: Record<string, unknown>,
];

describe("TurnSummaryRepository loadTurn (PostgreSQL)", () => {
  let harness: PagePostgresHarness;

  const insertSession = async (sessionId: string) => {
    await harness.sql`
      INSERT INTO sessions (session_id) VALUES (${sessionId})
    `;
  };
  const insertEvents = async (
    sessionId: string,
    events: readonly EventSeed[],
  ) => {
    for (const [id, eventType, payload] of events) {
      await harness.sql`
        INSERT INTO events (session_id, id, event_type, payload)
        VALUES (
          ${sessionId}, ${id}, ${eventType},
          ${harness.sql.json(payload as never)}
        )
      `;
    }
  };
  const seedTurns = async (sessionId: string, turnCount: number) => {
    await insertSession(sessionId);
    const events: EventSeed[] = [];
    for (let turn = 1; turn <= turnCount; turn += 1) {
      const base = (turn - 1) * 3;
      events.push(
        [base + 1, "user_message", { text: `질문 ${turn}` }],
        [base + 2, "assistant_message", { content: `응답 ${turn}` }],
        [base + 3, "complete", {}],
      );
    }
    await insertEvents(sessionId, events);
  };

  const repository = (sql: LivePostgresSql) => {
    const resolver: LiveDbSqlResolver = {
      resolveSql: async () => sql,
      close: async () => undefined,
    };
    return new TurnSummaryRepository(resolver);
  };

  beforeAll(async () => {
    harness = await createPagePostgresHarness({ currentSchema: true });
    await seedTurns("turn-load-small", 3);
    await seedTurns("turn-load-large", 40);
    await insertSession("queued-turn");
    await insertEvents("queued-turn", [
      [1, "user_message", { text: "첫 요청" }],
      [2, "assistant_message", { content: "첫 응답" }],
      [3, "complete", {}],
      [4, "user_message", { text: "둘째 요청" }],
      [5, "user_message", { text: "대기 입력", input_id: "input-queued" }],
      [6, "assistant_message", { content: "둘째 응답" }],
      [7, "complete", {}],
      [8, "assistant_message", { content: "대기 응답" }],
      [9, "complete", { input_id: "input-queued" }],
    ]);
    await insertSession("queued-turn-repeat");
    await insertEvents("queued-turn-repeat", [
      [10, "user_message", { text: "대기 입력", input_id: "input-repeat" }],
      [11, "assistant_message", { content: "앞 응답" }],
      [12, "complete", { input_id: "input-repeat" }],
      [13, "assistant_message", { content: "뒤 응답" }],
      [14, "complete", { input_id: "input-repeat" }],
    ]);
    await insertSession("parent-completion");
    await insertEvents("parent-completion", [
      [1, "user_message", { text: "일반 요청" }],
      [2, "assistant_message", { content: "일반 응답" }],
      [3, "complete", {}],
      [4, "session_notification", {
        text: "첫 완료 통지",
        delivery_intent: "completion_notification",
        relation_key: "child_session:child-fixture:100",
      }],
      [5, "assistant_message", { content: "첫 완료 처리" }],
      [6, "complete", {}],
      [7, "user_message", { text: "중간 요청 1" }],
      [8, "assistant_message", { content: "중간 응답 1" }],
      [9, "complete", {}],
      [10, "user_message", { text: "중간 요청 2" }],
      [11, "assistant_message", { content: "중간 응답 2" }],
      [12, "complete", {}],
      [13, "user_message", { text: "중간 요청 3" }],
      [14, "assistant_message", { content: "중간 응답 3" }],
      [15, "complete", {}],
      [16, "session_notification", {
        text: "두 번째 완료 통지",
        delivery_intent: "completion_notification",
        relation_key: "child_session:child-fixture:200",
      }],
      [17, "assistant_message", { content: "두 번째 완료 처리" }],
      [18, "complete", {}],
    ]);
    await insertSession("child-fixture");
    await insertEvents("child-fixture", [
      [100, "session_ended", { status: "completed" }],
      [150, "user_message", { text: "추가 지시" }],
      [200, "session_ended", { status: "completed" }],
    ]);
  }, 120_000);

  afterAll(async () => {
    await harness?.cleanup();
  });

  it("마지막 턴을 앞선 턴 수와 무관한 이벤트 행 수로 읽는다", async () => {
    const small = countEventRows(harness.liveSql);
    const large = countEventRows(harness.liveSql);

    const smallTurn = await repository(small.sql).loadTurn(
      "turn-load-small",
      9,
    );
    const largeTurn = await repository(large.sql).loadTurn(
      "turn-load-large",
      120,
    );

    expect(smallTurn).toMatchObject({
      turnStartEventId: 7,
      finalResponseEventId: 8,
      userText: "질문 3",
      assistantText: "응답 3",
    });
    expect(largeTurn).toMatchObject({
      turnStartEventId: 118,
      finalResponseEventId: 119,
      userText: "질문 40",
      assistantText: "응답 40",
    });
    expect(large.eventRows()).toBe(small.eventRows());
  });

  it("직전 complete보다 앞에서 대기하던 입력의 턴을 input_id로 찾는다", async () => {
    await expect(
      repository(harness.liveSql).loadTurn("queued-turn", 9),
    ).resolves.toMatchObject({
      turnStartEventId: 5,
      inputId: "input-queued",
      finalResponseEventId: 8,
      userText: "대기 입력",
      assistantText: "대기 응답",
      startEvidence: { kind: "user_message", evidenceState: "complete" },
    });
  });

  it("같은 input_id로 이미 끝난 complete가 사이에 있으면 null이다", async () => {
    await expect(
      repository(harness.liveSql).loadTurn("queued-turn-repeat", 14),
    ).resolves.toBeNull();
  });

  it("멀리 떨어진 앞 완료 통지에서도 이전 완료 리비전과 외부 입력 여부를 계산한다", async () => {
    await expect(
      repository(harness.liveSql).loadTurn("parent-completion", 18),
    ).resolves.toMatchObject({
      turnStartEventId: 16,
      userText: "두 번째 완료 통지",
      assistantText: "두 번째 완료 처리",
      startEvidence: {
        kind: "completion_notification",
        evidenceState: "complete",
        childSessionId: "child-fixture",
        currentRevision: 200,
        previousCompletedRevision: 100,
        currentTerminalStatus: "completed",
        hasNewExternalInput: true,
      },
    });
  });
});

function countEventRows(base: LivePostgresSql): {
  sql: LivePostgresSql;
  eventRows: () => number;
} {
  let eventRows = 0;
  const execute = async (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => {
    const rows = await base(strings, ...values);
    if (strings.join("").includes("FROM events")) {
      eventRows += rows.length;
    }
    return rows;
  };
  const sql = Object.assign(execute, {
    json: base.json,
  }) as unknown as LivePostgresSql;
  return { sql, eventRows: () => eventRows };
}
