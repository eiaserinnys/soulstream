import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, parseOrchServerConfig, SessionResourceAccessError, type SessionHistoryProvider, type SessionResourceAccessProvider } from "../src/index.js";
import { createArchiveThawService, type ThawService } from "../src/archive/thaw_service.js";
import { createArchiveStorageSettings } from "../src/archive/settings.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import { EventReadRepository } from "../src/control_plane/repositories/event_read_repository.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { SessionMcpDependencies } from "../src/mcp/session_handlers.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import type { CallToolResult } from "@soulstream/mcp-contract";
import { createFullSchemaPostgresHarness, type FullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { archiveStates, DELETED_TRACE_IDS, eventIds, prepareCommitted, resetArchiveTables, sleep } from "./helpers/archive-thaw-fixtures.js";

const config = parseOrchServerConfig({ environment: "test", databaseUrl: "postgres://fixture@localhost/fixture", authBearerToken: "fixture-token" });
const apps: ReturnType<typeof createApp>[] = [];
const sessionId = "gate-session";

describe("archive thaw read gate", () => {
  let db: FullSchemaPostgresHarness;
  let root: string;
  let settings: ReturnType<typeof createArchiveStorageSettings>;
  beforeAll(async () => {
    db = await createFullSchemaPostgresHarness();
    root = await mkdtemp(join(tmpdir(), "archive-gate-"));
    settings = createArchiveStorageSettings(async () => db.sql);
    const current = await settings.getSettings();
    await settings.updateSettings({ kind: "local_fs", rootPath: root }, current.version, "test");
  }, 60_000);
  beforeEach(async () => { await resetArchiveTables(db.sql); await prepareCommitted(db.sql, settings, sessionId); });
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  afterAll(async () => { await db?.cleanup(); if (root) await rm(root, { recursive: true, force: true }); });

  function setupStore(mode: "normal" | "slow" | "fail" = "normal") {
    let gets = 0;
    const wrapped = { ...settings, resolve: async (id: string) => {
      const store = await settings.resolve(id);
      return { ...store, get: async (key: string) => {
        gets += 1;
        if (mode === "slow") await sleep(250);
        if (mode === "fail") throw new Error("storage unavailable");
        return store.get(key);
      } };
    } };
    return { service: createArchiveThawService({ sql: db.sql, settings: wrapped }), gets: () => gets };
  }

  function access(check: () => void = () => undefined): SessionResourceAccessProvider {
    return {
      requireSessionAccess: vi.fn(async () => check()),
      requireFolderAccess: vi.fn(async () => undefined),
      resolveAccess: vi.fn(async () => ({ restricted: false, allowedFolderIds: [] })),
    };
  }

  function harness(service: ThawService, accessProvider = access(), waitMs = 10_000) {
    const readTimeline = vi.fn(async (id: string): Promise<[unknown[], string | null]> => {
      const ids = await eventIds(db.sql, id);
      return [[{ traceCount: ids.filter(value => DELETED_TRACE_IDS.includes(value)).length, text: "visible" }], null];
    });
    const provider = {
      readTimeline,
      readViewport: vi.fn(async () => []),
      readTimelineTrace: vi.fn(async () => null),
    } as unknown as SessionHistoryProvider;
    const app = createApp({ config, sessionHistoryRoutes: {
      provider, accessProvider, archiveThaw: { service, userKey: () => "reader", waitMs },
    } });
    apps.push(app);
    return { app, provider, readTimeline };
  }

  const timeline = `/api/sessions/${sessionId}/timeline`;
  const deny = () => { throw new SessionResourceAccessError("SESSION_ACCESS_DENIED", "Folder access denied", 403); };

  it("checks access before storage for timeline, trace, and viewport", async () => {
    const storage = setupStore();
    const h = harness(storage.service, access(deny));
    const before = await eventIds(db.sql, sessionId);
    for (const url of [timeline, `${timeline}/tool%3A1/trace`, `/api/sessions/${sessionId}/events/viewport?y_min=1&y_max=10`]) {
      expect((await h.app.inject({ method: "GET", url })).statusCode).toBe(403);
    }
    expect(storage.gets()).toBe(0);
    expect(await eventIds(db.sql, sessionId)).toEqual(before);
    expect(await archiveStates(db.sql, sessionId)).toEqual(["committed"]);
  });

  it("restores before the timeline provider reads", async () => {
    const storage = setupStore();
    const h = harness(storage.service);
    const response = await h.app.inject({ method: "GET", url: timeline });
    expect(response.statusCode).toBe(200);
    expect(response.json().messages[0]).toEqual({ traceCount: DELETED_TRACE_IDS.length, text: "visible" });
    expect(await archiveStates(db.sql, sessionId)).toEqual(["thawed"]);
  });

  it("returns thawing without reading and serves the completed restore", async () => {
    const storage = setupStore("slow");
    const h = harness(storage.service, access(), 20);
    const response = await h.app.inject({ method: "GET", url: timeline });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ code: "SESSION_ARCHIVE_THAWING", retryAfterMs: 2000 });
    expect(h.readTimeline).not.toHaveBeenCalled();
    expect((await storage.service.ensureThawed(sessionId, { userKey: "reader", waitMs: 10_000 })).state).toBe("ready");
    expect((await h.app.inject({ method: "GET", url: timeline })).statusCode).toBe(200);
  });

  it("rechecks access after restoration before reading", async () => {
    const storage = setupStore();
    let calls = 0;
    const h = harness(storage.service, access(() => { calls += 1; if (calls === 2) deny(); }));
    expect((await h.app.inject({ method: "GET", url: timeline })).statusCode).toBe(403);
    expect(calls).toBe(2);
    expect(h.readTimeline).not.toHaveBeenCalled();
    expect(await archiveStates(db.sql, sessionId)).toEqual(["thawed"]);
  });

  it("returns the remaining timeline with unavailable state when storage fails", async () => {
    const storage = setupStore("fail");
    const h = harness(storage.service);
    const response = await h.app.inject({ method: "GET", url: timeline });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ archive: { state: "unavailable" }, messages: [{ traceCount: 0, text: "visible" }] });
  });

  it("restores MCP internal reads but leaves external reads in the database", async () => {
    const storage = setupStore();
    const repositories = { sessionReads: new SessionReadRepository(db.sql), eventReads: new EventReadRepository(db.sql) };
    const sessions: SessionMcpDependencies = {
      ...({} as SessionMcpDependencies), repositoryProvider: async () => repositories as never, archiveThaw: storage.service,
    };
    const options = { sessions } as McpHostOptions;
    const call = (principal: "internal" | "external") => executeMcpTool(options, "list_session_events", { session_id: sessionId, limit: 20 }, { principal, callerSessionId: null, nodeId: "fixture-node" });
    const external = await call("external") as CallToolResult;
    expect(external.isError).not.toBe(true);
    expect((external.structuredContent as { events: { id: number }[] }).events.map(event => event.id)).not.toContain(DELETED_TRACE_IDS[0]);
    expect(storage.gets()).toBe(0);
    expect(await archiveStates(db.sql, sessionId)).toEqual(["committed"]);
    const internal = await call("internal") as CallToolResult;
    expect(internal.isError).not.toBe(true);
    expect((internal.structuredContent as { events: { id: number }[] }).events.map(event => event.id)).toContain(DELETED_TRACE_IDS[0]);
    expect(storage.gets()).toBeGreaterThan(0);
    expect(await archiveStates(db.sql, sessionId)).toEqual(["thawed"]);
  });
});
