import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  createLiveProductionApplication,
  loadOrchServerEnvironment,
  type LiveDbSqlResolver,
  type LivePostgresSql,
} from "../src/index.js";
import { syntheticModelCatalog } from "./helpers/model_catalog.js";

const baseCatalog = syntheticModelCatalog();
const catalog = {
  snapshot: () => ({
    ...baseCatalog,
    presets: [
      ...baseCatalog.presets,
      { id: "codex-5.6-quebec", label: "Codex - 5.6 Quebec", backend: "codex" as const, model: "gpt-5.6-codex" },
    ],
  }),
};

type TestWebSocket = {
  send: (data: string) => void;
  terminate: () => void;
};

type SseFrame = {
  data: Record<string, unknown>;
};

type SessionContractCase = {
  expectedOrchResponse: { modelLabel: string };
  retiredPythonOrchResponseOmissions: string[];
};

const SESSION_CONTRACT_PATH = fileURLToPath(
  new URL(
    "../../packages/wire-schema/fixtures/session_serialization_contract.json",
    import.meta.url,
  ),
);
const SESSION_CONTRACT_CASE = (
  JSON.parse(readFileSync(SESSION_CONTRACT_PATH, "utf8")) as {
    cases: SessionContractCase[];
  }
).cases[0]!;

const SESSION_ID = "90484ea9-339e-4103-bc33-c2a0faa7ffff";
const CLIENT_SESSION_FIELDS = {
  agentSessionId: SESSION_ID,
  displayName: "🔷 오케스트레이터 TS화 컷오버 게이트",
  nodeId: "node-a",
  agentId: "agent-s",
  agentName: "새마음",
  agentPortraitUrl: `/api/agent-portraits/agent-s?v=${"9".repeat(64)}`,
  backend: "codex",
  modelPreset: "codex-5.6-quebec",
  modelLabel: SESSION_CONTRACT_CASE.expectedOrchResponse.modelLabel,
  userName: "새마음",
  userPortraitUrl: "/api/nodes/node-a/user/portrait",
} as const;

describe("production session serialization parity", () => {
  it("keeps REST/session_list identity fields and emits a compact session_updated patch", async () => {
    const row = sessionRow();
    const database = createFakeSql(row);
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
      const authHeaders = { authorization: "Bearer production-service-token" };
      ws = await (application.app as typeof application.app & {
        injectWS: (
          path: string,
          options: { headers: Record<string, string> },
        ) => Promise<TestWebSocket>;
      }).injectWS("/ws/node", { headers: authHeaders });
      ws.send(JSON.stringify({
        type: "node_register",
        node_id: "node-a",
        agents: [{
          id: "agent-s",
          name: "새마음",
          backend: "codex",
          portrait_url: "/api/agents/agent-s/portrait",
        }],
        user: { name: "새마음", hasPortrait: true },
        model_presets: [{
          id: "codex-5.6-quebec",
          label: "Codex - 5.6 Quebec",
          backend: "codex",
          available: true,
        }],
      }));
      ws.send(JSON.stringify({
        type: "sessions_update",
        sessions: [{
          ...row,
          displayName: null,
          agentId: null,
        }],
        total: 1,
        requestId: "",
      }));

      const restSession = await waitForRestSession(
        application.app,
        authHeaders,
        SESSION_ID,
        CLIENT_SESSION_FIELDS,
      );
      expect(restSession).toMatchObject(CLIENT_SESSION_FIELDS);
      expect(SESSION_CONTRACT_CASE.retiredPythonOrchResponseOmissions).toEqual([
        "modelLabel",
      ]);
      expect(restSession.modelLabel).toBe(
        SESSION_CONTRACT_CASE.expectedOrchResponse.modelLabel,
      );

      const catalog = await connectSse(
        `${application.app.listeningOrigin}/api/sessions/stream`,
        authHeaders,
        catalogController.signal,
      );
      const sessionList = await catalog.next("session_list");
      expect(sessionList.data.sessions).toEqual([
        expect.objectContaining(CLIENT_SESSION_FIELDS),
      ]);

      ws.send(JSON.stringify({
        type: "session_updated",
        agent_session_id: SESSION_ID,
        status: "running",
        updated_at: "2026-07-10T14:20:00.000Z",
        last_event_id: 42,
        last_read_event_id: 41,
      }));
      expect((await catalog.next("session_updated")).data).toEqual({
        type: "session_updated",
        agent_session_id: SESSION_ID,
        status: "running",
        updated_at: "2026-07-10T14:20:00.000Z",
        last_event_id: 42,
        last_read_event_id: 41,
      });
    } finally {
      catalogController.abort();
      ws?.terminate();
      await application.app.close();
      await application.closeResources();
    }
  });
});

