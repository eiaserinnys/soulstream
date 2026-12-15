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

type TestWebSocket = {
  send: (data: string) => void;
  terminate: () => void;
};

type SseFrame = {
  event: string;
  id?: string;
  data: Record<string, unknown>;
  raw: string;
};

describe("production live event fanout", () => {
  it("routes durable remote-node complete events into the central turn-summary pipeline", async () => {
    const database = createFakeSql();
    const sqlResolver: LiveDbSqlResolver = {
      resolveSql: vi.fn(async () => database.sql),
      close: vi.fn(async () => undefined),
    };
    const start = vi.fn();
    const accept = vi.fn();
    const drain = vi.fn(async () => undefined);
    const application = await createLiveProductionApplication(
      loadOrchServerEnvironment(minimalEnvironment()),
      { warn: vi.fn() },
      {
      sqlResolver, turnSummaryPipeline: { start, accept, drain } },
    );
    await application.app.listen({ host: "127.0.0.1", port: 0 });
    await application.startBackground();
    expect(start).toHaveBeenCalledTimes(1);
    let ws: TestWebSocket | undefined;
    try {
      ws = await (application.app as typeof application.app & {
        injectWS: (
          path: string,
          options: { headers: Record<string, string> },
        ) => Promise<TestWebSocket>;
      }).injectWS("/ws/node", {
        headers: { authorization: "Bearer production-service-token" },
      });
      ws.send(JSON.stringify({ type: "node_register", node_id: "remote-node" }));
      ws.send(JSON.stringify({
        type: "event",
        agentSessionId: "remote-session",
        event: { type: "complete", _event_id: 44 },
      }));

      await waitForCondition(() => accept.mock.calls.length > 0);
      expect(accept).toHaveBeenCalledWith([
        expect.objectContaining({
          type: "node_session_event",
          nodeId: "remote-node",
          data: expect.objectContaining({
            type: "event",
            agentSessionId: "remote-session",
          }),
        }),
      ]);
    } finally {
      ws?.terminate();
      await application.app.close();
      await application.closeResources();
    }
    expect(drain).toHaveBeenCalledTimes(1);
  });

  it("strips uncommitted feed fields for sessions restored from a node dump", async () => {
    const database = createFakeSql();
    const sqlResolver: LiveDbSqlResolver = {
      resolveSql: vi.fn(async () => database.sql),
      close: vi.fn(async () => undefined),
    };
    const application = await createLiveProductionApplication(
      loadOrchServerEnvironment(minimalEnvironment()),
      { warn: vi.fn() },
      {
      sqlResolver },
    );
    await application.app.listen({ host: "127.0.0.1", port: 0 });
    const catalogController = new AbortController();
    let ws: TestWebSocket | undefined;
    try {
      const authHeaders = await dashboardHeaders(minimalEnvironment());
      ws = await (application.app as typeof application.app & {
        injectWS: (
          path: string,
          options: { headers: Record<string, string> },
        ) => Promise<TestWebSocket>;
      }).injectWS("/ws/node", { headers: { authorization: "Bearer production-service-token" } });
      ws.send(JSON.stringify({ type: "node_register", node_id: "node-a" }));
      ws.send(JSON.stringify({
        type: "sessions_update",
        sessions: [{
          agentSessionId: "restored-session",
          status: "running",
          last_event_id: 40,
        }],
        total: 1,
        requestId: "",
      }));

      // Production restart order: the node reconnects and sends its dump before
      // dashboard clients reopen the catalog stream.
      const catalog = await connectSse(
        `${application.app.listeningOrigin}/api/sessions/stream`,
        authHeaders,
        catalogController.signal,
      );
      expect((await catalog.next("session_list")).data).toMatchObject({
        type: "session_list",
      });
      ws.send(JSON.stringify({
        type: "session_updated",
        agent_session_id: "restored-session",
        status: "running",
        updated_at: "2026-07-10T12:50:00.000Z",
        last_message: {
          type: "assistant_message",
          preview: "restored session live message",
          timestamp: "2026-07-10T12:50:00.000Z",
        },
        last_event_id: 41,
        last_read_event_id: 40,
      }));

      expect((await catalog.next("session_updated", 1_000)).data).toEqual({
        type: "session_updated",
        agent_session_id: "restored-session",
        status: "running",
        updated_at: "2026-07-10T12:50:00.000Z",
        last_event_id: 41,
        last_read_event_id: 40,
      });
    } finally {
      catalogController.abort();
      ws?.terminate();
      await application.app.close();
      await application.closeResources();
    }
  });

  it("connects every retained production live-event consumer to its canonical source", async () => {
    const observedConsumers = new Set<string>();
    const database = createFakeSql();
    const sqlResolver: LiveDbSqlResolver = {
      resolveSql: vi.fn(async () => database.sql),
      close: vi.fn(async () => undefined),
    };
    const application = await createLiveProductionApplication(
      loadOrchServerEnvironment(minimalEnvironment()),
      { warn: vi.fn() },
      {
      sqlResolver },
    );
    await application.app.listen({ host: "127.0.0.1", port: 0 });
    await application.startBackground();
    const address = application.app.listeningOrigin;
    const realtimeController = new AbortController();
    const catalogController = new AbortController();
    const nodeController = new AbortController();
    let ws: TestWebSocket | undefined;
    try {
      const authHeaders = await dashboardHeaders(minimalEnvironment());
      const nodeStream = await connectSse(
        `${address}/api/nodes/stream`,
        authHeaders,
        nodeController.signal,
      );
      expect((await nodeStream.next("snapshot")).data).toEqual([]);

      ws = await (application.app as typeof application.app & {
        injectWS: (
          path: string,
          options: { headers: Record<string, string> },
        ) => Promise<TestWebSocket>;
      }).injectWS("/ws/node", {
        headers: { authorization: "Bearer production-service-token" },
      });
      ws.send(JSON.stringify({
        type: "node_register",
        node_id: "node-a",
        user: { email: "dashboard@example.com" },
      }));
      const nodeConnected = await nodeStream.next("node_connected");
      expect(nodeConnected.raw).toContain("event: node_connected\n");
      expect(nodeConnected.data).toMatchObject({
        nodeId: "node-a",
      });
      observedConsumers.add("node-stream");
      ws.send(JSON.stringify({
        type: "session_updated",
        agent_session_id: "session-a",
        status: "running",
        caller_source: "browser",
        session_type: "codex",
        last_event_id: 40,
      }));

      const realtime = await connectSse(
        `${address}/api/sessions/session-a/events`,
        authHeaders,
        realtimeController.signal,
      );
      const catalog = await connectSse(
        `${address}/api/sessions/stream`,
        authHeaders,
        catalogController.signal,
      );
      expect((await realtime.next("history_sync")).data).toMatchObject({
        type: "history_sync",
        is_live: true,
      });
      expect((await catalog.next("session_list")).data).toMatchObject({
        type: "session_list",
      });

      ws.send(JSON.stringify({
        type: "event",
        agentSessionId: "session-a",
        event: {
          _event_id: 41,
          type: "assistant_message",
          content: "live realtime message",
        },
      }));
      ws.send(JSON.stringify({
        type: "session_updated",
        agent_session_id: "session-a",
        status: "running",
        updated_at: "2026-07-10T12:00:00.000Z",
        last_event_id: 41,
        last_read_event_id: 40,
        last_message: {
          type: "assistant_message",
          preview: "live catalog message",
          timestamp: "2026-07-10T12:00:00.000Z",
        },
      }));

      expect((await realtime.next("assistant_message", 1_000)).data).toMatchObject({
        type: "assistant_message",
        content: "live realtime message",
      });
      observedConsumers.add("per-session-realtime");
      expect((await catalog.next("session_updated", 1_000)).data).toMatchObject({
        agent_session_id: "session-a", last_activity: { kind: "text", text: "live realtime message" },
      });
      const catalogUpdated = await catalog.next("session_updated", 1_000);
      expect(catalogUpdated.raw).toContain("event: session_updated\n");
      expect(catalogUpdated.raw).toContain("\ndata: {\"type\":\"session_updated\"");
      // Direct node updates remain compact semantic patches. Feed-owned fields
      // such as last_message are published only after durable event ingress.
      expect(Object.keys(catalogUpdated.data)).toEqual([
        "type",
        "agent_session_id",
        "status",
        "updated_at",
        "last_event_id",
        "last_read_event_id",
      ]);
      expect(catalogUpdated.data).toEqual({
        type: "session_updated",
        agent_session_id: "session-a",
        status: "running",
        updated_at: "2026-07-10T12:00:00.000Z",
        last_event_id: 41,
        last_read_event_id: 40,
      });
      expect(catalogUpdated.data).not.toHaveProperty("caller_source");
      expect(catalogUpdated.data).not.toHaveProperty("session_type");
      observedConsumers.add("sessions-stream");

      ws.send(JSON.stringify({
        type: "event",
        agentSessionId: "session-a",
        event: {
          _event_id: 42,
          type: "session_ended",
          status: "completed",
          termination_reason: "completed_ok",
        },
      }));
      expect((await realtime.next("session_ended", 1_000)).data).toMatchObject({
        type: "session_ended",
        status: "completed",
      });
      expect(database.queries.some((query) => query.includes("FROM push_tokens"))).toBe(false);
      await application.closeResources();
      expect([...observedConsumers].sort()).toEqual([
        "node-stream",
        "per-session-realtime",
        "sessions-stream",
      ]);
    } finally {
      realtimeController.abort();
      catalogController.abort();
      nodeController.abort();
      ws?.terminate();
      await application.app.close();
      await application.closeResources();
    }
  });

  it("keeps a session event stream live without a connected session and delivers later events", async () => {
    const database = createFakeSql();
    const sqlResolver: LiveDbSqlResolver = {
      resolveSql: vi.fn(async () => database.sql),
      close: vi.fn(async () => undefined),
    };
    const application = await createLiveProductionApplication(
      loadOrchServerEnvironment(minimalEnvironment()),
      { warn: vi.fn() },
      {
      sqlResolver },
    );
    await application.app.listen({ host: "127.0.0.1", port: 0 });
    const streamController = new AbortController();
    let ws: TestWebSocket | undefined;
    try {
      const authHeaders = await dashboardHeaders(minimalEnvironment());
      const realtime = await connectSse(
        `${application.app.listeningOrigin}/api/sessions/idle-session/events`,
        authHeaders,
        streamController.signal,
      );

      expect((await realtime.next("history_sync")).data).toMatchObject({
        type: "history_sync",
        is_live: true,
      });

      ws = await (application.app as typeof application.app & {
        injectWS: (
          path: string,
          options: { headers: Record<string, string> },
        ) => Promise<TestWebSocket>;
      }).injectWS("/ws/node", { headers: { authorization: "Bearer production-service-token" } });
      ws.send(JSON.stringify({ type: "node_register", node_id: "node-a" }));
      ws.send(JSON.stringify({
        type: "event",
        agentSessionId: "idle-session",
        event: {
          _event_id: 41,
          type: "assistant_message",
          content: "delivered after the idle stream opened",
        },
      }));

      expect((await realtime.next("assistant_message", 1_000)).data).toMatchObject({
        type: "assistant_message",
        content: "delivered after the idle stream opened",
      });
    } finally {
      streamController.abort();
      ws?.terminate();
      await application.app.close();
      await application.closeResources();
    }
  });

  it("publishes timeout reconciliation through the production catalog without a live node", async () => {
    const updatedAt = new Date("2026-08-12T01:00:00.000Z");
    const database = createFakeSql({
      runningNodeId: "offline-node",
      reconciledSession: {
        session_id: "offline-session",
        status: "interrupted",
        termination_reason: "killed",
        termination_detail: "node_disconnect_timeout",
        review_state: "needs_review",
        updated_at: updatedAt,
      },
    });
    const sqlResolver: LiveDbSqlResolver = {
      resolveSql: vi.fn(async () => database.sql),
      close: vi.fn(async () => undefined),
    };
    const application = await createLiveProductionApplication(
      loadOrchServerEnvironment({
        ...minimalEnvironment(),
        SOUL_RUNNER_PROCESS_ENABLED: "true",
        SOUL_RUNNER_LEASE_TIMEOUT_MS: "10",
      }),
      { warn: vi.fn() },
      {
      sqlResolver },
    );
    await application.app.listen({ host: "127.0.0.1", port: 0 });
    const catalogController = new AbortController();
    try {
      const catalog = await connectSse(
        `${application.app.listeningOrigin}/api/sessions/stream`,
        await dashboardHeaders(minimalEnvironment()),
        catalogController.signal,
      );
      await catalog.next("session_list");
      await application.startBackground();

      expect((await catalog.next("session_updated", 1_000)).data).toEqual({
        type: "session_updated",
        agent_session_id: "offline-session",
        status: "interrupted",
        termination_reason: "killed",
        termination_detail: "node_disconnect_timeout",
        review_state: "needs_review",
        updated_at: updatedAt.toISOString(),
      });
    } finally {
      catalogController.abort();
      await application.app.close();
      await application.closeResources();
    }
  });
});

