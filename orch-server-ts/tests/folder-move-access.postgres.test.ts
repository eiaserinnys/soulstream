import Fastify, { type FastifyRequest } from "fastify";
import { it, expect } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { resolverFor } from "./sql_test_helpers.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createLiveDbCatalogRepository } from "../src/runtime/live_db_catalog_repository.js";
import { evaluateFolders, type Level } from "../src/board/folder_policy.js";
import { FlatFolderContentHost } from "../src/board/flat_folder_content_host.js";
import { registerBoardItemRoutes } from "../src/board/board_item_routes.js";
import { registerSessionCatalogRoutes } from "../src/session/session_catalog_routes.js";
import { SessionFolderMoveService } from "../src/session/session_folder_move_service.js";
import { SessionFolderMoveRepository } from "../src/session/session_folder_move_repository.js";
import { createSessionStreamEventFilter } from "../src/session/session_stream_event_filter.js";
import { boardHandlers } from "../src/mcp/board_handlers.js";

const folders = ["a", "b", "c"].map((id) => ({
  id,
  kind: "normal" as const, home_user_id: null, parent_folder_id: id === "b" ? "a" : null,
}));
function access(level: Level) {
  const policy = evaluateFolders(
    "u",
    folders,
    folders.map(({ id }) => ({
      resource_id: id,
      role_id: "r",
      level: id === "a" ? "manage" : id === "b" ? level : "edit",
    })),
  );
  return { restricted: true, policy, allowedFolderIds: policy.visible };
}

it("checks the whole move before writing and filters reference targets", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const [user] =
      await sql`INSERT INTO users(email) VALUES('u@example.test') RETURNING id`;
    await sql`INSERT INTO folders(id,name,parent_folder_id,created_by_user_id) VALUES
      ('a','A',null,${user!.id}),('b','B','a',${user!.id}),('c','C',null,${user!.id})`;
    await sql`INSERT INTO sessions(session_id,folder_id,caller_session_id,created_by_user_id) VALUES
      ('root','a',null,${user!.id}),('child','b','root',${user!.id})`;
    const sqlResolver = resolverFor(sql as unknown as LivePostgresSql);
    const sessions = new SessionFolderMoveService({
      repository: new SessionFolderMoveRepository(sqlResolver),
    });
    const db = createLiveDbCatalogRepository({
      sqlResolver,
      sessionMoves: sessions,
    });
    let current = access("none");
    const resolveAccess = async () => current;
    const filter = createSessionStreamEventFilter({
      accessProvider: { resolveAccess },
      repository: db.sessionResourceAccessRepository,
    });
    const visible = { folderId: "a", itemType: "session", itemId: "root" };
    const delta = {
      visible,
      sub: { folderId: "a", itemType: "subfolder", itemId: "b" },
      ref: { ...visible, itemId: "child", membershipKind: "reference" },
    };
    const event = {
      type: "catalog_updated",
      folders,
      sessions_delta: {},
      board_items_delta: delta,
    };
    const request = {} as FastifyRequest;
    expect((await filter(request, event))?.board_items_delta).toEqual({
      visible,
      sub: null,
      ref: null,
    });
    current = { ...current, restricted: false };
    expect((await filter(request, event))?.board_items_delta).toEqual(delta);
    const host = new FlatFolderContentHost(
      sqlResolver,
      {} as never,
      sessions,
      async () => {},
      async () => {},
    );
    registerSessionCatalogRoutes(app, {
      provider: db.sessionCatalogProvider,
      accessProvider: {
        resolveAccess,
        requireFolderAccess: async () => {},
        requireSessionAccess: async () => {},
      },
    });
    registerBoardItemRoutes(app, {
      host,
      accessProvider: { resolveAccess },
      provider: {
        listFolders: async () => folders,
        getBoardItemById: async () =>
          host.reads.getBoardItemById("session:root"),
      },
    } as never);
    const snapshot = async () =>
      await sql`SELECT
      (SELECT jsonb_agg(s ORDER BY session_id) FROM sessions s) sessions,
      (SELECT jsonb_agg(c ORDER BY id) FROM cards c) cards,
      (SELECT jsonb_agg(b ORDER BY id) FROM board_items b) items`;
    for (const path of ["batch", "board", "mcp"]) {
      const move = async () => {
        if (path === "mcp") {
          await boardHandlers.move_sessions_to_folder(
            {
              resolveSessionOwner: async () => ({
                ownerEmail: "u@example.test",
              }),
              board: {
                host,
                resolveMoveAccess: resolveAccess,
                catalogFolderProvider: { listFolders: async () => folders },
                broadcaster: { append: () => {} },
              },
              cards: { resolveAccess: () => ({ restricted: false }) },
              folders: {
                serviceProvider: async () => ({
                  getSessionAssignmentsByIds: async () => [],
                }),
              },
            } as never,
            { session_ids: ["root"], folder_id: "c" },
            { callerSessionId: "root" } as never,
          );
        } else {
          const response = await app.inject({
            method: "PATCH",
            url:
              path === "batch"
                ? "/api/sessions/folder"
                : "/api/board-items/session:root/folder",
            payload:
              path === "batch"
                ? { sessionIds: ["root"], folderId: "c" }
                : { folderId: "c", idempotencyKey: "move" },
          });
          if (response.statusCode !== 200) throw new Error(response.body);
        }
      };
      for (const kind of ["child", "card", "admin"]) {
        await sql`UPDATE sessions SET folder_id=CASE WHEN session_id='child' AND ${kind}='child' THEN 'b' ELSE 'a' END`;
        await sql`INSERT INTO cards(id,folder_id,position_key,title,assignee_kind,assignee_session_id,created_by_user_id)
          VALUES('card',${kind === "child" ? "a" : "b"},'a','Card','session','child',${user!.id})
          ON CONFLICT(id) DO UPDATE SET folder_id=excluded.folder_id`;
        current = access("view");
        const before = await snapshot();
        await expect(move()).rejects.toThrow("Folder access denied");
        expect(await snapshot()).toEqual(before);
        current =
          kind === "admin"
            ? { ...access("none"), restricted: false }
            : access("manage");
        await move();
        expect(
          await sql`SELECT folder_id FROM sessions UNION ALL SELECT folder_id FROM cards`,
        ).toEqual(Array(3).fill({ folder_id: "c" }));
      }
    }
  } finally {
    await app.close();
    await cleanup();
  }
}, 60000);
