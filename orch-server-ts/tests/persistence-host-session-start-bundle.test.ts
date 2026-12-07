import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerPersistenceHostRoutes } from "../src/control_plane/persistence_host_routes.js";
import type { PersistenceHostRepositories } from "../src/control_plane/persistence_host_runtime.js";
import {
  createSessionStartSources,
  SessionReadCompositeRepository,
} from "../src/control_plane/repositories/session_read_composite.js";

const token = "service-token";
const apps: ReturnType<typeof Fastify>[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const folderRows = [
  {
    id: "folder-a", name: "Folder A", sort_order: "1", settings: { folderPrompt: "Guide" },
    parent_folder_id: null, project_page_id: null, archived: false, status: "open", version: "2",
    created_at: new Date("2026-01-01T00:00:00.000Z"),
  },
  {
    id: "folder-old", name: "Old", sort_order: "2", settings: null,
    parent_folder_id: "folder-a", project_page_id: null, archived: true, status: "open", version: "1",
    created_at: null,
  },
];
const cardMeta = {
  id: "card-1", title: "Card", status: "running", folder_id: "folder-a",
  assignee_kind: "session", assignee_session_id: "session-1", assignee_agent_id: null,
};

function fakeSql() {
  const queries: string[] = [];
  const sql = (strings: TemplateStringsArray) => {
    const text = strings.join("?").replace(/\s+/g, " ");
    queries.push(text);
    if (text.includes("FROM sessions WHERE folder_id IS NOT NULL")) {
      return Promise.resolve([{ folder_id: "folder-a", count: 4 }, { folder_id: "folder-old", count: 1 }]);
    }
    if (text.includes("WITH assigned AS")) {
      return Promise.resolve([{
        id: "card-1", title: "Card", status: "running", total: 1, has_items: true,
        latest_comment_at: new Date("2026-01-02T00:00:00.000Z"), latest_report_at: null,
      }]);
    }
    if (text.includes("FROM folders")) return Promise.resolve(folderRows);
    if (text.includes("FROM cards WHERE id=")) return Promise.resolve([cardMeta]);
    throw new Error(`unexpected query: ${text}`);
  };
  return { sql, queries };
}

function harness(session: Record<string, unknown>) {
  const sessions = {
    getSession: vi.fn(async () => session),
    listRunningSessionsSummary: vi.fn(async () => ({ sessions: [{ session_id: "other" }], total: 1 })),
    listSessionsSummary: vi.fn(async () => ({ sessions: [{ session_id: "session-1" }], total: 4 })),
  };
  const { sql, queries } = fakeSql();
  const repositories = {
    sessionReadComposites: new SessionReadCompositeRepository(
      sessions as never, {} as never, {} as never, createSessionStartSources(sql as never),
    ),
  } as unknown as PersistenceHostRepositories;
  const app = Fastify();
  apps.push(app);
  registerPersistenceHostRoutes(app, {
    repositoryProvider: async () => repositories,
    authBearerToken: token,
    nodeCredentials: null,
  });
  const read = () => app.inject({
    method: "POST",
    url: "/api/session-data/host/session_start_bundle",
    headers: { authorization: `Bearer ${token}` },
    payload: { args: ["session-1", 15] },
  });
  return { sessions, queries, read };
}

describe("session-data host session_start_bundle", () => {
  it("returns every session-start source in one call", async () => {
    const session = {
      session_id: "session-1", folder_id: "folder-a", card_id: "card-1", predecessor_session_id: null,
    };
    const { sessions, read } = harness(session);

    const response = await read();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      resumeContext: {
        session,
        folderSessions: { sessions: [{ session_id: "session-1" }], total: 4 },
        runningSessions: { sessions: [{ session_id: "other" }], total: 1 },
        predecessor: null,
      },
      folders: [
        {
          id: "folder-a", name: "Folder A", sort_order: 1, settings: { folderPrompt: "Guide" },
          parent_folder_id: null, project_page_id: null, archived: false, status: "open", version: 2,
          created_at: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "folder-old", name: "Old", sort_order: 2, settings: {},
          parent_folder_id: "folder-a", project_page_id: null, archived: true, status: "open", version: 1,
        },
      ],
      folderSessionCounts: { "folder-a": 4, "folder-old": 1 },
      cardRoleMeta: cardMeta,
      assignedCardContext: {
        capturedAt: expect.any(String),
        total: 1,
        omitted: 0,
        cards: [{
          id: "card-1", title: "Card", status: "running", hasItems: true,
          latestCommentAt: "2026-01-02T00:00:00.000Z", latestReportAt: null,
        }],
      },
    });
    expect(sessions.listRunningSessionsSummary).toHaveBeenCalledWith({
      limit: 200, excludeSessionId: "session-1",
    });
    expect(sessions.listSessionsSummary).toHaveBeenCalledWith({
      limit: 15, offset: 0, folderId: "folder-a",
    });
  });

  it("skips the card role query for a session without a card", async () => {
    const { queries, read } = harness({
      session_id: "session-1", folder_id: null, card_id: null, predecessor_session_id: null,
    });

    const response = await read();

    expect(response.json().cardRoleMeta).toBeNull();
    expect(queries.some((query) => query.includes("FROM cards WHERE id="))).toBe(false);
  });
});
