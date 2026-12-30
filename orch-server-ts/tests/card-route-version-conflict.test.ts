import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

const card = {
  id: "card-1", number: 7, folder_id: "folder-a", title: "latest title", request: "r".repeat(260),
  brief: "handoff", items: [], status: "running", version: 5, archived: false,
  attachments: [], attachment_refs: [],
};

describe("card version conflict response", () => {
  it.each([
    ["PATCH", "/api/cards/card-1", { title: "stale", expectedVersion: 4, idempotencyKey: "key-1" }],
    ["POST", "/api/cards/card-1/execution-settings",
      { folderId: "folder-a", nodeId: null, agentId: null, modelPreset: null, expectedVersion: 4, idempotencyKey: "key-2" }],
  ] as const)("carries the latest card summary for %s %s", async (method, url, payload) => {
    const response = await createApp().inject({ method, url, payload });

    expect(response.statusCode).toBe(409);
    const body = response.json();
    const latest = expect.objectContaining({
      id: "card-1", title: "latest title", version: 5, request: "r".repeat(200),
    });
    expect(body).toEqual({
      detail: { error: { code: "CARD_VERSION_CONFLICT", message: expect.any(String), currentCard: latest } },
      currentCard: latest,
    });
    expect(body.currentCard).not.toHaveProperty("brief");
  });
});

function createApp() {
  const sql: any = (strings: TemplateStringsArray) => {
    const query = strings.join("?").replace(/\s+/g, " ").trim();
    if (query.startsWith("WITH target AS MATERIALIZED") && query.includes("AS open_rows")) {
      return Promise.resolve([{
        ...card,
        open_rows: {
          reports: [], questions: [], comments: [], sessions: [], descendants: [],
          detached: [], notes: [], history: [], status: [], activity: [],
        },
        open_related: { dependencies: [], settings: [], outgoing: [], incoming: [] },
        open_policy: null,
      }]);
    }
    return Promise.resolve(query.startsWith("SELECT * FROM cards WHERE id=")
      || query.startsWith("SELECT * FROM cards CROSS JOIN LATERAL")
      || query.startsWith("SELECT id,folder_id,assignee_session_id,node_id,created_by_user_id FROM cards") ? [card] : []);
  };
  sql.json = (value: unknown) => value;
  sql.array = (value: unknown) => value;
  sql.unsafe = () => Promise.resolve([]);
  sql.begin = async (run: (tx: unknown) => Promise<unknown>) => run(sql);
  const service = new CardControlPlaneService(sql, { appendEventTx: async () => 0 });
  const app = Fastify();
  apps.push(app);
  registerCardRoutes(app, {
    provider: { listFolders: async () => [{ id: "folder-a" }] },
    accessProvider: { resolveAccess: async () => ({ restricted: false, allowedFolderIds: [] }) },
    cardServiceProvider: async () => service,
    resolveDashboardUserId: async () => "user@example.test",
  } as unknown as FolderRouteOptions);
  return app;
}