function createFakeSql(options: {
  runningNodeId?: string;
  reconciledSession?: {
    session_id: string;
    status: "interrupted";
    termination_reason: "killed";
    termination_detail: "node_disconnect_timeout";
    review_state: string;
    updated_at: Date;
  };
} = {}): {
  sql: LivePostgresSql;
  queries: string[];
} {
  const queries: string[] = [];
  const query = vi.fn(async (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("FROM users")) return [dashboardAdmin];
    if (text.includes("FROM system_settings") && text.includes("model_catalog")) return [{ value: catalog.snapshot(), version: 1 }];
    queries.push(text.replace(/\s+/g, " ").trim());
    if (text.includes("SELECT session_type, review_required")) {
      return [{ session_type: "codex", review_required: true }];
    }
    if (text.includes("SELECT DISTINCT node_id") && options.runningNodeId) {
      return [{ node_id: options.runningNodeId }];
    }
    if (text.includes("UPDATE sessions") && options.reconciledSession) {
      return [options.reconciledSession];
    }
    if (text.includes("session_count")) return [{ count: 0 }];
    if (text.includes("MAX(id)")) return [{ last_event_id: 40 }];
    return [];
  });
  const sql = Object.assign(query, {
    json: vi.fn((value: unknown) => ({ jsonValue: value })),
    array: vi.fn((values: readonly unknown[]) => values),
  }) as unknown as LivePostgresSql & {
    begin<T>(callback: (transaction: LivePostgresSql) => Promise<T>): Promise<T>;
  };
  sql.begin = async <T>(callback: (transaction: LivePostgresSql) => Promise<T>) =>
    await callback(sql);
  return {
    sql,
    queries,
  };
}

