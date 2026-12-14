import type postgres from "postgres";
import { describe, expect, it } from "vitest";

import {
  createLiveDbCatalogRepository,
  type LivePostgresSql,
  type SessionHistoryProvider,
} from "../src/index.js";
import { createFullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";

const SESSION_ID = "timeline-anchor";
const PAGE_LIMIT = 7;

type FixtureRow = {
  readonly id: number;
  readonly eventType: string;
  readonly at: string;
  readonly payload: postgres.JSONValue;
};

type TimelineWindow = { around: number } | { after: string };
type WindowPage = [unknown[], string | null, string | null];

const minute = (value: number): string =>
  new Date(Date.UTC(2026, 9, 1, 0, value)).toISOString();

const fixtureRows: readonly FixtureRow[] = [
  row(1, "user_message", 0),
  row(2, "assistant_message", 1),
  { id: 3, eventType: "debug", at: minute(2), payload: { type: "debug", kind: "persistent_jev_candidates" } },
  row(4, "user_message", 3),
  { id: 5, eventType: "debug", at: minute(4), payload: { type: "debug", kind: "other_debug_kind" } },
  row(6, "assistant_message", 5),
  row(7, "user_message", 6),
  {
    id: 8,
    eventType: "tool_start",
    at: minute(7),
    payload: { type: "tool_start", tool_name: "Read", tool_use_id: "tool-a", input: { path: "a" } },
  },
  {
    id: 9,
    eventType: "tool_result",
    at: minute(8),
    payload: { type: "tool_result", tool_use_id: "tool-a", result: "a" },
  },
  row(10, "user_message", 9),
  row(11, "assistant_message", 9),
  row(12, "user_message", 10),
  { id: 13, eventType: "system", at: minute(11), payload: { type: "system", content: "13" } },
  row(14, "assistant_message", 12),
  row(15, "user_message", 13),
  {
    id: 16,
    eventType: "tool_start",
    at: minute(14),
    payload: { type: "tool_start", tool_name: "Bash", tool_use_id: "tool-b", input: { command: "true" } },
  },
  row(17, "assistant_message", 15),
  {
    id: 18,
    eventType: "tool_result",
    at: minute(16),
    payload: { type: "tool_result", tool_use_id: "tool-b", result: "ok" },
  },
  row(19, "user_message", 17),
  row(20, "assistant_message", 18),
  row(21, "user_message", 19),
  row(22, "assistant_message", 19),
  row(23, "user_message", 20),
  row(24, "user_message", 20),
  row(25, "assistant_message", 21),
  {
    id: 26,
    eventType: "tool_start",
    at: minute(22),
    payload: { type: "tool_start", tool_name: "Bash", tool_use_id: "tool-c", input: { command: "sleep 1" } },
  },
  {
    id: 27,
    eventType: "tool_result",
    at: minute(29),
    payload: { type: "tool_result", tool_use_id: "tool-c", result: "done" },
  },
  row(28, "user_message", 30),
  row(29, "assistant_message", 31),
  row(30, "user_message", 32),
];

describe("live DB session history timeline anchor windows", () => {
  it("centers an around window on the anchor event", async () => {
    const { db, provider } = await createFixture();
    try {
      const [messages, olderCursor, newerCursor] = await readWindow(provider, { around: 15 });

      const ids = idsOf(messages);
      expect(ids).toEqual([18, 17, 16, 15, 14, 12, 11]);
      expect(ids.filter((id) => id < 15)).toHaveLength(3);
      expect(ids.filter((id) => id >= 15)).toHaveLength(4);
      expect(olderCursor).not.toBeNull();
      expect(newerCursor).not.toBeNull();
    } finally {
      await db.cleanup();
    }
  });

  it("joins around, before, and after pages into the full timeline without gaps or overlaps", async () => {
    const { db, provider } = await createFixture();
    try {
      const baseline = dedupeById(await readWholeTimeline(provider));
      const [aroundMessages, olderCursor, newerCursor] = await readWindow(provider, { around: 15 }, PAGE_LIMIT);
      const olderPages = await drainBefore(provider, olderCursor);
      const newerPages = await drainAfter(provider, newerCursor);

      const joined = dedupeById([
        ...newerPages.reverse().flat(),
        ...aroundMessages,
        ...olderPages.flat(),
      ]);

      expect(idsOf(joined)).toEqual(idsOf(baseline));
    } finally {
      await db.cleanup();
    }
  });

  it("reports null cursors at the ends of the timeline", async () => {
    const { db, provider } = await createFixture();
    try {
      const pastNewest = await readWindow(provider, { after: `${minute(32)},30` }, 5);
      expect(idsOf(pastNewest[0])).toEqual([]);
      expect(pastNewest[1]).toBeNull();
      expect(pastNewest[2]).toBeNull();

      const pastOldest = await readBefore(provider, `${minute(0)},1`, 5);
      expect(pastOldest).toEqual([[], null]);

      const atOldest = await readWindow(provider, { around: 1 }, 5);
      expect(atOldest[1]).toBeNull();
      expect(atOldest[2]).not.toBeNull();

      const atNewest = await readWindow(provider, { around: 30 }, 5);
      expect(atNewest[1]).not.toBeNull();
      expect(atNewest[2]).toBeNull();
    } finally {
      await db.cleanup();
    }
  });

  it("completes a tool at the newer window end when its result is outside the window", async () => {
    const { db, provider } = await createFixture();
    try {
      const [messages, nextCursor, newerCursor] = await readWindow(
        provider,
        { after: `${minute(21)},25` },
        1,
      );

      expect(idsOf(messages)).toEqual([27, 26]);
      expect(nextCursor).toBeNull();
      expect(newerCursor).toBe(`${minute(22)},26`);

      const start = rowsOf(messages).find((message) => Number(message.id) === 26);
      expect(start?.event_type).toBe("tool_start");
      expect((start?.payload as Record<string, unknown>).status).toBe("completed");
    } finally {
      await db.cleanup();
    }
  });

  it("centers the window on a filtered event position", async () => {
    const { db, provider } = await createFixture();
    try {
      const [messages, olderCursor, newerCursor] = await readWindow(provider, { around: 13 }, 4);

      expect(idsOf(messages)).toEqual([15, 14, 12, 11]);
      expect(idsOf(messages)).not.toContain(13);
      expect(olderCursor).not.toBeNull();
      expect(newerCursor).not.toBeNull();
    } finally {
      await db.cleanup();
    }
  });
});

function row(id: number, eventType: string, minuteValue: number): FixtureRow {
  return {
    id,
    eventType,
    at: minute(minuteValue),
    payload: { type: eventType, content: String(id) },
  };
}

async function createFixture(): Promise<{
  db: Awaited<ReturnType<typeof createFullSchemaPostgresHarness>>;
  provider: SessionHistoryProvider;
}> {
  const db = await createFullSchemaPostgresHarness();
  await db.sql`INSERT INTO sessions (session_id) VALUES (${SESSION_ID})`;
  for (const fixture of fixtureRows) {
    await db.sql`
      INSERT INTO events (session_id, id, event_type, payload, created_at)
      VALUES (
        ${SESSION_ID},
        ${fixture.id},
        ${fixture.eventType},
        ${db.sql.json(fixture.payload)},
        ${fixture.at}
      )
    `;
  }
  const provider = createLiveDbCatalogRepository({
    sql: db.sql as unknown as LivePostgresSql,
  }).sessionHistoryProvider;
  return { db, provider };
}

async function readWindow(
  provider: SessionHistoryProvider,
  window: TimelineWindow,
  limit = PAGE_LIMIT,
): Promise<WindowPage> {
  const page = await provider.readTimeline(SESSION_ID, null, limit, undefined, undefined, window);
  if (page === null) throw new Error("expected a window page");
  return page as WindowPage;
}

async function readBefore(
  provider: SessionHistoryProvider,
  before: string | null,
  limit = PAGE_LIMIT,
): Promise<[unknown[], string | null]> {
  const page = await provider.readTimeline(SESSION_ID, before, limit);
  if (page === null) throw new Error("expected a timeline page");
  return page as [unknown[], string | null];
}

async function readWholeTimeline(provider: SessionHistoryProvider): Promise<unknown[]> {
  const messages: unknown[] = [];
  let cursor: string | null = null;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const [page, nextCursor] = await readBefore(provider, cursor, PAGE_LIMIT);
    messages.push(...page);
    if (nextCursor === null) return messages;
    cursor = nextCursor;
  }
  throw new Error("timeline paging did not terminate");
}

