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
    const teamId = "018f47b7-c6de-7d64-9c8d-0b62cbbb2e10";
    await sql`INSERT INTO claude_central_accounts(id,email) VALUES (${teamId},'pool@example.org')`;
    await sql`UPDATE session_statistics_facts SET account_id=${teamId} WHERE account_id='team-0'`;
    const db = sql as unknown as LivePostgresSql;
    const repository = new SessionStatisticsRepository(createFolderContentSqlAdapter(db));
    const service = new SessionStatisticsDailyService(async () => repository, catalog, now);
    service.close();
    const metadata = vi.spyOn(repository, "readMetadata");
    const accessProvider = createLiveDashboardAccessProvider({
      repository: createIdentityAwareAdminUsersRepository({ sqlResolver: resolverFor(db) }),
      hasOidc: async () => true,
      nodeCredentials: null,
      resolveAgentAccess: async (id) => ({ restricted: id === "limited", allowedFolderIds: ["secret-folder"] }),
      configProvider: configWith({ environment: "production", auth_bearer_token: "local" }),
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
    const agentRead = (id: string, suffix = "") =>
      app.inject({
        url: "/api/session-statistics" + suffix,
        headers: { authorization: "Bearer local", "x-soulstream-agent-session-id": id },
      });
    for (const suffix of ["?payer=system", "/days/2026-10-19"]) {
      expect((await agentRead("limited", suffix)).statusCode).toBe(403);
      expect((await agentRead("admin", suffix)).statusCode).toBe(200);
    }
    metadata.mockClear();
    const read = async (suffix = "", allowPrivate = false) => {
      const result = await app.inject({
        url: "/api/session-statistics" + suffix,
        headers: { authorization: "Bearer test" },
      });
      expect(result.statusCode, result.body.slice(0, 200)).toBe(200);
      if (!allowPrivate) expect(result.body).not.toMatch(/secret-folder|Private plans|private@example.org/);
      return result.json();
    };
    const eventReads = new EventReadRepository(sql);
    const options = {
      sessions: { repositoryProvider: async () => ({ eventReads }) },
      resolveOwnerAccess: async () =>
        accessProvider.resolveAccess({ headers: { authorization: "Bearer test" } } as never),
      cluster: { readSession: async () => ({ folder_id: "secret-folder" }) },
    } as unknown as McpHostOptions;
    const execute = (tool: "list_turn_usage" | "summarize_turn_usage", filters = {}, system = false) =>
      executeMcpTool(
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
    const call = async (tool: "list_turn_usage" | "summarize_turn_usage", filters = {}, system = false) => {
      const result = await execute(tool, filters, system);
      const body = (result.content[0] as { text: string }).text;
      expect(result.isError, body).toBeFalsy();
      if (!system) expect(body).not.toMatch(/secret-session|Private plans|private@example.org/);
      return JSON.parse(body);
    };
    await sql`INSERT INTO sessions(session_id,status,session_type,created_at) VALUES ('early','idle','claude','2024-01-01')`;
    expect((await read("?period=all")).range.since).toBe("2026-10-19");
    expect((await read()).totals.metrics.total_tokens).toBe(12);
    expect(metadata).not.toHaveBeenCalled();
    await sql`UPDATE sessions SET created_at=${at} WHERE session_id='early'`;
    expect((await call("list_turn_usage")).total).toBe(1);
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Usage') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,settings_id,effect,level) VALUES (${role!.id},'settings_tab','usage_view_all','allow','view')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${person!.id})`;
    const all = await read();
    expect(all.totals.metrics.total_tokens).toBe(48);
    expect(JSON.stringify(all.options)).toContain("personal account");
    expect(JSON.stringify(all.options)).toContain("before multi-user");
    expect((await read("?group=" + group!.id)).totals.metrics.total_tokens).toBe(12);
    expect(all.options.attribution.account).toContainEqual({ value: teamId, label: "pool@example.org" });
    expect(all.options.attribution.account).toContainEqual({ value: "team-2", label: "team-2" });
    expect((await read("?account=" + teamId)).totals.metrics.total_tokens).toBe(12);
    expect((await read("/days/2026-10-19?payer=system")).totals.metrics.total_tokens).toBe(12);
    expect((await call("list_turn_usage", { account: "personal account" })).turns[0].account).toBe("personal account");
    expect((await call("list_turn_usage", { payer: "before multi-user" })).total).toBe(1);
    expect((await call("summarize_turn_usage", { group: group!.id })).totals.turns).toBe(1);
    await sql`DELETE FROM role_assignments WHERE role_id=${role!.id}`;
    expect((await read()).totals.metrics.total_tokens).toBe(12);
    expect((await call("summarize_turn_usage")).totals.turns).toBe(1);
    expect((await call("list_turn_usage", {}, true)).total).toBe(4);
    expect(metadata).toHaveBeenCalledTimes(1);

    const accountOption = { value: teamId, label: "pool@example.org" };
    await sql`UPDATE sessions SET summary_run=true, agent_owner_user_id=${other!.id} WHERE session_id='secret-session-0'`;
    const payerOnly = await read();
    expect(payerOnly.totals.metrics.total_tokens).toBeNull();
    expect(payerOnly.options.attribution.account).not.toContainEqual(accountOption);
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${person!.id})`;
    service.clearCache();
    const viewAll = await read();
    expect(viewAll.totals.metrics.total_tokens).toBe(36);
    expect(viewAll.options.attribution.account).not.toContainEqual(accountOption);
    await sql`UPDATE session_statistics_facts SET account_kind='team',account_id=${teamId} WHERE session_id='secret-session-2'`;
    service.clearCache();
    expect((await read()).options.attribution.account).toContainEqual(accountOption);
    await sql`UPDATE session_statistics_facts SET account_id='team-2' WHERE session_id='secret-session-2'`;
    await sql`DELETE FROM role_assignments WHERE role_id=${role!.id}`;
    await sql`UPDATE sessions SET agent_owner_user_id=${person!.id} WHERE session_id='secret-session-0'`;
    expect((await read()).options.attribution.account).toContainEqual(accountOption);
    await sql`UPDATE sessions SET agent_owner_user_id=${other!.id} WHERE session_id='secret-session-0'`;
    await sql`UPDATE users SET is_admin=true WHERE id=${person!.id}`;
    expect((await read("?payer=" + person!.id, true)).options.attribution.account).toContainEqual(accountOption);
    await sql`UPDATE users SET is_admin=false WHERE id=${person!.id}`;
    await sql`UPDATE sessions SET summary_run=false WHERE session_id='secret-session-0'`;

    await sql`UPDATE system_settings SET value='{"enabled":false}' WHERE setting_key='multi_user'`;
    expect((await agentRead("limited")).statusCode).toBe(200);
    const denied = await execute("list_turn_usage");
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied.content)).toContain("Usage access denied");
    expect(JSON.stringify(denied.content)).not.toMatch(/secret-session|Private plans|private@example.org/);
    await sql`UPDATE users SET is_admin=true WHERE id=${person!.id}`;
    const admin = await execute("list_turn_usage");
    expect(admin.isError).toBeFalsy();
    expect(JSON.parse((admin.content[0] as { text: string }).text).total).toBe(4);
    await sql`UPDATE sessions SET summary_run=true, agent_owner_user_id=${other!.id} WHERE session_id='secret-session-0'`;
    const payerScope = {
      query: { period: "week" as const, anchor: "2026-10-19", payer: String(person!.id) },
      timezone: "UTC", asOf: now().toISOString(), day: null,
      access: { restricted: true, allowedFolderIds: ["secret-folder"] },
      visibleFolders: [{ id: "secret-folder", name: "Private plans", parentFolderId: null }],
      viewer: { id: String(person!.id), all: true },
    };
    expect((await repository.readMetadata(payerScope)).sessions).toEqual([]);
    expect((await repository.readMetadata({
      ...payerScope, access: { restricted: false, allowedFolderIds: [] },
    })).sessions.map(session => session.sessionId)).toEqual(["secret-session-0"]);
  } finally {
    await app.close();
    await h.cleanup();
  }
}, 180000);

it("keeps cross-midnight material with its paid turn and hides private source keys", async () => {
  const h = await createFullSchemaPostgresHarness();
  const { sql } = h;
  const now = () => new Date("2026-10-19T12:00:00Z");
  const catalog = sampleModelCatalogStore();
  const repository = new SessionStatisticsRepository(createFolderContentSqlAdapter(sql as unknown as LivePostgresSql));
  const service = new SessionStatisticsDailyService(async () => repository, catalog, now);
  service.close();
  try {
    const [user] = await sql`INSERT INTO users(email) VALUES ('payer@test') RETURNING id`;
    await sql`INSERT INTO folders(id,name) VALUES ('private','Private')`;
    await sql`INSERT INTO sessions(session_id,created_by_user_id,registered_starter_user_id,folder_id,created_at)
      VALUES ('s',${user!.id},${user!.id},'private','2026-10-18T23:00:00Z')`;
    await sql`UPDATE system_settings SET value=${sql.json({ state: "ready", normalization_version: 1, covered_since: "2026-10-18T00:00:00Z" })}
      WHERE setting_key=${SESSION_STATISTICS_PROJECTION_SETTING_KEY}`;
    let seq = 0;
    for (const account of ["first", "second"]) {
      const before = account === "first" ? "2026-10-18T23:59:00Z" : "2026-10-19T01:00:00Z";
      const identity = {
        output_command_id: account,
        input_id: account,
        usage_snapshot: {
          schema_version: 1,
          backend: "claude",
          provider: "claude",
          requested_model: "claude-model-a",
          preset_id: null,
          provider_attribution: "configured_alias",
        },
      };
      const emit = async (type: string, fields: object, time = before) => {
        const envelope = {
          session_id: "s",
          stream_id: "stream",
          source_seq: ++seq,
          event_type: type,
          created_at: time,
          payload: { type, ...identity, ...fields },
          searchable_text: null,
          semantic_dedupe_key: null,
          session_effect: null,
          payload_hash: "hash",
        };
        await applySessionStatisticsProjection(sql as unknown as EventIngressQuerySql, {
          envelope,
          eventId: seq,
          modelCatalog: catalog,
        });
      };
      await emit("input_material_manifest", {
        execution_input: {
          command_id: account,
          parts: [
            {
              category: "user_prompt",
              source_key: "private/" + account,
              raw_chars_utf16: account === "first" ? 8 : 24,
              approximate_tokens: 2,
              estimate_source: "manifest",
            },
          ],
        },
      });
      await emit("tool_start", { tool_use_id: account });
      await emit(
        "complete",
        {
          model: "claude-model-a",
          usage_account_id: account,
          usage: {
            input_tokens: 10,
            output_tokens: 2,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
        account === "first" ? "2026-10-19T00:01:00Z" : "2026-10-19T01:02:00Z",
      );
    }
    const day = "2026-10-19";
    const request = {
      day,
      query: { period: "week" as const, anchor: day },
      timezone: "UTC",
      asOf: now().toISOString(),
      access: { restricted: true, allowedFolderIds: [] },
      visibleFolders: [],
    };
    for (const all of [false, true]) {
      const input = { ...request, viewer: { id: user!.id, all } };
      const detail = await service.getDay(input);
      expect(detail.tool_calls).toBe(2);
      expect(JSON.stringify(detail)).not.toContain("private/");
      const filtered = await service.getDay({ ...input, query: { ...input.query, account: "first" } });
      expect(filtered.totals.metrics.total_tokens).toBe(12);
      expect(filtered.tool_calls).toBe(1);
      expect(filtered.input_material.observed_chars_utf16).toBe(8);
      expect(JSON.stringify(filtered)).not.toContain("private/");
    }
    const readable = {
      ...request,
      viewer: { id: user!.id, all: true },
      access: { restricted: false, allowedFolderIds: [] },
      visibleFolders: [{ id: "private", name: "Private", parentFolderId: null }],
    };
    const detail = await service.getDay(readable);
    expect(JSON.stringify(detail)).toContain("private/first");
    const filtered = await service.getDay({ ...readable, query: { ...readable.query, account: "first" } });
    expect(JSON.stringify(filtered)).toContain("private/first");
    expect(JSON.stringify(filtered)).not.toContain("private/second");
  } finally {
    await h.cleanup();
  }
}, 90000);
