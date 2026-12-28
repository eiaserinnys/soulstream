import { it, expect } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { starViewer, changeProjectStar, projectStars, type StarViewer } from "../src/planner/person_stars.js";

it("copies once, serializes one person's edits and preserves hidden rows", async () => {
  const db = await openIsolatedPostgres({ max: 4 });
  const sql = db.sql as unknown as LivePostgresSql;
  try {
    await sql`INSERT INTO users(email,disabled) VALUES ('a@test',false),('b@test',false),('c@test',true)`;
    await sql`INSERT INTO pages(id,title,metadata)
      SELECT id,id,jsonb_build_object('starred',id<'p3') FROM unnest(ARRAY['p1','p2','p3','p4']) t(id)`;
    await sql`INSERT INTO folders(id,name,project_page_id) SELECT 'f'||id,id,id FROM pages WHERE id IN ('p1','p2','p3','p4')`;
    await sql`INSERT INTO planner_starred_page_order(page_id,position) VALUES ('p1',9),('p2',1)`;
    await sql`INSERT INTO pages(id,title,metadata) VALUES ('sys','System','{"starred":true}'),('arch','Archived','{"starred":true}')`;
    await sql`INSERT INTO folders(id,name,project_page_id,archived) VALUES ('llm','System','sys',false),('arch','Archived','arch',true)`;
    const viewer = (email: string) => starViewer(sql, email, null);
    expect(await viewer("a@test")).toBeUndefined();
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','test')
      ON CONFLICT(setting_key) DO UPDATE SET value=excluded.value`;
    const [a, b] = await Promise.all([viewer("a@test"), viewer("b@test")]);
    const list = async (v: StarViewer) =>
      (await projectStars(sql, v)).filter((r) => r.position !== null).map((r) => r.page_id);
    expect(await list(a!)).toEqual(["p2", "p1"]);
    expect(
      await sql`SELECT 1 FROM person_starred_folders s JOIN users u ON u.id=s.user_id WHERE email='c@test'`,
    ).toHaveLength(2);
    await Promise.all(["p3", "p4"].map((id) => changeProjectStar(sql, a!, id, { starred: true })));
    expect(await list(a!)).toHaveLength(4);
    await changeProjectStar(sql, a!, "p4", { beforePageId: "p2" });
    expect((await list(a!))[0]).toBe("p4");
    await changeProjectStar(sql, a!, "p2", { starred: false });
    expect(await list(b!)).toEqual(["p2", "p1"]);
    const restricted = { ...b!, visible: ["fp1"] };
    for (const [source, target] of [
      ["p2", "p1"],
      ["p1", "p2"],
    ] as const) {
      await expect(changeProjectStar(sql, restricted, source, { beforePageId: target })).rejects.toMatchObject({
        code: "PLANNER_STARRED_FOLDER_NOT_ACTIVE",
      });
    }
    expect(await list({ ...b!, visible: ["fp1"] })).toEqual(["p1"]);
    await sql`UPDATE folders SET archived=true WHERE id='fp1'`;
    expect(await list(b!)).toEqual(["p2"]);
    await sql`UPDATE folders SET archived=false WHERE id='fp1'`;
    expect(await list(b!)).toEqual(["p2", "p1"]);
    await sql`INSERT INTO users(email) VALUES ('late@test')`;
    expect(await list((await viewer("late@test"))!)).toEqual([]);
    await sql`UPDATE system_settings SET value='{"enabled":false}' WHERE setting_key='multi_user'`;
    expect(await viewer("a@test")).toBeUndefined();
    expect(await sql`SELECT page_id FROM planner_starred_page_order ORDER BY position`).toMatchObject([
      { page_id: "p2" },
      { page_id: "p1" },
    ]);
    await sql`UPDATE system_settings SET value='{"enabled":true}' WHERE setting_key='multi_user'`;
    expect(await list((await viewer("a@test"))!)).not.toContain("p2");
  } finally {
    await db.cleanup();
  }
}, 60000);

import Fastify from "fastify";
import { registerPageBrowserRoutes } from "../src/page/page_browser_routes.js";
import { PageRepository } from "../src/page/page_repository.js";
import { PageYjsService } from "../src/page/page_service.js";
import { PlannerRepository } from "../src/planner/planner_repository.js";
import { registerPlannerRoutes } from "../src/planner/planner_routes.js";
import { registerFolderRoutes } from "../src/folders/folder_routes.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { personalPageFlags, starEmail } from "../src/planner/person_stars.js";

it("projects personal stars across the HTTP routes without opening project pages", async () => {
  const db = await openIsolatedPostgres();
  const sql = db.sql as unknown as LivePostgresSql;
  const resolver = { resolveSql: async () => sql, close: async () => {} };
  const pages = new PageRepository(resolver);
  const planner = new PlannerRepository(resolver);
  const service = new PageYjsService({ repository: pages, starSql: sql });
  const app = Fastify();
  const updates: unknown[] = [];
  const onPageUpdated = (event: unknown) => {
    updates.push(event);
  };
  const resolveUser = async (req: { headers: Record<string, unknown> }) => {
    const person = req.headers.person;
    return person === "agent" || person === "service"
      ? null
      : { email: person === "oauth" ? "a@test" : String(person) };
  };
  let allowed = ["f1", "f2", "f3", "claude"];
  const resolveAccess = (req: { headers: Record<string, unknown> }) =>
    req.headers.person === "reader@test" ? { restricted: true, allowedFolderIds: allowed } : { restricted: false };
  const shared = { resolveUser, onPageUpdated, starSql: sql };
  registerPageBrowserRoutes(app, {
    ...shared,
    service,
    reads: pages,
    pageAccess: () => pages.pageAccess(),
    resolveAccess,
  });
  registerPlannerRoutes(app, { ...shared, resolveAccess, provider: planner, starredFolderOrder: planner });
  registerFolderRoutes(app, {
    nodeCredentials: null,
    provider: {
      listFolders: async () =>
        db.sql<
          { id: string; name: string; projectPageId: string }[]
        >`SELECT id,name,project_page_id AS "projectPageId" FROM folders`,
      listSessionAssignments: () => ({}),
      listProjectPageStates: async () =>
        db.sql<
          { pageId: string; version: number; starred: boolean }[]
        >`SELECT id AS "pageId",version,true AS starred FROM pages`,
    },
    accessProvider: { resolveAccess },
    personalStars: async (req, visible) => {
      const viewer = await starViewer(sql, starEmail(req, (await resolveUser(req))?.email ?? null), visible);
      return viewer && personalPageFlags(sql, viewer);
    },
    cardServiceProvider: async () =>
      new CardControlPlaneService(createFolderContentSqlAdapter(sql), { appendEventTx: async () => 0 }),
  });
  const get = async (url: string, person = "a@test") => {
    const res = await app.inject({ url, headers: { person } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };
  const patch = (id: string, person = "a@test", starred = true) =>
    app.inject({
      method: "PATCH",
      url: "/api/pages/" + id + "/starred",
      headers: { person },
      payload: { starred, expected_version: 99, idempotency_key: "req-" + id },
    });
  const url = "/api/planner/starred-folders";
  const move = (pageId: string, beforePageId: string | null, person = "a@test") =>
    app.inject({ method: "PATCH", url: url + "/order", headers: { person }, payload: { pageId, beforePageId } });
  try {
    await sql`INSERT INTO users(email) VALUES ('a@test'),('b@test'),('reader@test')`;
    const actor = { actorKind: "user" as const, actorUserId: "a@test" };
    for (const [id, title] of [
      ["p1", "Secret"],
      ["ordinary", "Article"],
    ] as const) {
      await service.createPage({
        page: { id, title, dailyDate: null },
        initialCommand:
          id === "p1"
            ? {
                type: "batch_operations",
                operations: [
                  {
                    op: "create_block",
                    tempId: "description",
                    parentId: null,
                    parentTempId: null,
                    afterBlockId: null,
                    afterTempId: null,
                    blockType: "paragraph",
                    text: "Private description",
                    properties: {},
                  },
                ],
              }
            : undefined,
        actor,
        idempotencyKey: "create_page:a:" + id,
      });
    }
    await sql`INSERT INTO pages(id,title) VALUES ('p2','Two'),('p3','Three'),('sys','System')`;
    await sql`INSERT INTO folders(id,name,project_page_id) VALUES ('f1','One','p1'),('f2','Two','p2'),('f3','Three','p3'),('claude','System','sys')`;
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','test')`;
    updates.length = 0;
    const answer = await patch("p1", "reader@test");
    expect(answer.json()).toEqual({
      page: {
        id: "p1",
        title: "One",
        version: 1,
        archived: false,
        daily_date: null,
        created_at: expect.any(String),
        updated_at: expect.any(String),
        metadata: { starred: true },
      },
      operation: { id: expect.any(String) },
      blocks: [],
      temp_id_mapping: {},
    });
    expect((await app.inject({ url: "/api/pages/p1", headers: { person: "reader@test" } })).statusCode).toBe(404);
    expect(updates).toEqual([{ pageId: "p1", version: 1 }]);
    expect((await patch("p2", "reader@test")).statusCode).toBe(200);
    allowed = ["f2"];
    expect((await get(url + "?limit=1", "reader@test")).items[0].page.id).toBe("p2");
    expect((await move("p1", "p2", "reader@test")).statusCode).toBe(409);
    expect((await move("p2", "p1", "reader@test")).statusCode).toBe(409);
    expect((await patch("p1", "reader@test")).statusCode).toBe(404);
    expect((await get("/api/folders", "reader@test")).folders.map((f: { id: string }) => f.id)).not.toContain(
      "f1",
    );
    allowed = ["f1", "f2"];
    expect((await get("/api/folders/f1", "reader@test")).folder.starred).toBe(true);
    for (const id of ["p1", "p2", "p3", "p1"]) expect((await patch(id, "oauth")).statusCode).toBe(200);
    const readable = (await patch("p1")).json();
    expect(readable.page).toEqual((await get("/api/pages/p1")).page);
    expect(readable.page.title).toBe("Secret");
    expect(readable.blocks).toEqual([
      expect.objectContaining({ block_type: "paragraph", text: "Private description" }),
    ]);
    expect(readable.operation.id).toEqual(expect.any(String));
    expect((await get("/api/folders/f1", "oauth")).folder.starred).toBe(true);
    expect((await patch("p3", "oauth", false)).statusCode).toBe(200);
    expect((await get("/api/folders/f3")).folder.starred).toBe(false);
    expect((await patch("p3", "oauth")).statusCode).toBe(200);
    const session = { person: "a@test", "x-soulstream-agent-session-id": "admin-run" };
    expect((await app.inject({ url, headers: session })).json().items).toEqual([]);
    expect((await app.inject({ url: "/api/folders/f1", headers: session })).json().folder.starred).toBe(false);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: url + "/order",
          headers: session,
          payload: { pageId: "p1", beforePageId: null },
        })
      ).statusCode,
    ).toBe(403);
    expect((await app.inject({ url: "/api/pages/p1", headers: session })).json().page.metadata.starred).toBe(
      false,
    );
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/pages/p1/starred",
          headers: session,
          payload: { starred: false, expected_version: 1, idempotency_key: "session" },
        })
      ).statusCode,
    ).toBe(403);
    expect((await get("/api/pages/p1")).page.metadata.starred).toBe(true);
    expect((await get("/api/pages/p1", "b@test")).page.metadata.starred).toBe(false);
    expect((await service.getPage("p1")).page.metadata.starred).toBe(false);
    expect((await get(url, "b@test")).items).toEqual([]);
    expect((await get("/api/folders/f1", "b@test")).folder.starred).toBe(false);
    expect((await get("/api/pages?starred=true", "b@test")).items).toEqual([]);
    expect((await get(url + "?limit=1")).items[0].page.metadata.starred).toBe(true);
    await sql`UPDATE folders SET archived=true WHERE id='f1'`;
    expect((await get(url + "?limit=2")).items.map((i: { page: { id: string } }) => i.page.id)).toEqual([
      "p2",
      "p3",
    ]);
    expect((await get("/api/pages?starred=true&limit=2")).items).toHaveLength(2);
    expect((await get("/api/pages/p1")).page.metadata.starred).toBe(false);
    expect((await get("/api/folders/f1")).folder.starred).toBe(false);
    expect((await get("/api/folders")).folders.find((f: { id: string }) => f.id === "f1").starred).toBe(false);
    for (const id of ["sys", "p1", "missing"]) {
      expect((await patch(id)).statusCode).toBe(404);
      expect((await move(id, "p2")).statusCode).toBe(409);
      expect((await move("p2", id)).statusCode).toBe(409);
    }
    await sql`UPDATE folders SET archived=false WHERE id='f1'`;
    expect((await get(url)).items).toHaveLength(3);
    for (const person of ["agent", "service", "unknown@test"]) {
      expect((await get(url, person)).items).toEqual([]);
      expect((await get("/api/folders/f1", person)).folder.starred).toBe(false);
      expect((await patch("p1", person)).statusCode).toBe(403);
      expect((await move("p2", null, person)).statusCode).toBe(403);
    }
    expect(await sql`SELECT 1 FROM block_operations WHERE page_id='p1'`).toHaveLength(1);
    const ordinary = (starred: boolean, version: number) =>
      app.inject({
        method: "PATCH",
        url: "/api/pages/ordinary/starred",
        headers: { person: "a@test" },
        payload: { starred, expected_version: version, idempotency_key: "article-" + version },
      });
    expect((await ordinary(true, 99)).statusCode).toBe(409);
    expect((await ordinary(true, 1)).statusCode).toBe(200);
    expect((await get("/api/pages/ordinary", "b@test")).page.metadata.starred).toBe(true);
    await sql`UPDATE system_settings SET value='{"enabled":false}' WHERE setting_key='multi_user'`;
    expect((await ordinary(false, 2)).statusCode).toBe(200);
    expect((await get("/api/pages/ordinary", "b@test")).page.version).toBe(3);
    for (const person of ["a@test", "oauth", "agent", "service"]) {
      expect((await get("/api/folders/f1", person)).folder.starred).toBe(true);
      if (person === "agent" || person === "service") {
        expect((await patch("p1", person)).statusCode).toBe(401);
        expect((await move("p1", null, person)).statusCode).toBe(401);
      } else {
        expect((await get(url, person)).items).toEqual([]);
        expect((await patch("p1", person)).statusCode).toBe(409);
      }
    }
    expect(await sql`SELECT version,metadata,title FROM pages WHERE id='p1'`).toMatchObject([
      { version: 1, metadata: {}, title: "Secret" },
    ]);
  } finally {
    await app.close();
    await service.close();
    await db.cleanup();
  }
}, 60000);
