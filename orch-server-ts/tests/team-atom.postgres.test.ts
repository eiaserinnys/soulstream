import { registerSessionHistoryRoutes } from "../src/session/session_history_routes.js";
import { createSessionResourceAccessProvider } from "../src/session/session_resource_access.js";
import { createLiveSessionHistoryProvider } from "../src/runtime/live_session_history_provider.js";
import { isPersistentJevCandidatesDebugEvent } from "@soulstream/wire-schema/persistent-jev-candidates";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { encodeArchive, decodeArchive } from "../src/archive/archive_format.js";
import { createPersistentContextService } from "../src/persistent-context/persistent_context_service.js";
import { createPersistentContextCandidateRepositories } from "../src/persistent-context/persistent_context_candidates.js";
import { PersonalMatches } from "../src/persistent-context/personal_matches.js";
import { SessionStoryReadRepository } from "../src/control_plane/repositories/session_story_read_repository.js";
import type { LivePostgresSql, LiveSearchSql } from "../src/runtime/live_db_sql.js";
import * as atomKeys from "../src/atom/atom_person_keys.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import {
  readSteeringDeliveryInvokers,
  recordSteeringDeliveryInvoker,
  setSteeringExecutionTurn,
} from "../src/session/steering_delivery_invoker.js";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { createSandboxSessionMcpToken } from "@soulstream/mcp-contract";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { resolveAgentEffectivePermission, sessionToolOwner } from "../src/session/agent_effective_permission.js";
import { registerMcpHostRoutes } from "../src/mcp/mcp_host_routes.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { it, expect, vi } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerTeamSearch } from "../src/cogito/team_search_routes.js";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import { buildNodeSnapshot } from "../src/mcp_central/node_snapshot.js";
import { searchSessions } from "../src/search/team_sessions.js";
import { teamSearch, type SearchDependencies } from "../src/search/team_search.js";

