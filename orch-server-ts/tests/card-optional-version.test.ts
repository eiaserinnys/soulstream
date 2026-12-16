import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardExecutionService } from "../src/cards/card_execution_service.js";
import { executeCardOperation } from "../src/cards/card_operations.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

const card = {
  id: "card-1", number: 7, folder_id: "folder-a", title: "latest title", request: "request",
  brief: "", items: [], status: "todo", version: 5, archived: false, attachments: [], attachment_refs: [],
};
const user = { actorKind: "user" as const, actorSessionId: null, actorUserId: "user@example.test" };

const mutationResult = {
  snapshot: { folder: { id: "folder-a" }, card },
  operation: null,
  idempotent: false,
};

function fakeSql() {
  const sql: any = (strings: TemplateStringsArray) => {
    const query = strings.join("?").replace(/\s+/g, " ").trim();
    if (query.startsWith("SELECT * FROM cards WHERE id=")
      || query.startsWith("SELECT * FROM cards CROSS JOIN LATERAL")
      || query.startsWith("SELECT id,folder_id,assignee_session_id,node_id,created_by_user_id FROM cards")) return Promise.resolve([card]);
    if (query.startsWith("INSERT INTO card_execution_requests")) return Promise.resolve([{ id: "request-1" }]);
    return Promise.resolve([]);
  };
  sql.json = (value: unknown) => value;
  sql.array = (value: unknown) => value;
  sql.unsafe = () => Promise.resolve([]);
  sql.begin = async (run: (tx: unknown) => Promise<unknown>) => run(sql);
  return sql;
}

function createApp(service: object, executor?: object) {
  const app = Fastify();
  apps.push(app);
  registerCardRoutes(app, {
    provider: { listFolders: async () => [{ id: "folder-a" }] },
    accessProvider: { resolveAccess: async () => ({ restricted: false, allowedFolderIds: [] }) },
    cardServiceProvider: async () => service,
    ...(executor ? { cardExecutionServiceProvider: async () => executor } : {}),
    resolveDashboardUserId: async () => "user@example.test",
  } as unknown as FolderRouteOptions);
  return app;
}

const versionless = [
  ["PATCH", "/api/cards/card-1", { title: "next" }, "patchCard"],
  ["POST", "/api/cards/card-1/status", { status: "queued" }, "setCardStatus"],
  ["POST", "/api/cards/card-1/move", { folderId: "folder-a" }, "moveCard"],
] as const;

describe("optional card version", () => {
  it.each(versionless)("accepts %s %s without expectedVersion", async (method, url, body, serviceMethod) => {
    const handler = vi.fn(async () => mutationResult);
    const app = createApp({ getCard: async () => ({ card, sessions: [] }), [serviceMethod]: handler });

    const response = await app.inject({ method, url, payload: { ...body, idempotencyKey: "key" } });

    expect(response.statusCode).toBe(200);
    expect(handler).toHaveBeenCalledWith(expect.not.objectContaining({ expectedVersion: expect.anything() }));
  });

  it("accepts execute without expectedVersion and reserves against the locked row", async () => {
    const executor = new CardExecutionService({
      sql: fakeSql(),
      cards: {} as never,
      validate: async () => ({ nodeId: "node-a", agentId: "agent-a", modelPreset: null }),
      launch: async () => undefined,
      ensure: async () => ({ state: "started", execution: { registrationId: "r", executionCommandId: "c" } }),
    });

    await expect(executor.reserveTx(fakeSql(), { ...user, cardId: "card-1", idempotencyKey: "key" }))
      .resolves.toMatchObject({ id: "request-1" });
    await expect(executor.reserveTx(fakeSql(), { ...user, cardId: "card-1", idempotencyKey: "key", expectedVersion: 4 }))
      .rejects.toMatchObject({ name: "CardVersionConflict" });
  });

  it("passes execute without expectedVersion through the route", async () => {
    const execute = vi.fn(async () => ({ card, execution: { requestId: "r", sessionId: "s", state: "started" } }));
    const app = createApp({ getCard: async () => ({ card }) }, { execute, observe: execute });

    const response = await app.inject({ method: "POST", url: "/api/cards/card-1/execute", payload: { idempotencyKey: "key" } });

    expect(response.statusCode).toBe(200);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-1", idempotencyKey: "key" }));
  });

  it.each([
    ["PATCH", "/api/cards/card-1", { title: "stale" }],
    ["POST", "/api/cards/card-1/status", { status: "queued" }],
    ["POST", "/api/cards/card-1/move", { folderId: "folder-a" }],
  ] as const)("still rejects a stale expectedVersion on %s %s with the current card", async (method, url, body) => {
    const app = createApp(new CardControlPlaneService(fakeSql(), { appendEventTx: async () => 0 }));

    const response = await app.inject({ method, url, payload: { ...body, expectedVersion: 4, idempotencyKey: "key" } });

    expect(response.statusCode).toBe(409);
    expect(response.json().currentCard).toMatchObject({ id: "card-1", version: 5 });
  });

  it("keeps expectedVersion required for queue reorder", async () => {
    const reorderQueue = vi.fn();
    const app = createApp({ getCard: async () => ({ card, sessions: [] }), reorderQueue });

    const response = await app.inject({ method: "POST", url: "/api/cards/card-1/queue-position", payload: { afterCardId: null, idempotencyKey: "key" } });

    expect(response.statusCode).toBe(400);
    expect(reorderQueue).not.toHaveBeenCalled();
  });

  it("requires expectedVersion when a user replaces the card items", async () => {
    const setCardItems = vi.fn(async () => mutationResult);

    await expect(executeCardOperation({ setCardItems } as never, "set_card_items", { items: [{ title: "one" }], idempotencyKey: "key" }, "card-1", user))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(setCardItems).not.toHaveBeenCalled();

    await executeCardOperation({ setCardItems } as never, "set_card_items", { items: [{ title: "one" }], idempotencyKey: "key", expectedVersion: 5 }, "card-1", user);
    expect(setCardItems).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 5 }));

    await executeCardOperation({ setCardItems } as never, "set_card_items", { items: [{ title: "one" }], idempotencyKey: "key" }, "card-1",
      { actorKind: "agent", actorSessionId: "session-a" });
    expect(setCardItems).toHaveBeenCalledTimes(2);
  });
});