async function drainBefore(
  provider: SessionHistoryProvider,
  cursor: string | null,
): Promise<unknown[][]> {
  const pages: unknown[][] = [];
  let next = cursor;
  for (let attempt = 0; attempt < 50 && next !== null; attempt += 1) {
    const [page, nextCursor] = await readBefore(provider, next, PAGE_LIMIT);
    pages.push(page);
    next = nextCursor;
  }
  return pages;
}

async function drainAfter(
  provider: SessionHistoryProvider,
  cursor: string | null,
): Promise<unknown[][]> {
  const pages: unknown[][] = [];
  let next = cursor;
  for (let attempt = 0; attempt < 50 && next !== null; attempt += 1) {
    const page = await readWindow(provider, { after: next }, PAGE_LIMIT);
    pages.push(page[0]);
    next = page[2];
  }
  return pages;
}

function rowsOf(messages: unknown[]): Array<Record<string, unknown>> {
  return messages as Array<Record<string, unknown>>;
}

function idsOf(messages: unknown[]): number[] {
  return rowsOf(messages).map((message) => Number(message.id));
}

function dedupeById(messages: unknown[]): unknown[] {
  const seen = new Set<number>();
  const result: unknown[] = [];
  for (const message of messages) {
    const id = Number((message as Record<string, unknown>).id);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(message);
  }
  return result;
}
