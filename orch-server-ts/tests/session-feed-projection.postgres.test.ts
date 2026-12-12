import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";

import { decidePostgresTests } from "../../packages/db-schema/scripts/postgres-test-policy.mjs";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { advanceSessionFeedLastEventId } from
  "../src/node/event_feed_semantic_watermark.js";
import type { EventIngressQuerySql } from
  "../src/node/event_ingress_repository.js";
import { createLiveDbCatalogRepository } from "../src/runtime/live_db_catalog_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { loadSessionFeedStates } from
  "../src/session/session_feed_state_repository.js";

const describePostgres = decidePostgresTests().backendAvailable ? describe : describe.skip;

describePostgres("session feed PostgreSQL projection", () => {
  let sql: ReturnType<typeof postgres>;
  let cleanup: () => Promise<void>;
  let openFreshClient: () => ReturnType<typeof postgres>;

  beforeAll(async () => {
    ({ sql, cleanup, openFreshClient } = await createHarness());
  }, 60_000);

  afterAll(async () => {
    await cleanup?.();
  });

  it("uses timestamp/event-id CAS and orders the feed before pagination", async () => {
    await sql`
      INSERT INTO sessions (session_id, status, session_type, created_at, updated_at)
      VALUES
        ('feed-a', 'idle', 'claude', '2026-09-06T12:01:00Z', '2026-09-06T12:09:00Z'),
        ('feed-b', 'idle', 'claude', '2026-09-06T12:06:00Z', '2026-09-06T12:07:00Z'),
        ('feed-c', 'idle', 'claude', NULL, '2026-09-06T12:04:00Z')
    `;
    await sql`
      UPDATE sessions
      SET last_message = '{"type":"turn_summary","preview":"not chat","timestamp":"2026-09-06T13:00:00Z"}'::jsonb
      WHERE session_id = 'feed-c'
    `;
    const first = await sql`
      SELECT * FROM session_apply_last_chat_message(
        'feed-a', 10,
        ${sql.json({ type: "assistant_message", preview: " first " })}::jsonb,
        '2026-09-06T12:05:00Z'
      )
    `;
    const winner = await sql`
      SELECT * FROM session_apply_last_chat_message(
        'feed-a', 11,
        ${sql.json({ type: "user_message", preview: "second" })}::jsonb,
        '2026-09-06T12:05:00Z'
      )
    `;
    const loser = await sql`
      SELECT * FROM session_apply_last_chat_message(
        'feed-a', 12,
        ${sql.json({ type: "assistant_message", preview: "older" })}::jsonb,
        '2026-09-06T12:04:59Z'
      )
    `;
    const page = await sql`
      SELECT session_id FROM session_get_all(${sql.json({ feed_only: true })}::jsonb, 2, 0)
    `;

    expect(first[0]).toMatchObject({
      applied: true,
      last_message: { eventId: 10, preview: "first" },
    });
    expect(winner[0]).toMatchObject({ applied: true, last_message: { eventId: 11 } });
    expect(loser[0]).toMatchObject({ applied: false, last_message: { eventId: 11 } });
    expect(page.map((row) => row.session_id)).toEqual(["feed-b", "feed-a"]);
  });

  it("filters, orders, counts, and pages 411 feed display rows in PostgreSQL", async () => {
    await sql`
      INSERT INTO folders (id, name, parent_folder_id, settings)
      VALUES
        ('feed-display-root', 'Feed display root', NULL, '{}'),
        ('feed-display-visible', 'Feed display visible', 'feed-display-root', '{}'),
        ('feed-display-excluded', 'Feed display excluded', NULL, ${sql.json({ excludeFromFeed: true })}::jsonb),
        ('feed-display-denied', 'Feed display denied', NULL, '{}')
    `;
    await sql`
      INSERT INTO sessions (
        session_id, folder_id, session_type, status, review_state,
        created_at, updated_at, last_message
      )
      SELECT
        'feed-display-' || lpad(n::text, 4, '0'),
        'feed-display-visible',
        'claude',
        CASE WHEN n <= 7 THEN 'running' ELSE 'completed' END,
        CASE WHEN n BETWEEN 8 AND 411 THEN 'needs_review' ELSE 'not_required' END,
        TIMESTAMPTZ '2026-01-01T00:00:00Z' + n * INTERVAL '1 day',
        TIMESTAMPTZ '2026-01-01T00:00:00Z' + n * INTERVAL '1 day',
        jsonb_build_object(
          'type', 'assistant_message',
          'preview', 'activity',
          'timestamp', CASE WHEN n = 7
            THEN TIMESTAMPTZ '2025-12-31T00:00:00Z'
            ELSE TIMESTAMPTZ '2026-01-01T00:00:00Z' + (412 - n) * INTERVAL '1 minute'
          END
        )
      FROM generate_series(1, 9387) AS n
    `;
    await sql`
      INSERT INTO sessions (
        session_id, folder_id, session_type, status, review_state,
        created_at, updated_at, last_message
      ) VALUES
        ('feed-display-excluded-running', 'feed-display-excluded', 'claude', 'running', 'not_required', NOW(), NOW(), NULL),
        ('feed-display-llm-running', 'feed-display-visible', 'llm', 'running', 'not_required', NOW(), NOW(), NULL),
        ('feed-display-denied-running', 'feed-display-denied', 'claude', 'running', 'not_required', NOW(), NOW(), NULL)
    `;
    const repository = createLiveDbCatalogRepository({
      sql: sql as unknown as LivePostgresSql,
    });
    const access = { restricted: true, allowedFolderIds: ["feed-display-root"] };

    const first = await repository.listSessionSnapshots({
      access,
      feedDisplay: true,
      offset: 0,
      limit: 30,
    });
    expect(first.sessions).toHaveLength(30);
    expect(first.sessions.slice(0, 7).map((session) => session.agentSessionId)).toEqual(
      Array.from({ length: 7 }, (_, index) => `feed-display-${String(index + 1).padStart(4, "0")}`),
    );
    expect(first.sessions.map((session) => session.agentSessionId)).toEqual(
      Array.from({ length: 30 }, (_, index) => `feed-display-${String(index + 1).padStart(4, "0")}`),
    );
    expect(first).toMatchObject({
      total: 411,
      cursor: "30",
      nextCursor: "30",
      hasMore: true,
    });
    expect(first).not.toHaveProperty("sessionList");

    const last = await repository.listSessionSnapshots({
      access,
      feedDisplay: true,
      offset: 390,
      limit: 30,
    });
    expect(last.sessions).toHaveLength(21);
    expect(last.sessions.map((session) => session.agentSessionId)).toEqual(
      Array.from({ length: 21 }, (_, index) => `feed-display-${String(index + 391).padStart(4, "0")}`),
    );
    expect(last).toMatchObject({
      total: 411,
      cursor: null,
      nextCursor: null,
      hasMore: false,
    });
    expect(last).not.toHaveProperty("sessionList");
  });

  it("keeps the legacy signature but rejects non-chat values", async () => {
    await sql`
      INSERT INTO sessions (session_id, status)
      VALUES ('legacy-feed', 'idle')
    `;
    await sql`
      SELECT session_update_last_message(
        'legacy-feed',
        ${JSON.stringify({
          type: "turn_summary",
          preview: "must not win",
          timestamp: "2026-09-06T12:00:00.000Z",
        })},
        '2026-09-06T12:00:00Z'
      )
    `;

    const rows = await sql`SELECT last_message FROM sessions WHERE session_id = 'legacy-feed'`;
    expect(rows[0]?.last_message).toBeNull();
  });

  it("leaves a feed state without a semantic position unknown, then keeps a semantic watermark monotonic after rehydration", async () => {
    await sql`
      INSERT INTO sessions (session_id, status, last_event_id)
      VALUES ('watermark-legacy', 'running', 900)
    `;
    await sql`
      INSERT INTO session_feed_state (session_id, updated_at)
      VALUES ('watermark-legacy', '2026-09-22T00:00:00Z')
    `;
    const before = await loadSessionFeedStates(
      sql as unknown as LivePostgresSql,
      [{ session_id: "watermark-legacy" }],
    );
    expect(before.get("watermark-legacy")?.feedLastEventId).toBeNull();

    await expect(advanceSessionFeedLastEventId(
      sql as unknown as EventIngressQuerySql,
      {
        sessionId: "watermark-legacy",
        eventId: 901,
        createdAt: "2026-09-22T00:00:01Z",
      },
    )).resolves.toBe(901);
    await expect(advanceSessionFeedLastEventId(
      sql as unknown as EventIngressQuerySql,
      {
        sessionId: "watermark-legacy",
        eventId: 900,
        createdAt: "2026-09-22T00:00:00Z",
      },
    )).resolves.toBe(901);

    // A fresh server-side SQL client models process restart/reconnect: state is
    // reloaded from the DB rather than retained in the previous client object.
    const restartedSql = openFreshClient();
    try {
      const afterRestart = await loadSessionFeedStates(
        restartedSql as unknown as LivePostgresSql,
        [{ session_id: "watermark-legacy" }],
      );
      expect(afterRestart.get("watermark-legacy")?.feedLastEventId).toBe(901);
    } finally {
      await restartedSql.end({ timeout: 2 });
    }
  });
});

async function createHarness(): Promise<{
  sql: ReturnType<typeof postgres>;
  cleanup: () => Promise<void>;
  openFreshClient: () => ReturnType<typeof postgres>;
}> {
  const db = await openIsolatedPostgres({ max: 1 });
  return {
    sql: db.sql,
    openFreshClient: () => postgres(db.url, { max: 1, onnotice: () => {} }),
    cleanup: db.cleanup,
  };
}