it("uses only the caller's key and keeps local sources on failures and shared runs", async () => {
  const db = await openIsolatedPostgres();
  const logs: string[] = [];
  const audit = vi.fn();
  const app = Fastify({
    logger: {
      stream: {
        write(line: string) {
          logs.push(line);
        },
      },
    },
  });
  const { sql } = db;
  try {
    const url = "https://atom.test",
      issuer = "https://issuer.test";
    let enabled = true;
    await sql`INSERT INTO atom_connection(server_url,admin_key) VALUES (${url}, 'test-admin')`;
    const users = await sql<{ id: string }[]>`INSERT INTO users(email) VALUES
      ('alice@test.local'),('bob@test.local'),('owner@local'),('missing@test.local'),('off@test.local'),
      ('alias@test.local'),('disabled@test.local') RETURNING id`;
    const [a, b, local, missing, off, alias, disabled] = users.map((u) => u.id) as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    await sql`UPDATE users SET disabled=true WHERE id=${disabled}`;
    await sql`INSERT INTO folders(id,name) VALUES ('private','Private')`;
    await sql`INSERT INTO markdown_documents(id,folder_id,title) VALUES ('doc','private','needle')`;
    const people = [a, b, off].map((id) => ({
      id: randomUUID(),
      email: id + "@example.test",
      role: "editor",
      access_scope: "branches",
      is_active: id !== off,
      identities: (id === a ? [a, alias] : [id]).map((subject) => ({ subject, issuer, confirmed: true })),
    }));
    const keys: Array<{ id: string; secret: string; owner_user_id: string }> = [];
    const sent: string[] = [];
    let atomCalls = 0;
    let mode = "ok";
    vi.stubGlobal("fetch", async (target: string, opts: RequestInit) => {
      atomCalls++;
      const path = new URL(target).pathname;
      const body = JSON.parse(String(opts.body ?? "{}"));
      if (path.endsWith("/people")) return Response.json(people);
      if (path.endsWith("/keys")) {
        if (!opts.method) return Response.json(keys);
        const key = {
          ...body,
          id: randomUUID(),
          secret: "SECRET-" + randomUUID(),
          api_managed: true,
          is_active: true,
        };
        keys.push(key);
        return Response.json(key);
      }
      const key = new Headers(opts.headers).get("x-api-key")!;
      sent.push(key);
      if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 450));
      const index = people.findIndex((p) => p.id === keys.find((k) => k.secret === key)?.owner_user_id);
      if (
        path !== "/mcp" ||
        index < 0 ||
        body.params.name !== "search_cards" ||
        body.params.arguments.query !== "needle" ||
        body.params.arguments.limit !== 10 ||
        body.params.arguments.strategy !== "strict"
      )
        return new Response(null, { status: 400 });
      const rows = Array.from({ length: 10 }, (_, i) => ({
        card_id: index + "-" + i,
        title: "Atom " + index,
        node_id: "n",
        snippet: "snippet",
        node_path: ["folder"],
        ...(i === 0 ? {} : { may_be_out_of_date: i === 1 }),
      }));
      const text = mode === "ok" ? JSON.stringify(rows) : "private error";
      return Response.json({ result: { isError: mode === "error", content: [{ type: "text", text }] } });
    });
    const access = () => ({ restricted: true, allowedFolderIds: ["private"] });
    const deps: SearchDependencies = {
      sql,
      atom: {
        issuer,
        sql: async () => sql as unknown as LivePostgresSql,
        config: async () => ({ atom_enabled: enabled, atom_server_url: url }),
      },
      cards: async () => ({ searchCards: async () => ({ results: [] }) }),
      sessions: { search: async () => ({ session_results: [] }) },
    } as unknown as SearchDependencies;
    registerTeamSearch(app, {
      ...deps,
      access,
      person: async (r) => ({ id: String(r.headers.person), isAdmin: false }),
    });
    const workerToken = "test-worker-token";
    registerMcpHostRoutes(app, {
      authBearerToken: workerToken,
      nodeCredentials: { resolve: (token: string) => token === workerToken ? { node_id: "local" } : null },
      cluster: { readSession: async () => ({ node_id: "local", agent_id: "agent" }) },
      resolveSessionOwner: async () => ({
        ownerEmail: "alice@test.local",
        access: { ...access(), policy: { visible: ["private"], allows: (id: string) => id === "private" } },
      }),
      resolveOwnerAccess: async () => ({ restricted: false, allowedFolderIds: [] }),
      cards: {},
      teamSearch: deps,
      sessions: { cogito: { accessProvider: { resolveAccess: () => ({ restricted: false }) } } },
    } as unknown as McpHostOptions);
    registerAgentProfileRoutes(app, {
      setSteeringTurn: (_request, turn) => setSteeringExecutionTurn(sql, { ...turn, nodeId: "local" }),
      async turnAccess(sessionId, _node, deliveries) {
        const invokers = await readSteeringDeliveryInvokers(sql, sessionId, deliveries ?? []);
        const permission = await resolveAgentEffectivePermission(sql, sessionId, undefined, invokers);
        return {
          nonAdminOwner: permission.access.restricted,
          profileAllowListed: false,
          scopedSteering: sessionToolOwner(permission, invokers.length > 0)?.scopedSteering,
        };
      },
    } as Parameters<typeof registerAgentProfileRoutes>[1]);
    await sql`INSERT INTO folders(id,name) VALUES ('hidden','Hidden')`;
    await sql`INSERT INTO markdown_documents(id,folder_id,title) VALUES ('hidden-doc','hidden','needle')`;
    const hostSearch = (id: string, sandbox?: string) => app.inject({
      method: "POST",
      url: "/api/mcp/host/search_team",
      headers: {
        authorization: "Bearer " + workerToken,
        "x-soulstream-node-id": "local",
        ...(sandbox ? { "x-soulstream-session-authorization": "Bearer " + sandbox } : {}),
      },
      payload: { args: { query: "needle" }, context: { principal: "internal", node_id: "local", caller_session_id: id } },
    });
    async function get(person: string, reason: string | null = null) {
      const res = await app.inject({ url: "/api/team-search?q=needle&limit=4", headers: { person } });
      expect(res.body).not.toMatch(/SECRET-|private error/);
      const data = res.json();
      expect(data.sources).toContainEqual({ kind: "atom", status: reason ? "partial" : "complete", reason });
      expect(data.results).toContainEqual(expect.objectContaining({ id: "doc" }));
      return data.results;
    }
    const empty = await app.inject({ url: "/api/team-search?q=%20", headers: { person: a } });
    expect(empty.json().sources[0]).toEqual({ kind: "atom", status: "complete", reason: "empty_query" });
    expect(keys).toHaveLength(0);
    expect((await get(a)).slice(0, 2)).toMatchObject([
      { id: "0-0", may_be_out_of_date: false },
      { id: "0-1", may_be_out_of_date: true, path: ["folder"] },
    ]);
    expect((await get(b))[0].id).toBe("1-0");
    expect(sent).toEqual(keys.map((k) => k.secret));
    await get(local, "local_owner");
    await get(missing, "no_link");
    await get(off, "atom_person_off");
    await get(alias, "duplicate");
    await get(disabled, "person_off");
    enabled = false;
    await get(a, "disconnected");
    enabled = true;
    await sql`UPDATE atom_person_keys SET server_url='https://old.test' WHERE user_id=${b}`;
    await get(b, "server_changed");
    await sql`UPDATE atom_person_keys SET admin_off_at=now() WHERE user_id=${b}`;
    await get(b, "admin_off");
    expect(sent).toHaveLength(2);
    for (mode of ["error", "malformed"]) await get(a, "unavailable");
    mode = "ok";
    mode = "slow";
    const expired = await teamSearch(
      deps,
      access(),
      false,
      "needle",
      10,
      AbortSignal.timeout(300),
      Date.now() + 5000,
      async () => ({ id: a }),
    );
    expect(expired.sources[0]?.reason).toBe("timeout");
    expect(expired.results.some((r) => r.id === "doc")).toBe(true);
    mode = "ok";
    expect(sent).toHaveLength(5);
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${b})`;
    await sql`INSERT INTO sessions(session_id,agent_id,folder_id,created_by_user_id,caller_session_id,pas_kind)
      VALUES ('one','agent','private',${a},null,null),('none','agent','private',${a},'team',null),
      ('team','agent','private',${a},null,'team'),('parent','agent','private',${b},null,null),
      ('child','agent','private',${a},'parent',null)`;
    await sql`UPDATE sessions SET registered_starter_user_id=created_by_user_id
      WHERE session_id IN ('one','parent')`;
    async function tool(callerSessionId: string, reason: string | null) {
      const result = await executeMcpTool(
        {
          audit: { recordSearch: audit },
          teamSearch: deps,
          sessions: { cogito: { accessProvider: { resolveAccess: access } } },
        } as unknown as Parameters<typeof executeMcpTool>[0],
        "search_team",
        { query: "needle" },
        { principal: "internal", callerSessionId } as Parameters<typeof executeMcpTool>[3],
      );
      expect(JSON.stringify(result)).not.toContain("SECRET-");
      const data = JSON.parse(String(result.content[0]!.text));
      expect(data.sources[0].reason).toBe(reason);
      expect(data.results.some((r: { id: string }) => r.id === "doc")).toBe(true);
      expect(data.results.filter((r: { kind: string }) => r.kind === "atom").length).toBe(reason ? 0 : 9);
    }
    const scoped = await hostSearch("none");
    expect(scoped.statusCode).toBe(200);
    expect(scoped.json().structuredContent.results.map((hit: { id: string }) => hit.id)).toEqual(["doc"]);
    const sandboxId = randomUUID();
    const denied = await hostSearch(sandboxId, createSandboxSessionMcpToken(sandboxId, workerToken));
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ detail: "Tool unavailable to restricted sessions" });
    await tool("one", null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "team.search", itemIds: expect.arrayContaining(["0-0"]) }),
      undefined,
    );
    const count = sent.length;
    await tool("none", "shared_run");
    await tool("team", "shared_run");
    for (const sessionId of ["team", "none"]) {
      const delivery = "steer-" + sessionId;
      await sql`UPDATE sessions SET node_id='local', execution_registration_id='active' WHERE session_id=${sessionId}`;
      await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
        VALUES (${delivery},${sessionId},${delivery},'human_live_steer','user_message','fixture')`;
      await recordSteeringDeliveryInvoker(sql, delivery, { actorUserId: a }, true);
      expect(
        await setSteeringExecutionTurn(sql, {
          sessionId,
          nodeId: "local",
          registrationId: "active",
          turnId: delivery,
          deliveryIds: [delivery],
        }),
      ).toBe(true);
      await tool(sessionId, "shared_run");
    }
    await sql`UPDATE users SET is_admin=true WHERE id=${a}`;
    await sql`SELECT session_register('unattributed','local','agent',NULL,'claude','test',NULL,'idle',now(),now())`;
    const [registered] =
      await sql`UPDATE sessions SET folder_id='private' WHERE session_id='unattributed' RETURNING created_by_user_id`;
    expect(registered?.created_by_user_id).toBe(a);
    await tool("unattributed", "shared_run");
    await sql`UPDATE sessions SET metadata='[{"type":"caller_info","value":{"source":"system"}},
      {"type":"caller_info","value":{"email":"alice@test.local"}}]' WHERE session_id='unattributed'`;
    await tool("unattributed", "shared_run");
    for (const withBackend of [false, true]) {
      const sessionId = withBackend ? "unattributed-with-backend" : "unattributed-empty";
      await sql`SELECT session_register(${sessionId},'local','agent',NULL,'claude','test',NULL,'idle',now(),now())`;
      await sql`UPDATE sessions SET folder_id='private' WHERE session_id=${sessionId}`;
      if (withBackend) {
        await sql`SELECT session_apply_metadata_entry(${sessionId},
          '{"type":"model_backend","value":"claude"}', NULL, now())`;
      }
      await sql`SELECT session_apply_metadata_entry(${sessionId},
        '{"type":"caller_info","value":{"source":"browser","email":"alice@test.local"}}', NULL, now())`;
      const before = atomCalls;
      await tool(sessionId, "shared_run");
      expect(atomCalls).toBe(before);
    }
    await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
      VALUES ('session','one',ARRAY[${b}]::uuid[],'{}'),('session','child',ARRAY[${a}]::uuid[],'{}')`;
    await tool("one", "shared_run");
    await tool("child", "shared_run");
    await sql`DELETE FROM steering_launch_invokers WHERE launch_id='one'`;
    const [role] = await sql<{ id: string }[]>`INSERT INTO roles(name) VALUES ('Viewer') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','private','view')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${b})`;
    await tool("one", "shared_folder");
    expect(sent).toHaveLength(count);
    await sql`SELECT session_register_with_model_preset('admin-run','local','agent',NULL,'claude','test',NULL,'idle',
      now(),now(),NULL,true,false,NULL,NULL,NULL,NULL,NULL,'alice@test.local')`;
    await sql`UPDATE sessions SET folder_id='private', metadata='[{"type":"caller_info","value":{"email":"alice@test.local"}}]'
      WHERE session_id='admin-run'`;
    await sql`DELETE FROM role_assignments WHERE role_id=${role!.id}`;
    await tool("admin-run", null);
    expect(sent).toHaveLength(count + 1);
    expect(sent.slice(2).every((key) => key === keys[0]!.secret)).toBe(true);
    await sql`UPDATE sessions SET execution_registration_id='active' WHERE session_id='admin-run'`;
    await sql`UPDATE users SET is_admin=true WHERE id=${b}`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT roles.id,'agent_profile',profiles.principal_id FROM roles CROSS JOIN agent_profiles profiles
      WHERE roles.system_key='admin' AND profiles.agent_id='agent' ON CONFLICT DO NOTHING`;
    const deliveryIds = ["admin-steer", "bob-steer"];
    for (const [delivery, user] of [[deliveryIds[0]!, a], [deliveryIds[1]!, b]] as const) {
      await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
        VALUES (${delivery},'admin-run',${delivery},'human_live_steer','user_message','fixture')`;
      await recordSteeringDeliveryInvoker(sql, delivery, { actorUserId: user }, true);
    }
    const admitted = await app.inject({
      url: "/api/agent-profiles/runtime?turn_session=admin-run&delivery_id=admin-steer&delivery_id=bob-steer",
      headers: { "x-soulstream-node-id": "local" },
    });
    expect(admitted.json()).toMatchObject({ nonAdminOwner: false, scopedSteering: false });
    const bound = await app.inject({
      method: "POST",
      url: "/api/agent-profiles/runtime/steering-turn",
      payload: { sessionId: "admin-run", registrationId: "active", turnId: "mixed-turn", deliveryIds },
    });
    expect(bound.statusCode).toBe(204);
    const beforeMixedTurn = atomCalls;
    await tool("admin-run", "shared_run");
    expect(atomCalls).toBe(beforeMixedTurn);
    for (const source of ["external", "external_mcp"]) {
      await sql`UPDATE session_deliveries SET source=${source} WHERE delivery_id=${deliveryIds[0]!}`;
      expect(await setSteeringExecutionTurn(sql, {
        sessionId: "admin-run",
        nodeId: "local",
        registrationId: "active",
        turnId: source,
        deliveryIds: [deliveryIds[0]!],
      })).toBe(true);
      await tool("admin-run", "shared_run");
      expect(atomCalls).toBe(beforeMixedTurn);
    }
    const snapshot = await buildNodeSnapshot(sql as unknown as LivePostgresSql, "local");
    expect(
      JSON.stringify([snapshot, logs, audit.mock.calls, await sql`SELECT * FROM audit_entries`]),
    ).not.toMatch(/SECRET-|private error|Atom 0|Atom 1/);
    await sql`INSERT INTO sessions(session_id,folder_id,display_name) SELECT concat('match',i),'private','uniquephrase' FROM generate_series(1,11) i`;
    for (const lexical of [true, false]) {
      const provider = {
        search: async ({ top_k }: { top_k: number }) => ({
          session_results: lexical
            ? Array.from({ length: top_k }, (_, i) => ({
                session_id: "match" + (i + 1),
                folder_id: "private",
              }))
            : [],
        }),
      };
      const matches = await searchSessions(
        sql,
        provider as unknown as SearchDependencies["sessions"],
        "uniquephrase",
        ["private"],
        new AbortController().signal,
        Date.now() + 5000,
        "match1",
      );
      expect(matches.results).toHaveLength(10);
      expect(matches.results.map((r) => r.id)).not.toContain("match1");
    }
  } finally {
    vi.unstubAllGlobals();
    await app.close();
    await db.cleanup();
  }
}, 60000);

