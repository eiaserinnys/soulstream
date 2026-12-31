import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerAdminUsersRoutes } from "../src/admin/admin_users_routes.js";
import { requireAdmin } from "../src/admin/admin_access.js";
import { settingsPages } from "../src/admin/settings_grants.js";
import { registerDefaultExecutionNodeRoutes } from "../src/admin/default_execution_node_routes.js";
import { registerSessionIsolationRoutes } from "../src/admin/session_isolation_routes.js";
import { registerSummarySettingsRoutes } from "../src/admin/summary_settings_routes.js";
import { registerAuditRoutes } from "../src/audit/audit_routes.js";
import type { SqlClient } from "../src/cards/control_plane/card_types.js";
import { readCardDispatchSettings, updateCardDispatchSettings } from "../src/cards/card_dispatch_settings.js";
import { registerCardDispatchSettingsRoutes } from "../src/cards/card_dispatch_settings_routes.js";
import { DefaultExecutionNodeSettings } from "../src/settings/default_execution_node_settings.js";
import { SessionIsolationSettings } from "../src/settings/session_isolation_settings.js";
import { SummarySettings } from "../src/settings/summary_settings.js";
import { createIdentityAwareAdminUsersRepository, createLiveAdminUsersRouteProvider } from "../src/runtime/live_admin_users_route_provider.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { configWith } from "./orch_test_config.js";
import { resolverFor } from "./sql_test_helpers.js";

