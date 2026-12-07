import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { registerCardRoutes } from "../src/cards/card_routes.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

const request = "가".repeat(260);
const item = {
  id: 1, title: "확인 항목", state: "done", result: "긴 결과".repeat(100), caveat: "못 본 것",
  evidence: [{ type: "link", url: "https://example.test/evidence", label: "증거" }],
  rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null,
  createdAt: "2026-12-01T00:00:00.000Z", reportedAt: "2026-12-01T00:00:00.000Z",
  verdict: { marks: [] },
};
const row = {
  id: "card-1", number: 7, folder_id: "folder-1", title: "카드", request, brief: "긴 인계".repeat(500),
  items: [item], status: "review", version: 3, queue_position_key: "a", archived: false,
  now: { text: "검수 대기", turn: "user", ask: null }, color: "slate", assignee_agent_id: "agent-a",
};

function createHarness() {
  const app = Fastify();
  apps.push(app);
  const service = {
    listCards: async () => [row],
    projectCards: async (cards: unknown[]) => cards,
    listCompletedCards: async () => ({ cards: [row], nextCursor: null }),
    listPagedCards: async () => ({ cards: [row], nextCursor: null }),
  };
  registerCardRoutes(app, {
    cardServiceProvider: async () => service,
    provider: { listFolders: async () => [{ id: "folder-1" }] },
    accessProvider: { resolveAccess: async () => ({ restricted: false }) },
  } as unknown as FolderRouteOptions);
  return app;
}

describe("GET /api/cards view=summary", () => {
  it.each(["includeCompleted=false", "status=done", "limit=10"])("lightens card rows for %s", async (query) => {
    const response = await createHarness().inject({ url: `/api/cards?${query}&view=summary` });
    const [card] = response.json().cards;

    expect(response.statusCode).toBe(200);
    expect(card).not.toHaveProperty("brief");
    expect(card.request).toBe(request.slice(0, 200));
    expect(card.items).toEqual([
      { id: 1, title: "확인 항목", display: "reported", state: "done", confirmed: null },
    ]);
    expect(card).toMatchObject({
      id: "card-1", number: 7, folderId: "folder-1", title: "카드", status: "review", version: 3,
      queuePositionKey: "a", archived: false, color: "slate", assigneeAgentId: "agent-a",
      now: { text: "검수 대기" },
    });
  });

  it("keeps the full rows when view is not given", async () => {
    const [card] = (await createHarness().inject({ url: "/api/cards?includeCompleted=false" })).json().cards;

    expect(card.brief).toBe(row.brief);
    expect(card.request).toBe(request);
    expect(card.items[0]).toMatchObject({ result: item.result, evidence: item.evidence, verdict: item.verdict });
  });
});