it("checks the pending sender and private stream before any personal key use", async () => {
  const db = await openIsolatedPostgres(),
    { sql } = db;
  const call = vi.spyOn(atomKeys, "callAtomAsPerson");
  try {
    const [owner, other] = await sql<
      { id: string }[]
    >`INSERT INTO users(email) VALUES ('owner@test.local'),('other@test.local') RETURNING id`;
    const a = owner!.id,
      b = other!.id;
    await sql`INSERT INTO folders(id,name) VALUES ('private','Private'),('hidden','Hidden')`;
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Viewer') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','private','view')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${a})`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${a})`;
    await sql`INSERT INTO sessions(session_id,agent_id,folder_id,created_by_user_id,registered_starter_user_id,agent_owner_user_id,metadata)
      VALUES ('pas','agent','private',${a},${a},${a},'[{"type":"persistent_session","value":{"enabled":true}},{"type":"persistent_settings","value":{"show_jev_candidates":true}}]')`;
    await sql`INSERT INTO markdown_documents(id,folder_id,title) VALUES ('visible','private','needle'),('doc','hidden','needle HIDDEN')`;
    await sql`INSERT INTO pages(id,folder_id,title) VALUES ('page','hidden','HIDDEN')`;
    await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES ('block','page','x','needle HIDDEN')`;
    await sql`INSERT INTO cards(id,folder_id,title,position_key,status) VALUES ('card','hidden','needle HIDDEN','x','done')`;
    let id = 1;
    for (const [delivery, user] of [
      ["own", a],
      ["other", b],
      ["external", a],
      ["missing", null],
      ["none", null],
    ] as const) {
      await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
        VALUES (${delivery},'pas',${delivery},'human_live_steer',${delivery === "external" ? "external" : "user_message"},'fixture')`;
      if (user) await recordSteeringDeliveryInvoker(sql, delivery, { actorUserId: user }, true);
      await sql`INSERT INTO events(session_id,id,event_type,payload) VALUES ('pas',${id++},'user_message',${sql.json({ input_id: delivery, delivery_id: delivery === "none" ? null : delivery })})`;
    }
    const factory = { open: async () => ({ sql: sql as unknown as LiveSearchSql, close: async () => {} }) };
    const personalMatches = new PersonalMatches(),
      logs = vi.fn(),
      receive = vi.fn();
    const candidates = createPersistentContextCandidateRepositories({
      teamAccess: async () => ({
        restricted: true,
        allowedFolderIds: ["private"],
        policy: await readFolderPolicy(sql, a),
      }),
      searchDbConnectionFactory: factory,
      storyReads: new SessionStoryReadRepository(sql, factory),
    });
    const deps = {
      sql,
      atom: { secret: "SECRET-KEY" },
      cards: async () => new CardMcpReadService(createFolderContentSqlAdapter(sql as unknown as LivePostgresSql)),
      sessions: { search: async () => ({ session_results: [] }) },
    } as unknown as SearchDependencies;
    const bodies: string[] = [];
    const marker = "SECRET-KEY";
    const service = createPersistentContextService({
      candidates,
      teamSearch: deps,
      personalMatches,
      typesafeApiKey: "configured",
      logMissingInput: logs,
      logNullReason: logs,
      logFinished: logs,
      fetchImpl: async (_, init) => {
        bodies.push(String(init?.body));
        return Response.json({
          answers: Object.fromEntries(
            Object.keys(JSON.parse(String(init?.body)).questions).map((k) => [
              k,
              { score: k.startsWith("personal") ? 3 : 2 },
            ]),
          ),
        });
      },
    });
    const run = (inputId = "own") =>
      service.evaluatePersistentCandidates({
        sessionId: "pas",
        inputId,
        request: "needle",
        deadlineAt: Date.now() + 5000,
        signal: new AbortController().signal,
      });
    await run();
    personalMatches.subscribe("pas", a, receive);
    for (const input of ["missing", "none", "external", "other"]) await run(input);
    await sql`UPDATE users SET is_admin=true WHERE id=${b}`;
    await run("other");
    await sql`UPDATE users SET is_admin=false WHERE id=${b}`;
    await sql`UPDATE sessions SET metadata=jsonb_set(metadata,'{1,value,show_jev_candidates}','false') WHERE session_id='pas'`;
    await run();
    await sql`UPDATE sessions SET metadata=jsonb_set(metadata,'{1,value,show_jev_candidates}','true') WHERE session_id='pas'`;
    expect(call).not.toHaveBeenCalled();
    call.mockResolvedValue({
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify([
              {
                card_id: "private-id",
                node_id: null,
                title: "PRIVATE-TITLE",
                snippet: "PRIVATE-LINE",
                node_path: ["PRIVATE-PATH"],
              },
            ]),
          },
        ],
      },
    } as never);
    expect(
      await candidates.readSessionAndBoundedCandidates("pas", "own", new AbortController().signal, Date.now() + 5000),
    ).toMatchObject({ deliveryId: "own", showPersonal: true, sessionIsPersistent: true });
    expect(await (await import("../src/mcp/identify.js")).identify(deps, "pas", "own")).toEqual({ id: a });
    const saved = await run();
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]![1]).toBe(a);
    expect(receive.mock.calls[0]?.[0]).toMatchObject({
      input_id: "own",
      matches: [{ card_id: "private-id", score: 3 }],
    });
    expect(saved.observation?.top_raw_score).toBe(2);
    const header = {
      format: 1 as const,
      sessionId: "pas",
      partSeq: 1,
      firstEventId: 6,
      lastEventId: 6,
      eventCount: 1,
      factCount: 0,
      columns: { events: ["payload"], session_statistics_facts: [] },
    };
    const payload = { type: "debug", kind: "persistent_jev_candidates", observation: saved.observation };
    const archive = await decodeArchive(
      await encodeArchive({ header, events: [JSON.stringify([payload])], facts: [] }),
      header,
    );
    expect(archive.events.join("")).not.toMatch(/PRIVATE-|private-id|personal-/);
    expect(JSON.stringify([saved, logs.mock.calls])).not.toMatch(/PRIVATE-|private-id|personal-/);
    expect(bodies.join(" ")).not.toMatch(/HIDDEN|PRIVATE-PATH|private-id/);
    expect(bodies.at(-1)).toContain("PRIVATE-LINE");
    expect(bodies.join(" ")).not.toContain(marker);
    expect(JSON.stringify(receive.mock.calls)).not.toContain("PRIVATE-PATH");
    personalMatches.subscribe("pas", a, () => {
      throw Error("closed");
    });
    expect((await run()).observation?.selected).toHaveLength(1);
    call.mockRejectedValueOnce(Error("offline"));
    expect((await run()).observation?.selected).toHaveLength(1);
    call.mockClear();
    await sql`UPDATE sessions SET pas_kind='team',agent_owner_user_id=null WHERE session_id='pas'`;
    expect((await run()).observation?.selected).toHaveLength(1);
    await sql`UPDATE sessions SET pas_kind=null,agent_owner_user_id=${a} WHERE session_id='pas'`;
    // Before sharing, the owner can recall documents and pages across folders.
    const [extra] = await sql`INSERT INTO roles(name) VALUES ('Owner only') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
      VALUES (${extra!.id},'folder','hidden','view')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      VALUES (${extra!.id},'user',${a})`;
    const unshared = await run();
    expect(unshared.observation?.selected).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "document", document_id: "doc" }),
      expect.objectContaining({ kind: "page", page_id: "page" }),
    ]));
    call.mockClear();
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${b})`;
    const shared = await run();
    expect(call).not.toHaveBeenCalled();
    const debug = { ...payload, observation: shared.observation };
    expect(isPersistentJevCandidatesDebugEvent(debug)).toBe(true);
    expect(shared.observation?.selected).toEqual([expect.objectContaining({ document_id: "visible" })]);
    const [savedRow] = await sql`INSERT INTO events(session_id,id,event_type,payload)
      VALUES ('pas',6,'debug',${sql.json(JSON.parse(JSON.stringify(debug)))}) RETURNING payload`;
    expect(JSON.stringify(savedRow!.payload)).not.toContain("HIDDEN");

    const viewer = await readFolderPolicy(sql, b);
    expect(viewer.allows("private", "view")).toBe(true);
    expect(viewer.allows("hidden", "view")).toBe(false);
    const history = createLiveSessionHistoryProvider({
      sqlResolver: { resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} },
    });
    const app = Fastify();
    registerSessionHistoryRoutes(app, {
      provider: history,
      closeAfterHistorySync: true,
      accessProvider: createSessionResourceAccessProvider({
        accessProvider: { resolveAccess: () => ({ restricted: true, policy: viewer, allowedFolderIds: viewer.visible }) },
        repository: {
          getSessionAccessRecord: async sessionId => {
            const [row] = await sql`SELECT folder_id FROM sessions WHERE session_id=${sessionId}`;
            return row ? { sessionId, folderId: row.folder_id } : null;
          },
          listFoldersForAccess: async () => sql<{ id: string }[]>`SELECT id FROM folders`,
        },
      }),
    });
    const replay = await app.inject("/api/sessions/pas/events?lastEventId=5");
    await app.close();
    expect(replay.statusCode).toBe(200);
    expect(replay.body).toContain("persistent_jev_candidates");
    expect(replay.body).toContain("visible");
    expect(replay.body).not.toContain("HIDDEN");
  } finally {
    call.mockRestore();
    await db.cleanup();
  }
}, 30000);
