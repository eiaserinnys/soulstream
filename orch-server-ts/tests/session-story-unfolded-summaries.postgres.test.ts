import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { LiveDbSqlResolver } from "../src/runtime/live_db_sql.js";
import { SessionStoryRepository } from
  "../src/turn-summary/session_story_repository.js";
import {
  createPagePostgresHarness,
  type PagePostgresHarness,
} from "./page/page_postgres_harness.js";

describe("SessionStoryRepository loadUnfoldedSummaries (PostgreSQL)", () => {
  let harness: PagePostgresHarness;
  let repository: SessionStoryRepository;

  beforeAll(async () => {
    harness = await createPagePostgresHarness({ currentSchema: true });
    await harness.sql`
      INSERT INTO sessions (session_id) VALUES ('story-fixture')
    `;
    const summaries = [
      [10, "요약 1", "2026-01-01T00:01:00Z", 1, 2],
      [20, "요약 2", "2026-01-01T00:02:00Z", 3, 4],
      [30, "요약 3", "2026-01-01T00:03:00Z", 5, 6],
      [40, "요약 4", "2026-01-01T00:04:00Z", 7, 8],
      [50, "요약 5", "2026-01-01T00:05:00Z", 9, 10],
    ] as const;
    for (const [id, content, createdAt, startId, responseId] of summaries) {
      await harness.sql`
        INSERT INTO events (session_id, id, event_type, payload, created_at)
        VALUES (
          'story-fixture', ${id}, 'turn_summary',
          ${harness.sql.json({
            content,
            turn_start_event_id: startId,
            final_response_event_id: responseId,
          })},
          ${createdAt}::timestamptz
        )
      `;
    }
    await harness.sql`
      INSERT INTO events (session_id, id, event_type, payload, created_at)
      VALUES (
        'story-fixture', 25, 'user_message',
        ${harness.sql.json({ text: "중간 요청" })},
        '2026-01-01T00:02:30Z'::timestamptz
      )
    `;
    const resolver: LiveDbSqlResolver = {
      resolveSql: async () => harness.liveSql,
      close: async () => undefined,
    };
    repository = new SessionStoryRepository(resolver);
  }, 120_000);

  afterAll(async () => {
    await harness?.cleanup();
  });

  it("경계 뒤의 요약만 원래 턴 번호로 limit개까지 돌려준다", async () => {
    await expect(
      repository.loadUnfoldedSummaries("story-fixture", 20, 2),
    ).resolves.toEqual([
      {
        eventId: 30,
        turnNumber: 3,
        content: "요약 3",
        turnStartEventId: 5,
        finalResponseEventId: 6,
        createdAt: new Date("2026-01-01T00:03:00.000Z"),
      },
      {
        eventId: 40,
        turnNumber: 4,
        content: "요약 4",
        turnStartEventId: 7,
        finalResponseEventId: 8,
        createdAt: new Date("2026-01-01T00:04:00.000Z"),
      },
    ]);
  });

  it("경계가 null이면 1번 턴부터 돌려준다", async () => {
    await expect(
      repository.loadUnfoldedSummaries("story-fixture", null, 2),
    ).resolves.toEqual([
      {
        eventId: 10,
        turnNumber: 1,
        content: "요약 1",
        turnStartEventId: 1,
        finalResponseEventId: 2,
        createdAt: new Date("2026-01-01T00:01:00.000Z"),
      },
      {
        eventId: 20,
        turnNumber: 2,
        content: "요약 2",
        turnStartEventId: 3,
        finalResponseEventId: 4,
        createdAt: new Date("2026-01-01T00:02:00.000Z"),
      },
    ]);
  });
});
