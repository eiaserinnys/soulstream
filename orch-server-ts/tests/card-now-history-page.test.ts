import Fastify from "fastify";
import { expect, it } from "vitest";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardRepositoryRead } from "../src/cards/control_plane/card_repository_read.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import type { SqlClient } from "../src/cards/control_plane/card_types.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";

it("카드 상세의 최신 이력과 이전 페이지를 같은 출처에서 읽는다", async () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({
    id: String(index + 1).padStart(2, "0"), payload_json: { text: `기록 ${index + 1}`, turn: "agent" },
    created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
    cursor_time: `2026-01-01 00:00:${String(index).padStart(2, "0")}+00`, total: 25,
  }));
  const sql = (async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const query = parts.join("?");
    if (!query.includes("folder_operations")) return [];
    const cursor = values.find(value => typeof value === "string" && value.startsWith("2026-01-01 ")) as string | undefined;
    const limit = [...values].reverse().find(value => typeof value === "number") as number | undefined;
    return rows.filter(row => !cursor || row.cursor_time < cursor).slice().reverse().slice(0, limit ?? 20);
  }) as unknown as SqlClient;
  const history = new CardRepositoryRead(sql);
  const card = { id: "card-a", folder_id: "folder-a", status: "todo", items: [] };
  const empty = async () => [];
  const service = Object.create(CardControlPlaneService.prototype) as CardControlPlaneService;
  Object.assign(service, { repoSql: sql, repo: {
    getCard: async () => card, getCardAccessMeta: async () => card, projectCards: async () => [card],
    listReports: empty, listQuestions: empty, listComments: empty, listSessions: empty,
    listDescendantSessions: empty, listAllCardNotes: empty, listCardStatusHistory: empty,
    listCardNowHistory: history.listCardNowHistory.bind(history),
    listCardNowHistoryPage: (...args: unknown[]) => (history as any).listCardNowHistoryPage(...args),
  } });
  const app = Fastify();
  registerCardRoutes(app, { provider: { listFolders: () => [{ id: "folder-a" }] },
    accessProvider: { resolveAccess: () => ({ restricted: false, allowedFolderIds: [] }) },
    cardServiceProvider: async () => service } as unknown as FolderRouteOptions);
  try {
    const detail = await app.inject("/api/cards/card-a");
    expect(detail.statusCode).toBe(200);
    const body = detail.json();
    expect(body.nowHistory).toHaveLength(20);
    expect(body.nowHistoryTotal).toBe(25);
    expect(body.nowHistoryCursor).toEqual(expect.any(String));
    const page = await app.inject(`/api/cards/card-a/now-history?cursor=${encodeURIComponent(body.nowHistoryCursor)}`);
    expect(page.statusCode).toBe(200);
    expect(page.json()).toMatchObject({ items: rows.slice(0, 5).map(row => ({ id: row.id, text: row.payload_json.text })), nextCursor: null });
    expect((await app.inject("/api/cards/card-a/now-history?cursor=invalid!" )).statusCode).toBe(400);
  } finally { await app.close(); }
});
