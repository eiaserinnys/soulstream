import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { createCardControlPlaneServiceProvider } from "../src/cards/card_control_plane_runtime.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";
import { InMemorySseReplayBroadcaster, type SessionStreamEvent } from "../src/sse/replay_broadcaster.js";

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

const longRequest = "r".repeat(260);

describe("card mutation SSE delta", () => {
  it("echoes clientMutationId and publishes one summarized card_updated without folder_updated", async () => {
    const h = createHarness();

    const response = await h.app.inject({
      method: "PATCH",
      url: "/api/cards/card-1",
      payload: { title: "renamed", expectedVersion: 3, idempotencyKey: "key-1", clientMutationId: "mutation-1" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ clientMutationId: "mutation-1" });
    expect(h.events()).toEqual([{
      type: "card_updated",
      cardId: "card-1",
      folderId: "folder-a",
      version: 4,
      clientMutationId: "mutation-1",
      actorKind: "user",
      changeScopes: ["summary", "detail"],
      card: expect.objectContaining({
        id: "card-1",
        folderId: "folder-a",
        title: "renamed",
        version: 4,
        request: longRequest.slice(0, 200),
        items: [{ id: 1, title: "item", display: expect.anything(), state: "done", confirmed: null }],
      }),
    }]);
    expect(h.events()[0]!.card).not.toHaveProperty("brief");
  });

  it("reads clientMutationId from the header for a card move and marks the old folder as removed", async () => {
    const h = createHarness();

    const response = await h.app.inject({
      method: "POST",
      url: "/api/cards/card-1/move",
      headers: { "x-client-mutation-id": "mutation-2" },
      payload: { folderId: "folder-b", expectedVersion: 3, idempotencyKey: "key-2" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ clientMutationId: "mutation-2" });
    expect(h.events()).toEqual([
      {
        type: "card_updated", cardId: "card-1", folderId: "folder-a", version: 4,
        clientMutationId: "mutation-2", actorKind: "user",
        changeScopes: ["deleted"], removedFromScope: true,
      },
      {
        type: "card_updated", cardId: "card-1", folderId: "folder-b", sourceFolderId: "folder-a", version: 4,
        clientMutationId: "mutation-2", actorKind: "user", changeScopes: ["summary", "detail"],
        card: expect.objectContaining({ folderId: "folder-b" }),
      },
    ]);
  });

  it("publishes folder_updated only when the folder header changed", async () => {
    const h = createHarness();
    const service = await h.serviceProvider();
    const port = (service as unknown as {
      broadcaster: { emitFolderUpdated(id: string, session: string | null, headerChanged: boolean): Promise<void> };
    }).broadcaster;

    await port.emitFolderUpdated("folder-a", null, false);
    expect(h.events()).toEqual([]);
    await port.emitFolderUpdated("folder-a", null, true);
    expect(h.events()).toEqual([{ type: "folder_updated", folderId: "folder-a" }]);
  });
});

function createHarness() {
  let card: Record<string, unknown> = {
    id: "card-1", number: 7, folder_id: "folder-a", title: "title", request: longRequest, brief: "handoff",
    items: [{ id: 1, title: "item", state: "done", result: "long result", confirmed: null }],
    status: "todo", version: 3, archived: false, position_key: "a0", queue_position_key: null,
    attachments: [], attachment_refs: [], assignee_kind: null, assignee_agent_id: null,
    assignee_session_id: null, assignee_user_id: null, node_id: null, model_preset: null, now: null,
  };
  const sql: any = (strings: TemplateStringsArray | Record<string, unknown>, ...values: unknown[]) => {
    if (!Array.isArray(strings)) return { fields: strings };
    const query = strings.join("?").replace(/\s+/g, " ").trim();
    if (query.startsWith("UPDATE cards SET folder_id=")) {
      card = { ...card, folder_id: values[0], version: Number(card.version) + 1 };
      return Promise.resolve([]);
    }
    if (query.startsWith("UPDATE cards SET")) {
      const { fields } = values[0] as { fields: Record<string, unknown> };
      card = { ...card, ...fields, version: Number(card.version) + 1 };
      return Promise.resolve([]);
    }
    if (query.startsWith("SELECT * FROM cards WHERE id=")
      || query.startsWith("SELECT * FROM cards CROSS JOIN LATERAL")
      || query.startsWith("SELECT id,folder_id,assignee_session_id,node_id,created_by_user_id FROM cards")) return Promise.resolve([{ ...card }]);
    if (query.startsWith("SELECT * FROM folders")) return Promise.resolve([{ id: values[0], version: 1 }]);
    if (query.startsWith("SELECT id FROM folders")) return Promise.resolve([{ id: values[0] }]);
    if (query.startsWith("INSERT INTO folder_operations")) {
      return Promise.resolve([{
        id: "operation-1", folder_id: "folder-a", target_kind: "card", target_id: "card-1",
        operation_type: "update_card", actor_kind: "user", actor_session_id: null, actor_event_id: null,
        payload_json: {}, reason: null,
      }]);
    }
    return Promise.resolve([]);
  };
  sql.json = (value: unknown) => value;
  sql.array = (value: unknown) => value;
  sql.unsafe = () => Promise.resolve([]);
  sql.begin = async (run: (tx: unknown) => Promise<unknown>) => run(sql);

  const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>({ instanceId: "instance" });
  const appended: SessionStreamEvent[] = [];
  const append = broadcaster.append.bind(broadcaster);
  broadcaster.append = (event) => { appended.push(event); return append(event); };
  const serviceProvider = createCardControlPlaneServiceProvider({
    sqlResolver: { resolveSql: async () => sql } as never,
    broadcaster,
    warn: () => {},
  });
  const app = Fastify();
  apps.push(app);
  registerCardRoutes(app, {
    provider: { listFolders: async () => [{ id: "folder-a" }, { id: "folder-b" }] },
    accessProvider: { resolveAccess: async () => ({ restricted: false, allowedFolderIds: [] }) },
    cardServiceProvider: serviceProvider,
    resolveDashboardUserId: async () => "user@example.test",
  } as unknown as FolderRouteOptions);
  return { app, serviceProvider, events: () => appended };
}
