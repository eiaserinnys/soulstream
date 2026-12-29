import { isBoardFolderAllowed, normalizeBoardAccess } from "../src/board/board_access.js";
import { createLiveFolderProvider } from "../src/runtime/live_folder_route_provider.js";
import Fastify, { type FastifyRequest } from "fastify";
import { it, expect } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerAdminSurfaces } from "../src/admin/admin_access.js";
import { registerBootstrapRoutes } from "../src/bootstrap/bootstrap_routes.js";
import { evaluateFolders, type Folder } from "../src/board/folder_policy.js";
import { registerFolderRoutes } from "../src/folders/folder_routes.js";
import { ensureHome } from "../src/folders/homes.js";
import { oauthScopeForRoute } from "../src/oauth/oauth_access.js";
import { PageRepository } from "../src/page/page_repository.js";
import { PlannerRepository } from "../src/planner/planner_repository.js";
import { registerPlannerRoutes } from "../src/planner/planner_routes.js";
import { personalPageFlags, starViewer } from "../src/planner/person_stars.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("keeps Planner reads, bootstrap and sorting personal across switch changes", async () => {
  const db = await openIsolatedPostgres();
  const sql = db.sql as unknown as LivePostgresSql;
  const app = Fastify();
  const resolver = { resolveSql: async () => sql, close: async () => {} };
  const pages = new PageRepository(resolver);
  const provider = new PlannerRepository(resolver);
  const email = (r: FastifyRequest) =>
    ({ admin: "admin@test", a: "a@test", b: "b@test", app: "a@test" })[String(r.headers.person)] ?? null;
  let changedRole = false;
  let currentAccess: ReturnType<typeof normalizeBoardAccess>;
  const access = async (r: FastifyRequest) => {
    if (email(r) === "admin@test") return { restricted: false };
    const [user] = await sql`SELECT id FROM users WHERE email=${email(r)}`;
    const folders = await db.sql<Folder[]>`SELECT id,parent_folder_id,kind,home_user_id FROM folders`;
    const editor = email(r) === "b@test" || changedRole;
    const role_id = editor ? "editor" : "reader";
    const policy = evaluateFolders(String(user?.id), folders, [
      { role_id, resource_id: null, level: editor && email(r) ? "edit" : "none" },
      // Keep the same visible folders when the editor inherits access from the top level.
      ...folders.filter(f => f.parent_folder_id === null && !["root", "other"].includes(f.id))
        .map(f => ({ role_id, resource_id: f.id, effect: "deny" as const })),
      { role_id, resource_id: "root", level: "manage" },
      { role_id, resource_id: "other", level: "view" },
      { role_id, resource_id: "child1", level: editor ? "edit" : "use" },
      { role_id, resource_id: "child2", level: "edit" },
      { role_id, resource_id: "hidden-child", effect: "deny" },
    ]);
    const resolved = { restricted: true, policy, allowedFolderIds: policy.visible };
    currentAccess = normalizeBoardAccess(resolved);
    return resolved;
  };
  app.addHook("onRequest", async (r, reply) => {
    if (r.headers.person === "app" && oauthScopeForRoute(r.method, r.url) !== "folders:read")
      return reply.code(403).send({});
  });
  registerAdminSurfaces(app, {
    currentEmail: email,
    agentActor: (r) =>
      r.headers.person === "agent" ? "admin@test" : r.headers.person === "member-agent" ? "a@test" : null,
    isAdminEmail: (e) => e === "admin@test",
    roleSql: async () => sql,
  });
  registerPlannerRoutes(app, {
    provider,
    starredFolderOrder: provider,
    starSql: sql,
    resolveAccess: access,
    pageAccess: () => pages.pageAccess(),
    onPageUpdated: () => {},
    resolveUser: async (r) => (email(r) ? { email: email(r)! } : null),
  });
  app.get("/api/auth/config", async () => ({}));
  app.get("/api/auth/status", async () => ({ authenticated: true }));
  registerBootstrapRoutes(app);
  registerFolderRoutes(app, {
    nodeCredentials: null,
    resolveDashboardUserId: email,
    provider: {
      multiUserEnabled: createLiveFolderProvider(resolver).multiUserEnabled,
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
    accessProvider: { resolveAccess: access },
    personalStars: async (r, visible) => {
      const viewer = await starViewer(sql, email(r), visible);
      return viewer && personalPageFlags(sql, viewer);
    },
  });
  const stars = "/api/planner/starred-folders";
  const folder = "/api/planner/folders/";
  const today = "/api/planner/today";
  const request = (person: string, url = stars, move = false) =>
    app.inject({
      url,
      headers: { person, ...(person.endsWith("agent") ? { "x-soulstream-agent-session-id": "session" } : {}) },
      ...(move ? { method: "PATCH" as const, payload: { pageId: "p-other", beforePageId: "p-root" } } : {}),
    });
  const get = async (person: string, url = stars) => {
    const res = await request(person, url);
    expect(res.statusCode, res.body).toBe(200);
    if (person !== "admin") expect(res.body).not.toMatch(/hidden|private-text|secret-name|homeUserId/);
    return res.json();
  };
  const ids = (data: { items: { folder: { id: string } }[] }) => data.items.map((x) => x.folder.id);
  const toggle = async (enabled: boolean) => sql`INSERT INTO system_settings(setting_key,value,updated_by)
    VALUES ('multi_user',jsonb_build_object('enabled',${enabled}::boolean),'test') ON CONFLICT(setting_key) DO UPDATE SET value=excluded.value`;
  try {
    await sql`INSERT INTO users(email,is_admin) VALUES ('admin@test',true),('a@test',false),('b@test',false)`;
    for (const [i, id] of [
      "root",
      "hidden",
      "other",
      "arch",
      "llm",
      "child1",
      "hidden-child",
      "child2",
    ].entries()) {
      await sql`INSERT INTO pages(id,title,metadata) VALUES (${"p-" + id},${id},'{"starred":true,"note":"private-text"}')`;
      await sql`INSERT INTO folders(id,name,project_page_id,sort_order,parent_folder_id,archived)
        VALUES (${id},${id},${"p-" + id},${i},${i >= 5 ? "root" : null},${id === "arch"})`;
      await sql`INSERT INTO planner_starred_page_order(page_id,position) VALUES (${"p-" + id},${i})`;
    }
    await sql`INSERT INTO cards(id,folder_id,title,status,position_key) VALUES ('hidden-card','hidden','secret-name','review','a'),('shown','root','Shown','review','a')`;
    await sql`INSERT INTO sessions(session_id,folder_id,status,review_state) VALUES ('hidden-session','hidden','idle','needs_review'),('linked','other','idle','needs_review')`;
    await sql`INSERT INTO blocks(id,page_id,position_key,block_type,properties) VALUES ('ref','p-root','a','session_ref','{"sessionId":"linked"}')`;
    const shared = ids(await get("admin"));
    const denied = async () => {
      for (const person of ["a", "app", "member-agent", "service", "anonymous"])
        expect((await request(person)).statusCode).toBe(["service", "anonymous"].includes(person) ? 401 : 403);
      expect(ids(await get("admin"))).toEqual(shared);
      expect(ids((await request("agent")).json())).toEqual(["root", "other", "child1", "child2"]);
    };
    await denied();
    await toggle(true);
    for (const person of ["a", "b"]) await ensureHome(sql, person + "@test", { hydratePage: async () => {} });
    const homes =
      await sql`SELECT f.id,project_page_id,u.email FROM folders f JOIN users u ON f.home_user_id=u.id`;
    expect(homes).toHaveLength(2);
    for (const home of homes) {
      await sql`INSERT INTO blocks(id,page_id,position_key,block_type,properties) VALUES
        (${"link-" + home.id},${home.project_page_id},'a','session_ref','{"sessionId":"linked"}'),
        (${"denied-" + home.id},${home.project_page_id},'b','session_ref','{"sessionId":"hidden-session"}')`;
    }
    for (const person of ["a", "b"]) {
      const own = homes.find((h) => h.email === person + "@test")!;
      const foreign = homes.find((h) => h !== own)!;
      for (const id of ["hidden", "hidden-child", foreign.id, "missing"])
        for (const suffix of ["", "/subfolders", "/sessions"])
          expect((await request(person, folder + id + suffix)).statusCode).toBe(404);
      const home = await get(person, folder + own.id);
      expect(home).toMatchObject({
        canOpenPage: true,
        canEditPage: true,
        sessions: { items: [{ agentSessionId: "linked" }] },
      });
      expect(home.blocks.length).toBeGreaterThan(0);
      expect(await get(person, today)).toMatchObject({
        attention: [{ id: "shown" }],
        reviewSessionIds: ["linked"],
      });
      expect(await get(person, folder + "root")).toMatchObject({
        blocks: [],
        canOpenPage: false,
        canEditPage: false,
      });
      expect((await get(person, folder + "root/sessions")).items).toEqual([]);
      for (const path of [stars, folder + "root/subfolders"]) {
        const first = await get(person, path + "?limit=1");
        const second = await get(person, path + "?limit=1&cursor=" + encodeURIComponent(first.nextCursor));
        expect(
          path === stars ? [...ids(first), ...ids(second)] : [first.items[0].id, second.items[0].id],
        ).toEqual(path === stars ? ["root", "other"] : ["child1", "child2"]);
      }
    }
    expect((await request("a", stars + "/order", true)).statusCode).toBe(200);
    for (const person of ["a", "b"]) {
      const list = ids(await get(person));
      expect(list).toEqual([...(person === "a" ? ["other", "root"] : ["root", "other"]), "child1", "child2"]);
      expect(ids((await get(person, "/api/bootstrap")).starredFolders)).toEqual(list);
      expect(
        (await get(person, "/api/folders")).folders
          .filter((f: { starred: boolean }) => f.starred)
          .map((f: { id: string }) => f.id)
          .sort(),
      ).toEqual([...list].sort());
    }
    expect(ids(await get("app"))).toEqual(ids(await get("a")));
    expect(ids(await get("agent"))).toEqual([]);
    expect(await get("agent", today)).toMatchObject({ reviewSessionIds: ["linked"] });
    for (const person of ["agent", "app"])
      expect((await request(person, stars + "/order", true)).statusCode).toBe(403);
    expect((await request("app", today)).statusCode).toBe(403);
    expect((await request("member-agent")).statusCode).toBe(403);
    for (const person of ["service", "anonymous"]) {
      for (const path of [today, stars, folder + "root", folder + "root/subfolders", folder + "root/sessions"]) {
        expect((await request(person, path)).statusCode).toBe(401);
      }
      expect((await request(person, stars + "/order", true)).statusCode).toBe(401);
    }
    expect(ids(await get("admin"))).toEqual(shared);
    const readFolders = async (person: string) => {
      const answer = await get(person, "/api/folders");
      if (!("folderLevels" in answer)) expect(answer).not.toHaveProperty("folderRootLevel");
      else if (answer.folderLevels === null) expect(answer.folderRootLevel).toBeNull();
      else {
        expect(answer.folderRootLevel).toBe(person === "b" || changedRole ? "edit" : "none");
        const actions = ["view", "use", "edit", "manage"] as const;
        for (const action of actions) {
          expect(actions.indexOf(action) <= actions.indexOf(answer.folderRootLevel))
            .toBe(isBoardFolderAllowed(currentAccess!, answer.folders, null, action));
        }
      }
      return answer;
    };
    for (const person of ["a", "b"]) {
      const answer = await readFolders(person);
      const own = homes.find(h => h.email === person + "@test")!;
      expect(answer.folderLevels).toEqual({
        root: "manage", other: "view", child1: person === "a" ? "use" : "edit", child2: "edit", [String(own.id)]: "manage",
      });
      expect(Object.keys(answer.folderLevels).sort()).toEqual(answer.folders.map((f: Folder) => f.id).sort());
      const actions = ["view", "use", "edit", "manage"] as const;
      for (const row of answer.folders) {
        expect(row).not.toHaveProperty("folderRootLevel");
        expect(row).not.toHaveProperty("folderLevels");
        for (const action of actions) {
          expect(actions.indexOf(action) <= actions.indexOf(answer.folderLevels[row.id]))
            .toBe(isBoardFolderAllowed(currentAccess!, answer.folders, row.id, action));
        }
      }
      const bootstrap = (await get(person, "/api/bootstrap")).folders;
      expect(bootstrap.folderLevels).toEqual(answer.folderLevels);
      expect(bootstrap.folderRootLevel).toBe(answer.folderRootLevel);
    }
    expect((await readFolders("app")).folderLevels).toEqual((await readFolders("a")).folderLevels);
    changedRole = true;
    expect((await readFolders("a")).folderLevels.child1).toBe("edit");
    expect((await readFolders("admin")).folderLevels).toBeNull();
    for (const person of ["agent", "service"]) expect(await readFolders(person)).not.toHaveProperty("folderLevels");
    const mixed = await app.inject({ url: "/api/folders", headers: {
      person: "a", cookie: "session=a", "x-soulstream-agent-session-id": "session",
    } });
    expect(mixed.statusCode).toBe(200);
    expect(mixed.json()).not.toHaveProperty("folderLevels");
    expect(mixed.json()).not.toHaveProperty("folderRootLevel");
    await toggle(false);
    for (const person of ["a", "admin", "app", "agent", "service"])
      expect(await readFolders(person)).not.toHaveProperty("folderLevels");
    await toggle(true);
    expect((await readFolders("a")).folderLevels.child1).toBe("edit");
    await toggle(false);
    await denied();
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60000);