it("isolates Settings reads for people, including group grants and immediate removal", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const email = "viewer@example.test";
    const [person] = await sql`INSERT INTO users(email) VALUES (${email}) RETURNING id`;
    const id = person!.id;
    const [group] = await sql`INSERT INTO groups(name) VALUES ('Reviewers') RETURNING id`;
    await sql`INSERT INTO group_members(group_id,user_id) VALUES (${group!.id},${id})`;
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Reader') RETURNING id`;
    const roleId = role!.id;
    const secret = "credential-must-stay-private";
    await sql`INSERT INTO mcp_secrets(name,value) VALUES ('test-key',${secret})`;
    await sql`SELECT ensure_audit_entries_partition(now())`;
    const [event] = await sql`INSERT INTO audit_entries(entry_type,action,result,channel,reason)
      VALUES ('change','permissions.contradictions.confirm','allowed','web','[]') RETURNING id`;
    const repository = createIdentityAwareAdminUsersRepository({ sqlResolver: resolverFor(sql as unknown as LivePostgresSql) });
    const dashboard = createLiveDashboardAccessProvider({
      repository, nodeCredentials: null, configProvider: configWith({ environment: "production" }),
      jwt: { issueToken: async () => "", verifyToken: async () => ({ email }) },
    });
    const provider = createLiveAdminUsersRouteProvider({
      repository, currentEmail: () => email, isAdminEmail: dashboard.isAdminEmail,
      listFolders: async () => [], broadcastAccessChange: () => {},
    });
    registerAdminUsersRoutes(app, { provider });
    registerAuditRoutes(app, { sql, access: provider, resolvePerson: async () => ({ id, isAdmin: false }) });
    const cardsSql = sql as unknown as SqlClient;
    registerCardDispatchSettingsRoutes(app, { ...provider, get: () => readCardDispatchSettings(cardsSql),
      put: input => updateCardDispatchSettings(cardsSql, input) });
    const getSql = async () => sql;
    const warn = (message: string) => { throw new Error(message); };
    registerDefaultExecutionNodeRoutes(app, { ...provider, service: new DefaultExecutionNodeSettings(getSql, warn) });
    registerSessionIsolationRoutes(app, { ...provider, service: new SessionIsolationSettings(getSql, warn) });
    registerSummarySettingsRoutes(app, { ...provider, service: new SummarySettings(getSql, sampleModelCatalogStore(), warn) });
    app.get("/api/admin/settings/future", async (req, reply) => (await requireAdmin(req, reply, provider)) ? {} : reply);
    const base = "/api/admin/settings/";
    const audit = "/api/audit/entries";
    const access = "/api/admin/access/";
    const reads = {
      audit_log: [audit + "?scope=installation", audit + ".csv?scope=installation"],
      contradictions: ["/api/admin/contradictions", "/api/admin/contradictions/audit/" + event!.id],
      access_explain: [access + "subjects", access + "explain?userId=" + id + "&settingsId=access_explain", access + "reach?userId=" + id],
      session_review: [base + "session-review-policy"], card_dispatch: ["/api/settings/card-dispatch"],
      summaries: [base + "summaries"], node_placement: [base + "default-execution-node", base + "session-isolation"],
      // Usage Stats is available to every user. This grant changes its data scope.
      usage_view_all: [],
    };
    const grant = async (page: string) => sql`INSERT INTO role_entries(role_id,resource_kind,settings_id,effect,level)
      VALUES (${roleId},'settings_tab',${page},'allow','view')`;
    const check = async (url: string, status: number, agent = false, method: "GET" | "PUT" = "GET") => {
      const res = await app.inject({ url, method, headers: agent ? { "x-soulstream-agent-session-id": "agent" } : {} });
      expect(res.statusCode, url + " " + res.body.slice(0, 180)).toBe(status);
      expect(res.body).not.toContain(secret);
      return res;
    };
    for (const kind of ["user", "group"]) {
      for (const page of settingsPages) {
        await grant(page);
        await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
          VALUES (${roleId},${kind},${kind === "user" ? id : group!.id})`;
        expect(await dashboard.userPayloadExtra({ email })).toMatchObject({ settingsPages: [page] });
        for (const target of settingsPages) {
          for (const url of reads[target]) await check(url, target === page ? 200 : 403);
        }
        if (page === "audit_log") {
          for (const url of reads.audit_log) {
            expect((await check(url, 200)).body).toContain("permissions.contradictions.confirm");
          }
          const [cursor] = await sql`INSERT INTO audit_entries(entry_type,action,result,channel)
            VALUES ('change','fixture.other','allowed','web') RETURNING id`;
          const older = await check(audit + "?scope=installation&before=" + cursor!.id, 200);
          expect(older.body).toContain("permissions.contradictions.confirm");
          expect((await check(audit, 200)).body).not.toContain("permissions.contradictions.confirm");
          await check(audit + "?scope=installation&own=true", 400);
        }
        await sql`DELETE FROM role_assignments WHERE role_id=${roleId}`;
        expect(await dashboard.userPayloadExtra({ email })).not.toHaveProperty("settingsPages");
        for (const url of reads[page]) await check(url, 403);
        await sql`DELETE FROM role_entries WHERE role_id=${roleId}`;
      }
    }
    for (const page of settingsPages) await grant(page);
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${roleId},'user',${id})`;
    const explained = await check(access + "explain?userId=" + id + "&settingsId=usage_view_all", 200);
    expect(explained.json()).toMatchObject({ settingsId: "usage_view_all", allowed: true });
    for (const url of ["/api/admin/users", "/api/admin/roles", base + "future"]) await check(url, 403);
    for (const url of Object.values(reads).flat()) await check(url, 403, true);
    for (const url of [base + "audit-retention", ...reads.session_review, ...reads.card_dispatch, ...reads.summaries, ...reads.node_placement]) {
      await check(url, 403, false, "PUT");
      await check(url, 403, true, "PUT");
    }
    const [counts] = await sql`SELECT count(*) FILTER (WHERE result='allowed') AS allowed,
      count(*) FILTER (WHERE result='refused') AS refused FROM audit_entries WHERE action='audit.export'`;
    expect(Number(counts!.allowed)).toBe(4);
    expect(Number(counts!.refused)).toBeGreaterThan(0);
    await sql`UPDATE users SET disabled=true WHERE id=${id}`;
    for (const url of Object.values(reads).flat()) await check(url, 403);
  } finally {
    await app.close();
    await cleanup();
  }
}, 120_000);
