import { dashboardAdmin, dashboardHeaders } from "./helpers/dashboard-member-fixture.js";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  createLiveProductionApplication,
  loadOrchServerEnvironment,
  type LiveDbSqlResolver,
  type LivePostgresSql,
} from "../src/index.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const catalog = sampleModelCatalogStore();

type SqlCall = {
  text: string;
  values: unknown[];
};

type SseFrame = {
  event: string;
  data: Record<string, unknown>;
};

type Harness = Awaited<ReturnType<typeof createProductionHarness>>;

const FEED_ONLY_SNAPSHOT_CALLS = [{ filters: { feed_only: true }, limit: 200, offset: null }];

async function withHarness(
  run: (harness: Harness) => Promise<void>,
  options: { listen?: boolean } = {},
): Promise<void> {
  const harness = await createProductionHarness();
  try {
    if (options.listen === true) await harness.application.app.listen({ host: "127.0.0.1", port: 0 });
    await run(harness);
  } finally {
    await closeHarness(harness);
  }
}

async function getSessions(harness: Harness, query: string) {
  const response = await harness.application.app.inject({
    method: "GET",
    url: `/api/sessions${query}`,
    headers: harness.authHeaders,
  });
  return { statusCode: response.statusCode, body: response.json() };
}

async function streamSessionList(harness: Harness, query: string): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  try {
    const stream = await connectSse(
      `${harness.application.app.listeningOrigin}/api/sessions/stream?${query}`,
      harness.authHeaders,
      controller.signal,
    );
    return (await stream.next("session_list")).data;
  } finally {
    controller.abort();
  }
}

function usedFeedDisplaySql(harness: Harness): boolean {
  return harness.calls.some((call) =>
    call.text.includes("s.review_state") && call.text.includes("session_feed_try_timestamptz")
  );
}

describe("production session list pagination parity", () => {
  it("clamps feed_only limit=0 to the 200-row snapshot bound", () => withHarness(async (harness) => {
    const { statusCode, body } = await getSessions(harness, "?feed_only=true&limit=0");

    expect(statusCode).toBe(200);
    expect(body).toMatchObject({
      sessions: [
        expect.objectContaining({ agentSessionId: "normal-session" }),
      ],
      total: 1,
      cursor: null,
      nextCursor: null,
      hasMore: false,
    });
    expect(sessionListCalls(harness.calls)).toEqual(FEED_ONLY_SNAPSHOT_CALLS);
  }));

  it("keeps Python-compatible positive-limit cursor pagination", () => withHarness(async (harness) => {
    expect((await getSessions(harness, "?limit=2")).body).toMatchObject({
      sessions: [
        expect.objectContaining({ agentSessionId: "normal-session" }),
        expect.objectContaining({ agentSessionId: "llm-session" }),
      ],
      total: 3,
      cursor: "2",
      nextCursor: "2",
      hasMore: true,
    });
    expect((await getSessions(harness, "?cursor=2&limit=2")).body).toMatchObject({
      sessions: [
        expect.objectContaining({ agentSessionId: "excluded-folder-session" }),
      ],
      total: 3,
      cursor: null,
      nextCursor: null,
      hasMore: false,
    });
    expect(sessionListCalls(harness.calls)).toEqual([
      { filters: {}, limit: 2, offset: null },
      { filters: {}, limit: 2, offset: 2 },
    ]);
  }));

  it("loads only explicitly requested session summaries without scanning the catalog", () => withHarness(async (harness) => {
    const { statusCode, body } = await getSessions(
      harness,
      "?session_id=excluded-folder-session&session_id=normal-session&limit=0",
    );

    expect(statusCode).toBe(200);
    expect(body).toMatchObject({
      sessions: [
        expect.objectContaining({ agentSessionId: "normal-session" }),
        expect.objectContaining({ agentSessionId: "excluded-folder-session" }),
      ],
      total: 2,
      hasMore: false,
    });
    expect(sessionListCalls(harness.calls)).toEqual([]);
    expect(targetedSessionListCalls(harness.calls)).toEqual([
      ["excluded-folder-session", "normal-session"],
    ]);
  }));

  it("routes feed_display REST requests through their bounded SQL page", () => withHarness(async (harness) => {
    const { statusCode, body } = await getSessions(harness, "?feed_display=true&limit=30");

    expect(statusCode).toBe(200);
    expect(body.sessions).toHaveLength(30);
    expect(body.sessions[0]).toMatchObject({ agentSessionId: "display-running" });
    expect(body).toMatchObject({
      total: 411,
      cursor: "30",
      nextCursor: "30",
      hasMore: true,
    });
    expect(body).not.toHaveProperty("sessionList");

    const oversized = await getSessions(harness, "?feed_display=true&limit=10000");
    expect(oversized.statusCode).toBe(200);
    expect(oversized.body.sessions).toHaveLength(200);
    expect(oversized.body).toMatchObject({
      total: 411,
      nextCursor: "200",
      hasMore: true,
    });
    expect(oversized.body).not.toHaveProperty("sessionList");
    expect(sessionListCalls(harness.calls)).toEqual([]);
    expect(usedFeedDisplaySql(harness)).toBe(true);
  }));

  it("keeps SSE feed_only on the DB path with Python's 200-row snapshot cap", () => withHarness(async (harness) => {
    expect(await streamSessionList(harness, "feed_only=true&limit=0")).toMatchObject({
      type: "session_list",
      sessions: [
        expect.objectContaining({ agentSessionId: "normal-session" }),
      ],
      total: 1,
    });
    expect(sessionListCalls(harness.calls)).toEqual(FEED_ONLY_SNAPSHOT_CALLS);
  }, { listen: true }));

  it("loads the feed_display stream snapshot page and folder list from the DB path", () => withHarness(async (harness) => {
    const data = await streamSessionList(harness, "feed_display=true&limit=30");
    const sessions = data.sessions as Record<string, unknown>[];
    expect(sessions).toHaveLength(30);
    expect(sessions[0]).toMatchObject({ agentSessionId: "display-running" });
    expect(data).toMatchObject({
      type: "session_list",
      total: 411,
      hasMore: true,
      nextCursor: "30",
      folders: [],
    });
    expect(sessionListCalls(harness.calls)).toEqual([]);
    expect(usedFeedDisplaySql(harness)).toBe(true);
  }, { listen: true }));

  it("normalizes feed_display SSE limits with the REST snapshot rule", () => withHarness(async (harness) => {
    for (const [limit, expectedCount] of [
      ["10000", 200],
      ["0", 200],
      ["-1", 50],
      ["1.5", 50],
    ] as const) {
      const data = await streamSessionList(harness, `feed_display=true&limit=${limit}`);
      expect(data.sessions as unknown[]).toHaveLength(expectedCount);
      expect(data.total).toBe(411);
      expect(data.nextCursor).toBe(String(expectedCount));
    }
    expect(sessionListCalls(harness.calls)).toEqual([]);
  }, { listen: true }));
});

