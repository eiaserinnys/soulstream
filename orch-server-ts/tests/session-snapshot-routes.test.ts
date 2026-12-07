import { describe, expect, it } from "vitest";

import {
  createApp,
  InMemoryNodeRegistry,
  loadContractFixtures,
  SESSION_SNAPSHOT_MAX_LIMIT,
  SESSION_SNAPSHOT_MAX_TARGET_IDS,
  SessionSnapshotService,
  sessionSnapshotRouteAuthRequirements,
} from "../src/index.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const config = createTestOrchConfig();

describe("session snapshot route harness", () => {
  const fixtures = loadContractFixtures();

  it("keeps the read-only sessions route disabled on the default app", async () => {
    const app = createApp({ config });

    expect(await app.inject({ method: "GET", url: "/api/sessions" })).toMatchObject({
      statusCode: 404,
    });

    await app.close();
  });

  it("registers the Python list_sessions auth contract when explicitly enabled", async () => {
    const { app } = createHarness();

    expect(sessionSnapshotRouteAuthRequirements).toEqual({
      "GET /api/sessions": true,
    });
    expect(
      fixtures.routeInventory.routes
        .filter((route) => route.name === "list_sessions")
        .map((route) => [route.methods[0], route.path, route.authRequired]),
    ).toEqual([["GET", "/api/sessions", true]]);
    expect(
      await app.inject({
        method: "POST",
        url: "/api/sessions/sess-1/rename",
        payload: { title: "not this phase" },
      }),
    ).toMatchObject({ statusCode: 404 });

    await app.close();
  });

  it("rejects targeted ID requests above the per-request bound", async () => {
    let captured: string[] | undefined;
    const app = createApp({
      config,
      sessionSnapshotRoutes: {
        snapshotService: {
          listSessions(query) {
            captured = query.session_ids;
            return {
              sessions: [],
              sessionList: [],
              total: 0,
              cursor: null,
              nextCursor: null,
              hasMore: false,
            };
          },
        },
      },
    });
    const query = Array.from({ length: 250 }, (_, index) => `session_id=session-${index}`)
      .join("&");

    const response = await app.inject({ method: "GET", url: `/api/sessions?${query}` });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      detail: `session_id must contain at most ${SESSION_SNAPSHOT_MAX_TARGET_IDS} values`,
    });
    expect(captured).toBeUndefined();
    await app.close();
  });

  it("keeps a 10,000-session limit=0 response within the row and byte budgets", async () => {
    const { app, registry } = createHarness(() => 1_700_000_000_000);
    const connectionId = registerNode(registry, "node-a");
    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      {
        type: "sessions_update",
        sessions: Array.from({ length: 10_000 }, (_, index) => ({
          agentSessionId: `session-${String(index).padStart(5, "0")}`,
          status: "completed",
          prompt: "bounded-regression-payload",
        })),
      },
    );

    const response = await app.inject({ method: "GET", url: "/api/sessions?limit=0" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.sessions).toHaveLength(SESSION_SNAPSHOT_MAX_LIMIT);
    expect(body.sessionList).toHaveLength(SESSION_SNAPSHOT_MAX_LIMIT);
    expect(body).toMatchObject({
      total: 10_000,
      cursor: String(SESSION_SNAPSHOT_MAX_LIMIT),
      nextCursor: String(SESSION_SNAPSHOT_MAX_LIMIT),
      hasMore: true,
    });
    expect(Buffer.byteLength(response.body, "utf8")).toBeLessThan(5 * 1024 * 1024);

    await app.close();
  });

  it("summarizes prompt and metadata only for list responses while preserving one-session detail", async () => {
    const { app, registry } = createHarness(() => 1_700_000_000_000);
    const connectionId = registerNode(registry, "node-a");
    const prompt = "p".repeat(260);
    const metadata = [
      { type: "caller_info", value: { source: "browser", display_name: "First" } },
      { type: "git_commit", value: "first-commit" },
      { type: "caller_info", value: { source: "browser", display_name: "Latest" } },
      { type: "git_commit", value: "latest-commit" },
    ];
    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      {
        type: "session_updated",
        agentSessionId: "sess-detail",
        status: "completed",
        prompt,
        metadata,
      },
    );

    const listResponse = await app.inject({ method: "GET", url: "/api/sessions" });
    const listBody = listResponse.json();

    expect(listResponse.statusCode).toBe(200);
    expect(listBody.sessionList).toEqual(listBody.sessions);
    expect(listBody.sessions[0]).toMatchObject({
      prompt: "p".repeat(200),
      metadataCount: 4,
      metadata: [
        { type: "caller_info", value: { source: "browser", display_name: "Latest" } },
        { type: "git_commit", value: "latest-commit" },
      ],
    });

    const detailResponse = await app.inject({
      method: "GET",
      url: "/api/sessions?session_id=sess-detail",
    });
    const detail = detailResponse.json().sessions[0];

    expect(detail.prompt).toBe(prompt);
    expect(detail.metadata).toEqual(metadata);
    expect(detail.metadataCount).toBeUndefined();
    await app.close();
  });

  it("leaves persistent instructions out of list and stream summaries but keeps them in one-session detail", async () => {
    const { app, registry, snapshotService } = createHarness(() => 1_700_000_000_000);
    const connectionId = registerNode(registry, "node-a");
    const metadata = [
      { type: "caller_info", value: { source: "browser" } },
      { type: "persistent_instructions", value: "긴 지속 지시 ".repeat(1_000) },
    ];
    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      {
        type: "sessions_update",
        sessions: Array.from({ length: 50 }, (_, index) => ({
          agentSessionId: `persistent-${String(index).padStart(2, "0")}`,
          status: "running",
          prompt: "p".repeat(200),
          metadata,
        })),
      },
    );

    const list = (await app.inject({ method: "GET", url: "/api/sessions" })).json();
    const stream = await snapshotService.loadSessionStreamSnapshot();

    expect(list.sessions).toHaveLength(50);
    for (const sessions of [list.sessions, list.sessionList, stream.sessions]) {
      expect(sessions[0]).toMatchObject({ metadata: [metadata[0]], metadataCount: 2 });
      expect(JSON.stringify(sessions)).not.toContain("persistent_instructions");
    }
    expect(Buffer.byteLength(JSON.stringify(stream), "utf8")).toBeLessThan(100 * 1024);

    const detail = (await app.inject({ method: "GET", url: "/api/sessions?session_id=persistent-00" })).json();
    expect(detail.sessions[0].metadata).toEqual(metadata);
    await app.close();
  });

  it("omits the duplicated legacy sessionList only when omitLegacySessionList is requested", async () => {
    const { app, registry } = createHarness(() => 1_700_000_000_000);
    const connectionId = registerNode(registry, "node-a");
    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      { type: "sessions_update", sessions: [{ agentSessionId: "sess-1", status: "running" }] },
    );

    const legacy = (await app.inject({ method: "GET", url: "/api/sessions" })).json();
    const lean = (await app.inject({
      method: "GET",
      url: "/api/sessions?omitLegacySessionList=true",
    })).json();

    expect(legacy.sessionList).toEqual(legacy.sessions);
    expect(lean).not.toHaveProperty("sessionList");
    expect(lean).toMatchObject({ sessions: legacy.sessions, total: 1, hasMore: false });
    await app.close();
  });

  it("projects cached node sessions with Python-compatible list shape", async () => {
    const { app, registry } = createHarness(() => 1_700_000_000_000);
    const connectionId = registerNode(registry, "node-a");

    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      {
        type: "session_updated",
        agentSessionId: "sess-a",
        title: "Alpha",
        folderId: "folder-a",
        folderName: "검색 폴더",
        session_type: "agent",
        status: "running",
        last_event_id: 11,
      },
    );

    const response = await app.inject({ method: "GET", url: "/api/sessions" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body).toMatchObject({
      total: 1,
      cursor: null,
      nextCursor: null,
      hasMore: false,
    });
    expect(body.sessions).toHaveLength(1);
    expect(body.sessionList).toEqual(body.sessions);
    expect(body.sessions[0]).toMatchObject({
      agent_session_id: "sess-a",
      agentSessionId: "sess-a",
      nodeId: "node-a",
      title: "Alpha",
      folderId: "folder-a",
      folderName: "검색 폴더",
      session_type: "agent",
      status: "running",
      last_event_id: 11,
      connected: true,
      fresh: true,
    });
    const byFolderName = (
      await app.inject({
        method: "GET",
        url: `/api/sessions?search=${encodeURIComponent("검색 폴더")}`,
      })
    ).json();
    expect(byFolderName.sessions.map(
      (session: Record<string, unknown>) => session.agentSessionId,
    )).toEqual(["sess-a"]);

    registry.disconnectNode("node-a", { connectionId, reason: "test_disconnect" });
    const disconnected = (await app.inject({ method: "GET", url: "/api/sessions" })).json();
    expect(disconnected.sessions[0]).toMatchObject({
      agent_session_id: "sess-a",
      connected: false,
      fresh: false,
    });

    await app.close();
  });

  it("sorts, paginates, and applies folder/type/feed-only filters deterministically", async () => {
    let nowMs = 1_000;
    const { app, registry } = createHarness(() => nowMs);
    const connectionId = registerNode(registry, "node-a");

    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      {
        type: "session_updated",
        agentSessionId: "sess-b",
        folder_id: "folder-a",
        session_type: "llm",
        status: "running",
      },
    );
    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      {
        type: "session_updated",
        agentSessionId: "sess-a",
        folder_id: "folder-a",
        session_type: "agent",
        status: "running",
      },
    );
    nowMs = 2_000;
    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      {
        type: "session_updated",
        agentSessionId: "sess-c",
        folder_id: "folder-b",
        session_type: "agent",
        status: "running",
      },
    );

    const firstPage = (
      await app.inject({ method: "GET", url: "/api/sessions?limit=2" })
    ).json();
    expect(
      firstPage.sessions.map(
        (session: Record<string, unknown>) => session.agent_session_id,
      ),
    ).toEqual(["sess-c", "sess-a"]);
    expect(firstPage).toMatchObject({
      total: 3,
      cursor: "2",
      nextCursor: "2",
      hasMore: true,
    });

    const secondPage = (
      await app.inject({ method: "GET", url: "/api/sessions?cursor=2&limit=2" })
    ).json();
    expect(
      secondPage.sessions.map(
        (session: Record<string, unknown>) => session.agent_session_id,
      ),
    ).toEqual(["sess-b"]);
    expect(secondPage).toMatchObject({
      total: 3,
      cursor: null,
      nextCursor: null,
      hasMore: false,
    });

    const filtered = (
      await app.inject({
        method: "GET",
        url: "/api/sessions?folderId=folder-a&session_type=agent&feed_only=true",
      })
    ).json();
    expect(
      filtered.sessions.map(
        (session: Record<string, unknown>) => session.agentSessionId,
      ),
    ).toEqual(["sess-a"]);
    expect(filtered).toMatchObject({
      total: 1,
      cursor: null,
      nextCursor: null,
      hasMore: false,
    });

    const unbounded = (
      await app.inject({ method: "GET", url: "/api/sessions?limit=0" })
    ).json();
    expect(
      unbounded.sessions.map(
        (session: Record<string, unknown>) => session.agent_session_id,
      ),
    ).toEqual(["sess-c", "sess-a", "sess-b"]);
    expect(unbounded).toMatchObject({
      total: 3,
      cursor: null,
      nextCursor: null,
      hasMore: false,
    });

    const targeted = (
      await app.inject({
        method: "GET",
        url: "/api/sessions?session_id=sess-b&session_id=sess-c",
      })
    ).json();
    expect(
      targeted.sessions.map(
        (session: Record<string, unknown>) => session.agent_session_id,
      ),
    ).toEqual(["sess-c", "sess-b"]);
    expect(targeted).toMatchObject({
      total: 2,
      cursor: null,
      nextCursor: null,
      hasMore: false,
    });

    await app.close();
  });

  it("uses session id, not raw update time, to break equal feed-activity ties", async () => {
    let nowMs = 1_000;
    const { app, registry } = createHarness(() => nowMs);
    const connectionId = registerNode(registry, "node-a");
    const lastMessage = {
      type: "assistant_message",
      preview: "same activity",
      timestamp: "2026-09-06T12:00:00.000Z",
    };
    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      {
        type: "session_updated",
        agentSessionId: "sess-z",
        session_type: "agent",
        last_message: lastMessage,
      },
    );
    nowMs = 2_000;
    registry.receiveNodeMessage(
      { nodeId: "node-a", connectionId },
      {
        type: "session_updated",
        agentSessionId: "sess-a",
        session_type: "agent",
        last_message: lastMessage,
      },
    );

    const response = await app.inject({
      method: "GET",
      url: "/api/sessions?feed_only=true",
    });

    expect(response.json().sessions.map(
      (session: Record<string, unknown>) => session.agentSessionId,
    )).toEqual(["sess-z", "sess-a"]);
    await app.close();
  });

  it("parses feed_display and keeps its REST page summary separate from sessionList", async () => {
    let captured: Record<string, unknown> | undefined;
    const app = createApp({
      config,
      sessionSnapshotRoutes: {
        snapshotService: {
          listSessions(query) {
            captured = query;
            return {
              sessions: [],
              sessionList: [],
              total: 411,
              cursor: "30",
              nextCursor: "30",
              hasMore: true,
            };
          },
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/sessions?feed_display=true&limit=30&cursor=30",
    });

    expect(response.statusCode).toBe(200);
    expect(captured).toMatchObject({ feed_display: true, limit: 30, cursor: "30" });
    await app.close();
  });

  it("filters and orders feed_display cache rows and omits sessionList", async () => {
    const { app, registry } = createHarness();
    const connectionId = registerNode(registry, "node-a");
    const rows = [
      ["running-old", "running", "not_required", "2026-09-01T00:00:00.000Z", "claude"],
      ["running-new", "running", "not_required", "2026-09-02T00:00:00.000Z", "claude"],
      ["review-newest", "completed", "needs_review", "2026-09-03T00:00:00.000Z", "claude"],
      ["review-finished", "completed", "acknowledged", "2026-09-04T00:00:00.000Z", "claude"],
      ["llm-running", "running", "not_required", "2026-09-05T00:00:00.000Z", "llm"],
    ] as const;
    for (const [agentSessionId, status, reviewState, timestamp, sessionType] of rows) {
      registry.receiveNodeMessage(
        { nodeId: "node-a", connectionId },
        {
          type: "session_updated",
          agentSessionId,
          status,
          review_state: reviewState,
          session_type: sessionType,
          last_message: { type: "assistant_message", preview: "activity", timestamp },
        },
        { committedIngress: true },
      );
    }

    const first = (await app.inject({
      method: "GET",
      url: "/api/sessions?feed_display=true&limit=2",
    })).json();
    expect(first.sessions.map((session: Record<string, unknown>) => session.agentSessionId))
      .toEqual(["running-new", "running-old"]);
    expect(first).toMatchObject({ total: 3, nextCursor: "2", hasMore: true });
    expect(first).not.toHaveProperty("sessionList");

    const last = (await app.inject({
      method: "GET",
      url: "/api/sessions?feed_display=true&limit=2&cursor=2",
    })).json();
    expect(last.sessions.map((session: Record<string, unknown>) => session.agentSessionId))
      .toEqual(["review-newest"]);
    expect(last).toMatchObject({ total: 3, nextCursor: null, hasMore: false });
    expect(last).not.toHaveProperty("sessionList");
    await app.close();
  });

  it("forwards metadata search, node, status, backend, and date filters as one snapshot query", async () => {
    let captured: Record<string, unknown> | undefined;
    const app = createApp({
      config,
      sessionSnapshotRoutes: {
        snapshotService: {
          listSessions(query) {
            captured = query;
            return {
              sessions: [],
              sessionList: [],
              total: 0,
              cursor: null,
              nextCursor: null,
              hasMore: false,
            };
          },
        },
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/sessions?search=%20Alpha%20&node_id=node-a&status=running,waiting"
        + "&backend=codex,claude&updated_after=2026-08-01T00%3A00%3A00.000Z",
    });

    expect(response.statusCode).toBe(200);
    expect(captured).toMatchObject({
      search: "Alpha",
      node_id: "node-a",
      status: ["running", "waiting"],
      backend: ["codex", "claude"],
      updated_after: "2026-08-01T00:00:00.000Z",
    });
    expect((await app.inject({
      method: "GET",
      url: "/api/sessions?updated_after=not-a-date",
    })).statusCode).toBe(422);
    await app.close();
  });

  it("matches cached session metadata across title, folder id, and node id", async () => {
    const { app, registry } = createHarness(() => 1_700_000_000_000);
    const nodeAConnectionId = registerNode(registry, "node-alpha");
    const nodeBConnectionId = registerNode(registry, "node-beta");
    registry.receiveNodeMessage(
      { nodeId: "node-alpha", connectionId: nodeAConnectionId },
      {
        type: "session_updated",
        agentSessionId: "sess-title",
        title: "Release Alpha",
        folderId: "folder-red",
        status: "running",
      },
    );
    registry.receiveNodeMessage(
      { nodeId: "node-beta", connectionId: nodeBConnectionId },
      {
        type: "session_updated",
        agentSessionId: "sess-folder",
        title: "Unrelated",
        folderId: "folder-alpha",
        status: "waiting",
      },
    );

    const titles = (
      await app.inject({ method: "GET", url: "/api/sessions?search=release" })
    ).json();
    expect(titles.sessions.map(
      (session: Record<string, unknown>) => session.agentSessionId,
    )).toEqual(["sess-title"]);

    const folders = (
      await app.inject({ method: "GET", url: "/api/sessions?search=folder-alpha" })
    ).json();
    expect(folders.sessions.map(
      (session: Record<string, unknown>) => session.agentSessionId,
    )).toEqual(["sess-folder"]);

    const nodes = (
      await app.inject({ method: "GET", url: "/api/sessions?search=node-alpha" })
    ).json();
    expect(nodes.sessions.map(
      (session: Record<string, unknown>) => session.agentSessionId,
    )).toEqual(["sess-title"]);

    await app.close();
  });
});

function createHarness(nowMs: () => number = () => Date.now()) {
  const registry = new InMemoryNodeRegistry({ nowMs });
  const snapshotService = new SessionSnapshotService({ registry });
  const app = createApp({
    config,
    sessionSnapshotRoutes: { snapshotService },
  });
  return { app, registry, snapshotService };
}

function registerNode(registry: InMemoryNodeRegistry, nodeId: string): string {
  registry.registerNode({
    type: "node_register",
    node_id: nodeId,
    host: "127.0.0.1",
    port: 4105,
    agents: [],
  });
  const node = registry.getConnectedNode(nodeId);
  if (node === undefined) {
    throw new Error(`node did not register: ${nodeId}`);
  }
  return node.connectionId;
}
