import { FolderControlPlaneService } from "../src/folders/folder_control_plane_service.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { grantMoveFixtureAccess } from "./helpers/move_access_fixture.js";
import { createLiveDbSqlResolver, type LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { SessionFolderMoveRepository } from "../src/session/session_folder_move_repository.js";
import { onTestFinished, describe, expect, it, vi } from "vitest";
import { SessionFolderMoveService } from "../src/session/session_folder_move_service.js";

describe("session folder move", () => {
  it("moves the session tree and emits folder and card notifications after commit", async () => {
    const commit = vi.fn(async () => ({ cards: [{ cardId: "card", sourceFolderId: "a", folderId: "b" }], folderIds: ["a", "b"] }));
    const onCardsMoveCommitted = vi.fn(async () => {});
    const onFoldersMoveCommitted = vi.fn(async () => {});
    const service = new SessionFolderMoveService({ repository: {
      listSessionMoveTree: async () => ["root", "child"],
      areSessionAssignmentsInFolder: async () => false,
      commitSessionMove: commit,
    }, onCardsMoveCommitted, onFoldersMoveCommitted });
    await expect(service.moveSessionsToFolder(["root"], "b")).resolves.toEqual({ count: 2, sessionIds: ["root", "child"], didCommit: true });
    expect(commit).toHaveBeenCalledWith({ sessionId: "root", sessionIds: ["root", "child"], folderId: "b" });
    expect(onCardsMoveCommitted).toHaveBeenCalledOnce();
    expect(onFoldersMoveCommitted).toHaveBeenCalledWith(["a", "b"]);
  });

  it("does not write or notify when all assignments already match", async () => {
    const commit = vi.fn();
    const notify = vi.fn();
    const service = new SessionFolderMoveService({ repository: {
      listSessionMoveTree: async () => ["root"], areSessionAssignmentsInFolder: async () => true, commitSessionMove: commit,
    }, onFoldersMoveCommitted: notify });
    await expect(service.moveSessionsToFolder(["root"], "a")).resolves.toEqual({ count: 1, sessionIds: ["root"], didCommit: false });
    expect(commit).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});

it("keeps a session in place until its access loss is confirmed", async () => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const { sql } = db;
  await sql`INSERT INTO folders(id,name) VALUES ('source','Source'), ('target','Target')`;
  const person = await grantMoveFixtureAccess(sql, "source");
  await sql`INSERT INTO sessions(session_id,folder_id,node_id) VALUES ('root','source','local')`;
  const service = new SessionFolderMoveService({
    repository: new SessionFolderMoveRepository(createLiveDbSqlResolver({ sql: sql as unknown as LivePostgresSql })),
  });

  await expect(service.moveSessionsToFolder(["root"], "target")).rejects.toMatchObject({
    code: "ACCESS_LOSS", statusCode: 409, people: [person],
  });
  expect(await sql`SELECT folder_id FROM sessions WHERE session_id = 'root'`).toEqual([{ folder_id: "source" }]);
  await expect(service.moveSessionsToFolder(["root"], "target", undefined, undefined, true))
    .resolves.toMatchObject({ count: 1, didCommit: true });
  expect(await sql`SELECT folder_id FROM sessions WHERE session_id = 'root'`).toEqual([{ folder_id: "target" }]);
  const [audit] = await sql`SELECT reason FROM audit_entries WHERE action = 'session.move' AND item_id = 'root'`;
  expect(audit?.reason).toContain(person.userId);
}, 20_000);

it("places a new session in a denied folder while protecting moves of existing root sessions", async () => {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const { sql } = db;
  await sql`INSERT INTO folders(id,name) VALUES ('target','Target')`;
  const [user] = await sql`INSERT INTO users(email,display_name) VALUES ('root-reader@example.test','Root reader') RETURNING id`;
  const [role] = await sql`INSERT INTO roles(name) VALUES ('root reader') RETURNING id`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${user!.id})`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder_root',NULL,'view')`;
  await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,effect) VALUES (${role!.id},'folder','target','deny')`;
  await sql`INSERT INTO sessions(session_id,node_id) VALUES ('new-session','local'),('existing-root','local')`;
  const moves = new SessionFolderMoveService({
    repository: new SessionFolderMoveRepository(createLiveDbSqlResolver({ sql: sql as unknown as LivePostgresSql })),
  });
  const folders = new FolderControlPlaneService(createFolderContentSqlAdapter(sql as never));

  await expect(moves.moveSessionsToFolder(["existing-root"], "target")).rejects.toMatchObject({ code: "ACCESS_LOSS" });
  await folders.assignSessionToFolder("new-session", "target");

  expect(await sql`SELECT session_id, folder_id FROM sessions ORDER BY session_id`).toEqual([
    { session_id: "existing-root", folder_id: null },
    { session_id: "new-session", folder_id: "target" },
  ]);
}, 20_000);
