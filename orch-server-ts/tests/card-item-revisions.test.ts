import Fastify from "fastify";
import { expect, it } from "vitest";
import { reportCardItem, setCardItems, type CardItem } from "../src/cards/card_item_rules.js";
import { projectCardAttachmentRows } from "../src/cards/card_attachment_projection.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import type { SqlClient } from "../src/cards/control_plane/card_types.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";

it("두 번 보고한 항목의 이전 판을 웹에 투영하고 MCP 출력에는 싣지 않는다", async () => {
  const at = "2026-01-01T00:00:00.000Z";
  const evidence = [{ type: "image" as const, label: "첫 증거", attachment_id: "asset-a" }];
  const card = { id: "card-a", folder_id: "folder-a", status: "todo", assignee_kind: "session", assignee_session_id: "session-a",
    request: "", attachments: [], items: setCardItems([], ["확인"], at).map(item => ({ ...item, evidence })),
    attachment_refs: [{ attachment_id: "asset-a" }] };
  const sql = Object.assign(async (parts: TemplateStringsArray) => parts.join("").includes("file_assets")
    ? [{ id: "asset-a", original_name: "one.png", mime_type: "image/png", byte_size: 10, width: 10, height: 10, duration_seconds: null, checksum_sha256: null, upload_status: "committed" }] : [],
    { json: (value: unknown) => value }) as unknown as SqlClient;
  const service = Object.create(CardControlPlaneService.prototype) as CardControlPlaneService;
  Object.assign(service, {
    mutateCard: async (_params: unknown, _operation: unknown, _payload: unknown, apply: (sql: SqlClient, row: typeof card, eventId: number) => Promise<void>) => apply(sql, card, 1),
    patch: async (_sql: unknown, row: typeof card, fields: object) => Object.assign(row, fields),
  });
  const actor = { cardId: "card-a", itemId: 1, actorKind: "agent" as const, actorSessionId: "session-a", state: "done" as const };
  await service.reportCardItem({ ...actor, result: "첫 결과", evidence });
  await service.reportCardItem({ ...actor, result: "다음 결과", evidence: [] });
  const refs = card.attachment_refs;
  expect(refs).toContainEqual({ attachment_id: "asset-a" });
  let repeated: CardItem[] = card.items;
  for (let index = 0; index < 7; index++) repeated = reportCardItem(repeated, 1, { state: "done", result: `결과 ${index}` }, at);
  expect(repeated[0]!.revisions?.map(revision => revision.rev)).toEqual([4, 5, 6, 7, 8]);
  const projected = (await projectCardAttachmentRows(sql, [card]))[0]!;
  const detail = { card: projected, reports: [], questions: [], comments: [], sessions: [], descendantSessions: [], notes: [], nowHistory: [], statusHistory: [] };
  const app = Fastify();
  registerCardRoutes(app, { provider: { listFolders: () => [{ id: "folder-a" }] },
    accessProvider: { resolveAccess: () => ({ restricted: false, allowedFolderIds: [] }) },
    cardServiceProvider: async () => ({ getCard: async () => detail }) } as unknown as FolderRouteOptions);
  try {
    const response = await app.inject("/api/cards/card-a");
    expect(response.statusCode).toBe(200);
    expect(response.json().card.items[0].revisions).toMatchObject([{ rev: 1, result: "첫 결과", evidence: [{ attachment_id: "asset-a", previewUrl: expect.any(String), descriptor: expect.any(Object) }] }]);
    const reader = new CardMcpReadService(sql);
    const fingerprints = Object.fromEntries(["card", "request", "brief", "attachments", "questions", "questions_history", "comments", "notes", "reports", "sessions", "now_history"].map(key => [key, "fingerprint"]));
    Object.assign(reader, { repository: {
      withCardSnapshot: async (_id: string, _allowed: unknown, run: (value: unknown) => unknown) => run({ sql, current: { card, attachmentRefs: refs, fingerprints, available: {} } }),
      readQuestionPage: async () => ({ kind: "items", items: [], next: null, truncated: false }),
    } });
    const mcp = await reader.getCard("card-a", {}, null) as any;
    expect(mcp.card.items[0]).not.toHaveProperty("revisions");
  } finally { await app.close(); }
});