async function createProductionHarness() {
  const calls: SqlCall[] = [];
  const folders = new Map([
    ["feed-folder", { excludeFromFeed: false }],
    ["excluded-folder", { excludeFromFeed: true }],
  ]);
  const rows = [
    sessionRow("normal-session", "feed-folder", "claude"),
    sessionRow("llm-session", "feed-folder", "llm"),
    sessionRow("excluded-folder-session", "excluded-folder", "claude"),
  ];
  const displayRows = Array.from({ length: 411 }, (_, index) => ({
    ...sessionRow(
      index === 0 ? "display-running" : `display-${String(index + 1).padStart(3, "0")}`,
      "feed-folder",
      "claude",
    ),
    status: index < 7 ? "running" : "completed",
    ...(index >= 7 ? { review_state: "needs_review" } : {}),
  }));
  const query = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?").replace(/\s+/g, " ").trim();
    if (text.includes("FROM users")) return [dashboardAdmin];
    if (text.includes("FROM system_settings") && text.includes("model_catalog")) return [{ value: catalog.snapshot(), version: 1 }];
    calls.push({ text, values });
    if (text.includes("s.review_state")) {
      if (text.includes("COUNT(*)")) return [{ count: displayRows.length }];
      const limit = Number(values[values.length - 2]);
      const offset = Number(values[values.length - 1]);
      return displayRows.slice(offset, offset + limit);
    }
    if (text.includes("folder_get_all")) return [];
    if (text.includes("FROM sessions s") && text.includes("s.session_id = ANY")) {
      const sessionIds = Array.isArray(values[0]) ? values[0] : [];
      return rows.filter((row) => sessionIds.includes(row.session_id));
    }
    const filters = databaseJsonbObject(values[0]);
    const filteredRows = filters.feed_only === true
      ? rows.filter((row) =>
          row.session_type !== "llm" &&
          folders.get(String(row.folder_id))?.excludeFromFeed !== true
        )
      : rows;
    if (text.includes("session_count")) return [{ count: filteredRows.length }];
    if (text.includes("session_get_all")) {
      const limit = typeof values[1] === "number" ? values[1] : undefined;
      const offset = typeof values[2] === "number" ? values[2] : 0;
      return limit === undefined
        ? filteredRows.slice(offset)
        : filteredRows.slice(offset, offset + limit);
    }
    return [];
  });
  const sql = Object.assign(query, {
    json: vi.fn((value: unknown) => ({ jsonValue: value })),
    array: (values: readonly unknown[]) => values,
    unsafe: vi.fn(async (text: string, values: unknown[] = []) => {
      if (!text.includes("linked_card")) return [];
      const sessionIds = Array.isArray(values[0]) ? values[0] : [];
      return rows
        .filter((row) => sessionIds.includes(row.session_id))
        .map((row) => ({
          session_id: row.session_id,
          card_number: null,
          card_title: null,
        }));
    }),
    begin: async <T>(callback: (transaction: LivePostgresSql) => Promise<T>) => callback(sql),
    listen: vi.fn(async () => ({ unlisten: vi.fn(async () => undefined) })),
  }) as unknown as LivePostgresSql;
  const sqlResolver: LiveDbSqlResolver = {
    resolveSql: vi.fn(async () => sql),
    close: vi.fn(async () => undefined),
  };
  const application = await createLiveProductionApplication(
    loadOrchServerEnvironment(minimalEnvironment()),
    { warn: vi.fn() },
    {
    sqlResolver },
  );
  await application.app.ready();
  return {
    application,
    calls,
    authHeaders: await dashboardHeaders(minimalEnvironment()),
  };
}

