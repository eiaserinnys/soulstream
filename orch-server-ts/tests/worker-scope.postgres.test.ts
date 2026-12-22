import { expect, it } from "vitest";
import Fastify from "fastify";
import { createAuthAudit } from "../src/audit/auth_audit.js";
import { registerMcpHostRoutes } from "../src/mcp/mcp_host_routes.js";
import { evaluateFolders } from "../src/board/folder_policy.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createSessionCommandAudit } from "../src/audit/session_command_audit.js";
import { registerSessionActionCommandRoutes, type SessionActionCommandRouteOptions } from "../src/session/session_action_command_routes.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import {
  SessionReadCompositeRepository,
  createSessionStartSources,
} from "../src/control_plane/repositories/session_read_composite.js";

it("excludes hidden folders, running sessions and assigned cards before sending the bundle", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    for (const id of ["A", "B"]) {
      await sql`INSERT INTO folders(id,name) VALUES (${id},${id})`;
      await sql`INSERT INTO sessions(session_id,folder_id,status) VALUES (${id},${id},'running')`;
    }
    await sql`INSERT INTO sessions(session_id,folder_id,status) VALUES ('caller','A','running')`;
    await sql`INSERT INTO cards(id,title,position_key,folder_id,assignee_kind,assignee_session_id)
      VALUES ('hidden','Hidden','a','B','session','caller')`;
    const reads = new SessionReadCompositeRepository(
      new SessionReadRepository(sql as never),
      {} as never,
      {} as never,
      createSessionStartSources(sql as never),
    );
    const member = await reads.getSessionStartBundle("caller", 15, ["A"]);
    expect(member.folders.map((f) => f.id)).toEqual(["A"]);
    expect(member.resumeContext.runningSessions).toMatchObject({
      total: 1,
      sessions: [{ session_id: "A" }],
    });
    expect(member.assignedCardContext).toMatchObject({ total: 0, cards: [] });
    const admin = await reads.getSessionStartBundle("caller", 15);
    expect(admin.resumeContext.runningSessions.total).toBe(2);
    expect(admin.assignedCardContext.cards[0]?.id).toBe("hidden");
  } finally {
    await db.cleanup();
  }
}, 60000);

it("commits session stop acceptance before dispatch and records the acknowledged result", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  const { sql } = db;
  try {
    await sql`INSERT INTO sessions(session_id, display_name) VALUES ('target', 'Working session')`;
    registerSessionActionCommandRoutes(app, {
      commandAudit: createSessionCommandAudit(async () => sql, () => null),
      router: { routeExistingSessionPendingCommand: async () => ({}) },
      bridge: { sendPendingCommand: async () => {
        const entries = await sql`SELECT action FROM audit_entries WHERE item_id = 'target'`;
        expect([...entries]).toEqual([{ action: "session.stop.accepted" }]);
        return { type: "interrupt_session_ack", status: "ok", interrupted: true };
      } },
    } as unknown as SessionActionCommandRouteOptions);
    expect((await app.inject({ method: "POST", url: "/api/sessions/target/interrupt" })).statusCode).toBe(200);
    const entries = await sql`SELECT action, result, item_title, request_id FROM audit_entries WHERE item_id = 'target' ORDER BY id`;
    expect(entries.map(row => [row.action, row.result, row.item_title])).toEqual([
      ["session.stop.accepted", "allowed", "Working session"],
      ["session.stop.outcome", "allowed", "Working session"],
    ]);
    expect(entries[0]!.request_id).toBe(entries[1]!.request_id);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60000);

it("records a refused worker scope request and an authenticated worker audit report", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  const { sql } = db;
  const audit = createAuthAudit({ resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} });
  try {
    const [user] = await sql`INSERT INTO users(email) VALUES ('worker-owner@example.test') RETURNING id`;
    const caller = "c566d771-41d6-4a48-a85a-fb8c5ad31762";
    await sql`INSERT INTO folders(id,name) VALUES ('private','Private')`;
    await sql`INSERT INTO sessions(session_id,folder_id,node_id,agent_id,created_by_user_id)
      VALUES (${caller},'private','node','profile',${user!.id})`;
    const policy = evaluateFolders(user!.id, [{ id: "private", parent_folder_id: null }], []);
    registerMcpHostRoutes(app, {
      audit, authBearerToken: "fixture", nodeCredentials: null,
      cluster: { readSession: async () => ({ node_id: "node", folder_id: "private", agent_id: "profile" }) },
      resolveSessionOwner: async () => ({ ownerEmail: "worker-owner@example.test" }),
      resolveOwnerAccess: async () => ({ restricted: true, policy, allowedFolderIds: [] }),
    } as unknown as McpHostOptions);
    const call = (route: string, args: Record<string, unknown>) => app.inject({
      method: "POST", url: `/api/mcp/host/${route}`,
      headers: { authorization: "Bearer fixture", "x-soulstream-node-id": "node" },
      payload: { args, context: { principal: "internal", caller_session_id: caller, node_id: "node" } },
    });
    expect((await call("worker_scope", { startup: true })).statusCode).toBe(403);
    expect((await call("worker_audit_refusal", { tool: "delete_session", check: "isolation_policy" })).statusCode).toBe(204);
    await audit.close();
    const rows = await sql`SELECT user_id, action, reason FROM audit_entries WHERE entry_type = 'refused' ORDER BY action`;
    expect([...rows]).toEqual([
      { user_id: user!.id, action: "mcp.delete_session", reason: "isolation_policy" },
      { user_id: user!.id, action: "mcp.worker_scope", reason: "WORKER_ACCESS_DENIED" },
    ]);
  } finally {
    await app.close();
    await audit.close();
    await db.cleanup();
  }
}, 60000);
