import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerAdminSurfaces } from "../src/admin/admin_access.js";
import { PageRepository } from "../src/page/page_repository.js";
import { PlannerRepository } from "../src/planner/planner_repository.js";
import { registerPlannerRoutes } from "../src/planner/planner_routes.js";
import { createLiveAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import { createLiveAuthJwtHelper } from "../src/runtime/live_auth_route_provider.js";
import { createLiveAuthenticatedUserResolvers } from "../src/runtime/live_authenticated_user_resolver.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { configWith } from "./orch_test_config.js";

it("keeps the no-login development Admin's Planner readable and sortable with multi-user off", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const sql = db.sql as unknown as LivePostgresSql;
    const resolver = { resolveSql: async () => sql, close: async () => {} };
    await sql`INSERT INTO users(email,is_admin) VALUES ('owner@local',true) ON CONFLICT DO NOTHING`;
    await sql`INSERT INTO pages(id,title,metadata) VALUES ('p','P','{"starred":true}'),('q','Q','{"starred":true}')`;
    await sql`INSERT INTO folders(id,name,project_page_id,parent_folder_id) VALUES ('f','F','p',null),('g','G','q','f')`;
    await sql`INSERT INTO planner_starred_page_order(page_id,position) VALUES ('p',0),('q',1)`;
    await sql`INSERT INTO cards(id,folder_id,title,status,position_key) VALUES ('c','f','C','review','a')`;
    await sql`INSERT INTO sessions(session_id,folder_id,status) VALUES ('s','f','idle')`;

    const configProvider = configWith({ environment: "development", auth_bearer_token: "" });
    const jwt = createLiveAuthJwtHelper({ configProvider });
    const users = createLiveAuthenticatedUserResolvers({ configProvider, jwt });
    const repository = createLiveAdminUsersRepository({ sqlResolver: resolver });
    const access = createLiveDashboardAccessProvider({
      configProvider,
      jwt,
      repository,
      nodeCredentials: null,
      verifyDashboardToken: users.verifyToken,
    });
    const provider = new PlannerRepository(resolver);
    const pages = new PageRepository(resolver);
    registerAdminSurfaces(app, {
      currentEmail: users.resolveEmail,
      isAdminEmail: access.isAdminEmail,
      roleSql: resolver.resolveSql,
    });
    registerPlannerRoutes(app, {
      provider,
      starredFolderOrder: provider,
      starSql: sql,
      onPageUpdated: () => {},
      resolveUser: users.resolveUserOrOAuthEmail,
      resolveAccess: (r) => access.resolveAccess(r),
      pageAccess: () => pages.pageAccess(),
    });

    const get = async (path: string) => {
      const response = await app.inject("/api/planner/" + path);
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    expect((await get("today")).attention).toMatchObject([{ id: "c" }]);
    expect((await get("starred-folders")).items).toMatchObject([
      { folder: { id: "f" } },
      { folder: { id: "g" } },
    ]);
    expect(await get("folders/f")).toMatchObject({ folder: { id: "f" }, cards: [{ id: "c" }] });
    expect((await get("folders/f/subfolders")).items).toMatchObject([{ id: "g" }]);
    expect((await get("folders/f/sessions")).items).toMatchObject([{ agentSessionId: "s" }]);
    const sorted = await app.inject({
      method: "PATCH",
      url: "/api/planner/starred-folders/order",
      payload: { pageId: "q", beforePageId: "p" },
    });
    expect(sorted.statusCode, sorted.body).toBe(200);
    expect((await get("starred-folders")).items).toMatchObject([
      { folder: { id: "g" } },
      { folder: { id: "f" } },
    ]);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60000);