async function connectSse(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<{ next: (event: string, timeoutMs?: number) => Promise<SseFrame> }> {
  const response = await fetch(url, { headers, signal });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("SSE response body is missing");
  const decoder = new TextDecoder();
  let buffer = "";

  return {
    async next(event, timeoutMs = 2_000) {
      return withTimeout((async () => {
        while (true) {
          const boundary = buffer.indexOf("\n\n");
          if (boundary >= 0) {
            const rawFrame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const frame = parseSseFrame(rawFrame);
            if (frame?.event === event) return frame;
            continue;
          }
          const chunk = await reader.read();
          if (chunk.done) throw new Error(`SSE stream ended before ${event}`);
          buffer += decoder.decode(chunk.value, { stream: true });
        }
      })(), timeoutMs, `Timed out waiting for SSE event ${event}`);
    },
  };
}

function parseSseFrame(rawFrame: string): SseFrame | undefined {
  const values = new Map<string, string>();
  for (const line of rawFrame.split("\n")) {
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    values.set(line.slice(0, separator), line.slice(separator + 1).trimStart());
  }
  const event = values.get("event");
  const data = values.get("data");
  if (event === undefined || data === undefined) return undefined;
  return {
    event,
    ...(values.has("id") ? { id: values.get("id") } : {}),
    data: JSON.parse(data) as Record<string, unknown>,
    raw: rawFrame,
  };
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error("Timed out waiting for production event consumers");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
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