function targetedSessionListCalls(calls: SqlCall[]): unknown[][] {
  return calls
    .filter((call) =>
      call.text.includes("FROM sessions s") &&
      call.text.includes("s.session_id = ANY")
    )
    .map((call) => Array.isArray(call.values[0]) ? call.values[0] : []);
}

function sessionRow(
  sessionId: string,
  folderId: string,
  sessionType: string,
): Record<string, unknown> {
  return {
    session_id: sessionId,
    status: "running",
    prompt: sessionId,
    created_at: "2026-07-10T10:00:00.000Z",
    updated_at: "2026-07-10T11:00:00.000Z",
    session_type: sessionType,
    metadata: {},
    display_name: sessionId,
    node_id: "node-a",
    folder_id: folderId,
    last_event_id: 1,
    last_read_event_id: 0,
    agent_id: "agent-s",
  };
}

function sessionListCalls(calls: SqlCall[]): Array<{
  filters: Record<string, unknown>;
  limit: unknown;
  offset: unknown;
}> {
  return calls
    .filter((call) => call.text.includes("session_get_all"))
    .map((call) => ({
      filters: intendedJsonbObject(call.values[0]),
      limit: call.values[1],
      offset: call.values[2],
    }));
}

function databaseJsonbObject(value: unknown): Record<string, unknown> {
  // postgres.js encodes a plain JavaScript string as a JSON string scalar.
  // Only sql.json(...) produces the object-shaped JSONB parameter this DB contract needs.
  if (
    typeof value === "object" &&
    value !== null &&
    "jsonValue" in value &&
    typeof value.jsonValue === "object" &&
    value.jsonValue !== null
  ) {
    return value.jsonValue as Record<string, unknown>;
  }
  return {};
}

function intendedJsonbObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    return JSON.parse(value) as Record<string, unknown>;
  }
  return databaseJsonbObject(value);
}

async function connectSse(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<{ next: (event: string) => Promise<SseFrame> }> {
  const response = await fetch(url, { headers, signal });
  expect(response.status).toBe(200);
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("SSE response body is missing");
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async next(event) {
      while (true) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary >= 0) {
          const raw = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const parsed = parseSseFrame(raw);
          if (parsed?.event === event) return parsed;
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error(`SSE stream ended before ${event}`);
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
  };
}

function parseSseFrame(raw: string): SseFrame | undefined {
  const event = raw.match(/^event: (.+)$/m)?.[1];
  const data = raw.match(/^data: (.+)$/m)?.[1];
  return event === undefined || data === undefined
    ? undefined
    : { event, data: JSON.parse(data) as Record<string, unknown> };
}

async function closeHarness(
  harness: Awaited<ReturnType<typeof createProductionHarness>>,
): Promise<void> {
  await harness.application.app.close();
  await harness.application.closeResources();
}

function minimalEnvironment(): Record<string, string> {
  return {
    HOST: "127.0.0.1",
    SOULSTREAM_PUBLIC_URL: "https://dashboard.example.test",
    DATABASE_URL: "postgres://unused@localhost/unused",
    LEGACY_SERVICE_TOKEN_ACCESS: "off",
    ENVIRONMENT: "production",
    DASHBOARD_DIR: fileURLToPath(new URL("./fixtures/dashboard-build", import.meta.url)),
    CORS_ALLOWED_ORIGINS: "http://127.0.0.1",
    AUTH_BEARER_TOKEN: "production-service-token",
    DASHBOARD_ADMIN_PASSWORD: "test-password",
    JWT_SECRET: "production-jwt-secret",
    CLAUDE_OAUTH_CLIENT_ID: "test-client",
    CLAUDE_OAUTH_CALLBACK_URL: "http://127.0.0.1/claude/callback",
  };
}
