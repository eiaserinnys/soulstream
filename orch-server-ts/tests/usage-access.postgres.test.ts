import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { EventReadRepository } from "../src/control_plane/repositories/event_read_repository.js";
import type { EventIngressQuerySql } from "../src/node/event_ingress_repository.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { SESSION_STATISTICS_PROJECTION_SETTING_KEY } from "../src/usage/session_statistics_backfill.js";
import { SessionStatisticsDailyService } from "../src/usage/session_statistics_daily_service.js";
import { applySessionStatisticsProjection } from "../src/usage/session_statistics_projection.js";
import { SessionStatisticsRepository } from "../src/usage/session_statistics_repository.js";
import { registerSessionStatisticsRoutes } from "../src/usage/session_statistics_routes.js";
import { createIdentityAwareAdminUsersRepository } from "../src/runtime/live_admin_users_route_provider.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import { createFullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";
import { configWith } from "./orch_test_config.js";
import { resolverFor } from "./sql_test_helpers.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";

it("attributes completed turns once, filters raw usage and rechecks access on every read", async () => {
  const h = await createFullSchemaPostgresHarness();
  const { sql } = h;
  const app = Fastify();
  const catalog = sampleModelCatalogStore();
  const email = "reader@example.org";
  const at = "2026-10-19T02:00:00.000Z";
  const now = () => new Date("2026-10-20T04:00:00.000Z");
  try {
    const [person, other] = await sql`INSERT INTO users(email) VALUES (${email}),('other@example.org') RETURNING id`;
    const [group] = await sql`INSERT INTO groups(name) VALUES ('Design') RETURNING id`;
    await sql`INSERT INTO group_members(group_id,user_id) VALUES (${group!.id},${person!.id})`;
    await sql`INSERT INTO folders(id,name) VALUES ('secret-folder','Private plans')`;
    await sql`INSERT INTO system_settings(setting_key,updated_by,value) VALUES ('multi_user','test','{"enabled":true}') ON CONFLICT(setting_key) DO UPDATE SET value=excluded.value`;
    await sql`UPDATE system_settings SET value=${sql.json({ state: "ready", normalization_version: 1, covered_since: at })}
      WHERE setting_key=${SESSION_STATISTICS_PROJECTION_SETTING_KEY}`;
    for (const [i, creator] of [person!.id, other!.id, null, null].entries()) {
      const sid = "secret-session-" + i;
      await sql`INSERT INTO sessions(session_id,created_by_user_id,registered_starter_user_id,pas_kind,folder_id,display_name,status,session_type,created_at)
        VALUES (${sid},${creator ?? other!.id},${creator},${i === 2 ? "team" : null},'secret-folder','Private plans','idle','claude',${at})`;
      if (i === 0) {
        await sql`INSERT INTO sessions(session_id,created_by_user_id,registered_starter_user_id,status,session_type,created_at)
          VALUES ('caller',${creator},${creator},'idle','claude',${at})`;
        await sql`UPDATE sessions SET caller_session_id='caller',created_by_user_id=${other!.id},
          registered_starter_user_id=null WHERE session_id=${sid}`;
      }
      const payload = {
        type: "complete",
        input_id: "in",
        output_command_id: "cmd",
        usage_account_id: "team-" + i,
        model: "claude-model-a",
        usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 2 },
        usage_snapshot: {
          schema_version: 1,
          backend: "claude",
          provider: "claude",
          preset_id: null,
          requested_model: "claude-model-a",
          provider_attribution: "configured_alias",
        },
      };
      await sql`INSERT INTO events(session_id,id,event_type,payload,created_at) VALUES (${sid},1,'complete',${sql.json(payload)},${at})`;
      const envelope = {
        session_id: sid,
        event_type: "complete",
        payload,
        created_at: at,
        stream_id: "s",
        source_seq: 1,
        searchable_text: null,
        semantic_dedupe_key: null,
        session_effect: null,
        payload_hash: "hash",
      };
      for (let replay = 0; replay < 2; replay++)
        await applySessionStatisticsProjection(sql as unknown as EventIngressQuerySql, {
          eventId: 1,
          envelope,
          modelCatalog: catalog,
        });
      const rows = await sql`SELECT payer_id,payer_kind,account_id,account_kind FROM session_statistics_facts
        WHERE session_id=${sid} AND fact_kind='usage'`;
      expect([...rows]).toEqual([
        { payer_id: creator, payer_kind: creator ? "user" : "system", account_id: "team-" + i, account_kind: "team" },
      ]);
    }
    await sql`UPDATE session_statistics_facts SET account_kind='personal',account_id='private@example.org' WHERE session_id='secret-session-1'`;
    await sql`UPDATE session_statistics_facts SET payer_kind=null,account_kind=null,account_id=null WHERE session_id='secret-session-3'`;
    const db = sql as unknown as LivePostgresSql;
    const repository = new SessionStatisticsRepository(createFolderContentSqlAdapter(db));
    const service = new SessionStatisticsDailyService(async () => repository, catalog, now);
    service.close();
    const metadata = vi.spyOn(repository, "readMetadata");
    const accessProvider = createLiveDashboardAccessProvider({
      repository: createIdentityAwareAdminUsersRepository({ sqlResolver: resolverFor(db) }),
      hasOidc: async () => true,
      nodeCredentials: null,
      configProvider: configWith({ environment: "production" }),
      jwt: { issueToken: async () => "", verifyToken: async () => ({ email }) },
    });
    registerSessionStatisticsRoutes(app, {
      service,
      now,
      accessProvider,
      modelCatalog: catalog,
      folderProvider: {
        listFolders: async () => [{ id: "secret-folder", name: "Private plans", parentFolderId: null }],
      },
    });
    const read = async (suffix = "") => {
      const result = await app.inject({
        url: "/api/session-statistics" + suffix,
        headers: { authorization: "Bearer test" },
      });
      expect(result.statusCode, result.body.slice(0, 200)).toBe(200);
      expect(result.body).not.toMatch(/secret-folder|Private plans|private@example.org/);
      return result.json();
    };
    const eventReads = new EventReadRepository(sql);
    const options = {
      sessions: { repositoryProvider: async () => ({ eventReads }) },
      resolveOwnerAccess: async () =>
        accessProvider.resolveAccess({ headers: { authorization: "Bearer test" } } as never),
      cluster: { readSession: async () => ({ folder_id: "secret-folder" }) },
    } as unknown as McpHostOptions;
    const call = async (tool: "list_turn_usage" | "summarize_turn_usage", filters = {}, system = false) => {
      const result = await executeMcpTool(
        options,
        tool,
        { since: at, until: now().toISOString(), ...filters },
        {
          principal: system ? "internal" : "external",
          callerSessionId: null,
          nodeId: "test",
          ...(system ? { systemCaller: true as const } : { oauthPerson: { email } as never }),
        },
      );
      const body = (result.content[0] as { text: string }).text;
      expect(result.isError, body).toBeFalsy();
      if (!system) expect(body).not.toMatch(/secret-session|Private plans|private@example.org/);
      return JSON.parse(body);
    };
    expect((await read()).totals.metrics.total_tokens).toBe(12);
    expect((await call("list_turn_usage")).total).toBe(1);
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Usage') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,settings_id,effect,level) VALUES (${role!.id},'settings_tab','usage_view_all','allow','view')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${person!.id})`;
    const all = await read();
    expect(all.totals.metrics.total_tokens).toBe(48);
    expect(JSON.stringify(all.options)).toContain("personal account");
    expect(JSON.stringify(all.options)).toContain("before multi-user");
    expect((await read("?group=" + group!.id)).totals.metrics.total_tokens).toBe(12);
    expect((await read("?account=team-0")).totals.metrics.total_tokens).toBe(12);
    expect((await read("/days/2026-10-19?payer=system")).totals.metrics.total_tokens).toBe(12);
    expect((await call("list_turn_usage", { account: "personal account" })).turns[0].account).toBe("personal account");
    expect((await call("list_turn_usage", { payer: "before multi-user" })).total).toBe(1);
    expect((await call("summarize_turn_usage", { group: group!.id })).totals.turns).toBe(1);
    await sql`DELETE FROM role_assignments WHERE role_id=${role!.id}`;
    expect((await read()).totals.metrics.total_tokens).toBe(12);
    expect((await call("summarize_turn_usage")).totals.turns).toBe(1);
    expect((await call("list_turn_usage", {}, true)).total).toBe(4);
    expect(metadata).not.toHaveBeenCalled();
    await sql`UPDATE system_settings SET value='{"enabled":false}' WHERE setting_key='multi_user'`;
    expect((await call("list_turn_usage")).total).toBe(4);
  } finally {
    await app.close();
    await h.cleanup();
  }
}, 180000);
