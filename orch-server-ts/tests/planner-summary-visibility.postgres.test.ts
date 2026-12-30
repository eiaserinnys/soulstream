import Fastify, { type FastifyRequest } from "fastify";
import { it, expect } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { PageRepository } from "../src/page/page_repository.js";
import { PlannerRepository } from "../src/planner/planner_repository.js";
import { registerPlannerRoutes } from "../src/planner/planner_routes.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

it("planner folder reads filter summary sessions before paging", async () => {
  const db = await openIsolatedPostgres();
  const sql = db.sql as unknown as LivePostgresSql;
  const app = Fastify();
  const resolver = { resolveSql: async () => sql, close: async () => {} };
  const pages = new PageRepository(resolver);
  const provider = new PlannerRepository(resolver);
  try {
    const [owner, member] = await db.sql<{ id: string; email: string }[]>`INSERT INTO users(email) VALUES ('o@test'),('m@test') RETURNING id,email`;
    await sql`INSERT INTO pages(id,title) VALUES ('p-shared','Shared')`;
    await sql`INSERT INTO folders(id,name,project_page_id) VALUES ('shared','Shared','p-shared')`;
    await sql`UPDATE pages SET folder_id = 'shared' WHERE id = 'p-shared'`;
    const [role] = await db.sql<{ id: string }[]>`INSERT INTO roles(name) VALUES ('Viewer') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','shared','view')`;
    for (const u of [owner!, member!]) await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${u.id})`;
    await sql`INSERT INTO sessions(session_id,folder_id,display_name,prompt,last_message,session_type,status,summary_run,agent_owner_user_id)
      VALUES ('sum','shared','SECRET TITLE','SECRET PROMPT',${db.sql.json({ type: "assistant_message", preview: "SECRET RAW OUTPUT", timestamp: "2026-12-30T00:00:00Z" })},'claude','completed',true,${owner!.id})`;
    await sql`UPDATE sessions SET updated_at = '2026-12-30T12:00Z' WHERE session_id = 'sum'`;
    await sql`INSERT INTO sessions(session_id,folder_id,updated_at) VALUES ('ordinary','shared','2026-12-30T11:00Z')`;
    await sql`INSERT INTO blocks(id,page_id,position_key,block_type,properties) VALUES ('private-ref','p-shared','a','session_ref','{"sessionId":"sum"}')`;
    registerPlannerRoutes(app, {
      provider, starredFolderOrder: provider, starSql: sql,
      resolveAccess: async (r: FastifyRequest) => {
        if (r.headers.person === "admin@test") return { restricted: false };
        const u = [owner!, member!].find(x => x.email === r.headers.person)!;
        const policy = await readFolderPolicy(db.sql, u.id);
        return { restricted: true, allowedFolderIds: [...policy.visible], policy };
      },
      pageAccess: () => pages.pageAccess(), onPageUpdated: () => {},
      resolveUser: async (r: FastifyRequest) => ({ email: String(r.headers.person) }),
    } as never);
    for (const url of ["/api/planner/folders/shared", "/api/planner/folders/shared/sessions"]) {
      const res = await app.inject({ url: url + "?limit=1", headers: { person: "m@test" } });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain("SECRET");
      expect(res.body).not.toContain(JSON.stringify("sum"));
      expect(res.body).not.toContain("private-ref");
      if (!url.endsWith("/sessions")) expect(res.json().canOpenPage).toBe(true);
      const page = res.json().sessions ?? res.json();
      expect(page.items.map((row: { agentSessionId: string }) => row.agentSessionId)).toEqual(["ordinary"]);
      expect(page.nextCursor).toBeNull();
      for (const person of ["o@test", "admin@test"]) {
        const allowed = await app.inject({ url: url + "?limit=1", headers: { person } });
        expect(allowed.statusCode).toBe(200);
        expect(allowed.body).toContain("SECRET RAW OUTPUT");
        if (!url.endsWith("/sessions")) expect(allowed.body).toContain("private-ref");
        const visible = allowed.json().sessions ?? allowed.json();
        expect(visible.items.map((row: { agentSessionId: string }) => row.agentSessionId)).toEqual(["sum"]);
        expect(visible.nextCursor).toEqual(expect.any(String));
      }
    }
  } finally { await app.close(); await db.cleanup(); }
}, 60_000);