function sessionRow(): Record<string, unknown> {
  return {
    session_id: SESSION_ID,
    status: "running",
    prompt: "컷오버 게이트를 검증한다",
    created_at: "2026-07-10T13:00:00.000Z",
    updated_at: "2026-07-10T14:00:00.000Z",
    session_type: "codex",
    last_message: null,
    client_id: null,
    metadata: {},
    display_name: "🔷 오케스트레이터 TS화 컷오버 게이트",
    node_id: "node-a",
    folder_id: "folder-a",
    last_event_id: 41,
    last_read_event_id: 41,
    caller_session_id: null,
    agent_id: "agent-s",
    model_preset: "codex-5.6-quebec",
    model: "gpt-5.6-codex",
  };
}

function createFakeSql(row: Record<string, unknown>): { sql: LivePostgresSql } {
  const query = vi.fn(async (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("FROM system_settings") && text.includes("model_catalog")) return [{ value: catalog.snapshot(), version: 1 }];
    if (text.includes("FROM agent_portraits")) {
      return [{
        agent_id: "agent-s",
        portrait_mime: "image/png",
        portrait_sha256: "9".repeat(64),
        byte_size: 4,
        updated_at: new Date("2026-11-25T00:00:00.000Z"),
        deleted: false,
      }];
    }
    if (text.includes("session_count")) return [{ count: 1 }];
    if (text.includes("session_get_all")) return [row];
    return [];
  });
  const sql = Object.assign(query, {
      json: (value: unknown) => value,
      array: (values: readonly unknown[]) => values,
      begin: async <T>(callback: (transaction: LivePostgresSql) => Promise<T>) => callback(sql),
      listen: vi.fn(async () => ({ unlisten: vi.fn(async () => undefined) })),
    }) as unknown as LivePostgresSql;
  return { sql };
}

async function waitForRestSession(
  app: { inject: (options: Record<string, unknown>) => Promise<{ json: () => unknown }> },
  headers: Record<string, string>,
  sessionId: string,
  expectedFields: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 2_000) {
    const body = (await app.inject({
      method: "GET",
      url: "/api/sessions",
      headers,
    })).json() as { sessions?: Record<string, unknown>[] };
    const session = body.sessions?.find(
      (candidate) => candidate.agentSessionId === sessionId,
    );
    if (session !== undefined && matchesFields(session, expectedFields)) return session;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`REST session did not appear: ${sessionId}`);
}

function matchesFields(
  actual: Record<string, unknown>,
  expected: Record<string, unknown>,
): boolean {
  return Object.entries(expected).every(([key, value]) => actual[key] === value);
}

async function connectSse(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<{ next: (event: string) => Promise<SseFrame> }> {
  const response = await fetch(url, { headers, signal });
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
          if (parsed?.event === event) return { data: parsed.data };
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error(`SSE stream ended before ${event}`);
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
  };
}

function parseSseFrame(raw: string): { event: string; data: Record<string, unknown> } | undefined {
  const event = raw.match(/^event: (.+)$/m)?.[1];
  const data = raw.match(/^data: (.+)$/m)?.[1];
  return event === undefined || data === undefined
    ? undefined
    : { event, data: JSON.parse(data) as Record<string, unknown> };
}

function minimalEnvironment(): Record<string, string> {
  return {
    HOST: "127.0.0.1",
    SOULSTREAM_PUBLIC_URL: "https://dashboard.example.test",
    DATABASE_URL: "postgres://unused@localhost/unused",
    ENVIRONMENT: "production",
    DASHBOARD_DIR: fileURLToPath(new URL("./fixtures/dashboard-build", import.meta.url)),
    CORS_ALLOWED_ORIGINS: "http://127.0.0.1",
    AUTH_BEARER_TOKEN: "production-service-token",
    GOOGLE_CLIENT_ID: "dashboard-google-client",
    JWT_SECRET: "production-jwt-secret",
    CLAUDE_OAUTH_CLIENT_ID: "test-client",
    CLAUDE_OAUTH_CALLBACK_URL: "http://127.0.0.1/claude/callback",
  };
}
