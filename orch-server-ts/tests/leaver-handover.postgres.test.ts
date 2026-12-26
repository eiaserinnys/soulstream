import type { FastifyRequest } from "fastify";
import { createSessionResourceAccessProvider } from "../src/session/session_resource_access.js";
import { createLiveDbCatalogRepository } from "../src/runtime/live_db_catalog_repository.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import { requireTurn } from "../src/session/turn_access.js";
import { isEligibleBoardSessionForFolder } from "../src/session/card_board_connections.js";
import { PersistentReportService } from "../src/session/persistent_report_service.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { registerPageYjsHostOperationRoutes } from "../src/page/page_host_operations.js";
import { PageRepository } from "../src/page/page_repository.js";
import { PageYjsService } from "../src/page/page_service.js";
import { mutateCardRouteBody, type CardRouteBodyOptions } from "../src/cards/card_route_body.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { SqlRecurringJobRepository } from "../src/recurring-jobs/repository.js";
import { schedulerActorFor } from "../src/recurring-jobs/dispatch_guards.js";
import { createAgentOwnerAccessChange } from "../src/admin/agent_owner_access_change.js";
import { registerAdminUsersRoutes } from "../src/admin/admin_users_routes.js";
import {
  createIdentityAwareAdminUsersRepository,
  createLiveAdminUsersRouteProvider,
} from "../src/runtime/live_admin_users_route_provider.js";
import { resolverFor } from "./sql_test_helpers.js";
import { readFolderPolicy } from "../src/board/folder_policy.js";
import { createPersistentContextCandidateRepositories } from "../src/persistent-context/persistent_context_candidates.js";
import type { LiveSearchSql } from "../src/runtime/live_db_sql.js";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SessionStoryReadRepository } from "../src/control_plane/repositories/session_story_read_repository.js";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerAgentOwnersRoutes } from "../src/admin/agent_owners_routes.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { registerMcpHostRoutes } from "../src/mcp/mcp_host_routes.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { createLiveAgentProfileRepository } from "../src/runtime/live_agent_profile_repository.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";

it("replaces only a transferred PAS starter and preserves creator history", async () => {
  const db = await openIsolatedPostgres();
  const sql = db.sql as unknown as LivePostgresSql;
  const app = Fastify();
  try {
    const [old, next] = await db.sql`INSERT INTO users(email,disabled,is_admin)
      VALUES ('old@example.test',true,false),('next@example.test',false,false) RETURNING id`;
    await db.sql`INSERT INTO sessions(session_id,created_by_user_id,agent_owner_user_id,metadata)
      VALUES ('pas',${old!.id},${old!.id},'[{"type":"persistent_session","value":{"enabled":true}}]')`;
    const boardSql = createFolderContentSqlAdapter(sql);
    const reports = new PersistentReportService(boardSql, () => {});
    registerAgentOwnersRoutes(app, {
      broadcastAccessChange: () =>
        reports.syncActiveBoards((message) => {
          throw Error(message);
        }),
      roleSql: async () => sql,
      currentEmail: () => "next@example.test",
      isAdminEmail: () => true,
    });
    await db.sql`INSERT INTO folders(id,name,created_by_user_id) VALUES ('open','Open',${next!.id}),('private','Private',${old!.id})`;
    const [role] = await db.sql`INSERT INTO roles(name) VALUES ('New owner access') RETURNING id`;
    await db.sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','open','edit')`;
    await db.sql`INSERT INTO role_assignments(principal_kind,principal_id,role_id) VALUES ('user',${next!.id},${role!.id})`;
    await db.sql`INSERT INTO cards(id,title,folder_id,position_key,created_by_user_id)
      VALUES ('hidden','Hidden','private','a',${old!.id}),('visible','Visible','open','a',${next!.id})`;
    await db.sql`INSERT INTO events(session_id,id,event_type,payload,searchable_text) VALUES ('pas',1,'user_message','{"input_id":"input"}','previous conversation')`;
    await db.sql`UPDATE sessions SET folder_id='open' WHERE session_id='pas'`;
    await db.sql`UPDATE cards SET review_session_id='pas',status='review' WHERE id IN ('visible','hidden')`;
    const before = await readFolderPolicy(sql, next!.id);
    const pages = new PageYjsService({ repository: new PageRepository(resolverFor(sql)) });
    app.addHook("onClose", async () => pages.close());
    for (const [id, folder] of [
      ["secret-page", "private"],
      ["visible-page", "open"],
    ] as const) {
      await pages.createPage({
        page: { id, title: id, dailyDate: null },
        actor: { actorKind: "user", actorUserId: "next@example.test" },
        idempotencyKey: "create_page:next:" + id,
      });
      await db.sql`UPDATE pages SET folder_id=${folder} WHERE id=${id}`;
    }
    registerPageYjsHostOperationRoutes(app, {
      service: pages,
      nodeCredentials: null,
      authBearerToken: "fixture",
      resolveContextAccess: async (id) => (await resolveAgentEffectivePermission(sql, id)).access,
    });
    expect(before.allows("private", "view")).toBe(false);
    const response = await app.inject({
      method: "POST",
      url: "/api/admin/agent-owners/hand-over",
      payload: { kind: "persistent_session", id: "pas", owner_user_id: next!.id },
    });
    expect(response.statusCode, response.body).toBe(204);
    expect(JSON.stringify(await reports.get("pas"))).toContain("Visible");
    expect(await db.sql`SELECT atom_state FROM handovers WHERE ended_at IS NOT NULL AND atom_retry_at IS NULL`).toEqual(
      [{ atom_state: "not_connected" }],
    );
    expect((await app.inject({ url: "/api/admin/handovers" })).json().handovers).toHaveLength(0);
    // Simulate partition expiry in this isolated database. Audit rows are append-only.
    await db.sql`DO $$ DECLARE part regclass; BEGIN
      SELECT tableoid INTO STRICT part FROM audit_entries WHERE action='agent_owner.hand_over';
      EXECUTE format('ALTER TABLE audit_entries DETACH PARTITION %s',part);
    END $$`;
    await db.sql`UPDATE role_entries SET level='use' WHERE role_id=${role!.id}`;
    expect((await resolveAgentEffectivePermission(sql, "pas")).access.policy?.userId).toBe(next!.id);
    const effective = await resolveAgentEffectivePermission(sql, "pas");
    const reads = new SessionReadRepository(db.sql as unknown as SqlClient);
    const userAccess = { restricted: true, allowedFolderIds: ["open"], policy: await readFolderPolicy(sql, next!.id) };
    await requireTurn(userAccess, reads, "pas");
    const resource = createSessionResourceAccessProvider({
      accessProvider: { resolveAccess: () => userAccess },
      repository: createLiveDbCatalogRepository({ sql }).sessionResourceAccessRepository,
    });
    const request = { method: "POST", routeOptions: { url: "/api/sessions/:session_id/respond" } } as FastifyRequest;
    await resource.requireSessionAccess({ request, sessionId: "pas" });
    const page = (page_id: string) =>
      app.inject({
        method: "POST",
        url: "/api/page-yjs/host/get-context-page",
        headers: { authorization: "Bearer fixture" },
        payload: { context_session_id: "pas", page_id },
      });
    expect((await page("secret-page")).statusCode).toBe(404);
    const visible = await page("visible-page");
    expect(visible.statusCode, visible.body).toBe(200);
    const cards = new CardControlPlaneService(createFolderContentSqlAdapter(sql), {
      appendEventTx: async () => {
        throw Error("no writes expected");
      },
    });
    const routes = {
      cardServiceProvider: async () => cards,
      provider: { listFolders: async () => db.sql`SELECT * FROM folders` },
    } as unknown as CardRouteBodyOptions;
    await expect(
      mutateCardRouteBody(
        routes,
        "add_card_comment",
        "hidden",
        { text: "blocked" },
        () => effective.access,
        () => ({ actorKind: "agent", actorSessionId: "pas" }),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
    await db.sql`INSERT INTO sessions(session_id,created_by_user_id,agent_owner_user_id,metadata) VALUES ('ordinary',${old!.id},${next!.id},'[]')`;
    expect((await resolveAgentEffectivePermission(sql, "ordinary")).explain("open").level).toBe("none");
    expect(effective.explain("private").level).toBe("none");
    expect(effective.explain("open").level).toBe("use");
    expect((await readFolderPolicy(sql, next!.id)).allows("private", "view")).toBe(false);
    const factory = { open: async () => ({ sql: db.sql as unknown as LiveSearchSql, close: async () => {} }) };
    const repo = createPersistentContextCandidateRepositories({
      searchDbConnectionFactory: factory,
      storyReads: new SessionStoryReadRepository(db.sql as unknown as SqlClient, factory),
    });
    const raw = await repo.readSessionAndBoundedCandidates(
      "pas",
      "input",
      new AbortController().signal,
      Date.now() + 5000,
    );
    expect(raw.allowedFolderIds).toEqual(["open"]);
    expect(raw.cards.map((card) => card.title)).toEqual(["Visible"]);
    expect((await db.sql`SELECT searchable_text FROM events WHERE session_id='pas'`)[0]?.searchable_text).toBe(
      "previous conversation",
    );
    expect((await db.sql`SELECT created_by_user_id FROM sessions WHERE session_id='pas'`)[0]?.created_by_user_id).toBe(
      old!.id,
    );
    await db.sql`UPDATE role_entries SET level='edit' WHERE role_id=${role!.id}`;
    const [formerRole] = await db.sql`INSERT INTO roles(name) VALUES ('Former access') RETURNING id`;
    await db.sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${formerRole!.id},'folder','private','edit')`;
    await db.sql`INSERT INTO role_assignments(principal_kind,principal_id,role_id) VALUES ('user',${old!.id},${formerRole!.id})`;
    await db.sql`INSERT INTO sessions(session_id,created_by_user_id) VALUES ('recipient',${next!.id}),('former',${old!.id})`;

    const deliveries = new SessionDeliveryRepository(db.sql as unknown as SqlClient);
    for (const disabled of [true, false]) {
      await db.sql`UPDATE users SET disabled=${disabled} WHERE id=${old!.id}`;
      await reports.syncBoard("pas");
      const report = JSON.stringify(await reports.get("pas"));
      expect.soft(report).toContain("Visible");
      expect.soft(report).not.toContain("Hidden");
      expect.soft(await isEligibleBoardSessionForFolder(boardSql, "pas", "open")).toBe(true);
      expect.soft(await isEligibleBoardSessionForFolder(boardSql, "pas", "private")).toBe(false);
      const send = (target: string, sender = "pas") => {
        const id = "handover-" + disabled + "-" + target + "-" + sender;
        return deliveries.register({
          deliveryId: id,
          sourceSessionId: sender,
          targetSessionId: target,
          relationKey: "user_message:" + target + ":" + id,
          completionId: "message:" + id,
          intent: "human_live_steer",
          source: "user_message",
          payloadHash: id,
          payload: { text: "hello", caller_info: { source: "agent", caller_session_id: sender } },
        });
      };
      await expect.soft(send("recipient")).resolves.toMatchObject({ inserted: true });
      await expect.soft(send("pas", "recipient")).resolves.toMatchObject({ inserted: true });
      await expect.soft(send("pas", "former")).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
      await expect.soft(send("former")).rejects.toMatchObject({ code: "MCP_POLICY_DENIED" });
    }

    await db.sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('parent-profile','Parent',${old!.id})`;
    const [limit] = await db.sql`INSERT INTO roles(name) VALUES ('Parent limit') RETURNING id`;
    await db.sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${limit!.id},'folder','open','use')`;
    await db.sql`INSERT INTO role_assignments(principal_kind,principal_id,role_id)
      SELECT 'agent_profile',principal_id,${limit!.id} FROM agent_profiles WHERE agent_id='parent-profile'`;
    await db.sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES ('parent','parent-profile',${old!.id})`;
    await db.sql`UPDATE sessions SET caller_session_id='parent' WHERE session_id='pas'`;
    await db.sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
      VALUES ('session','pas',ARRAY[${old!.id}]::uuid[],'{}')`;
    for (const disabled of [true, false]) {
      await db.sql`UPDATE users SET disabled=${disabled} WHERE id=${old!.id}`;
      expect((await resolveAgentEffectivePermission(sql, "parent")).explain("open").level).toBe("none");
      const child = await resolveAgentEffectivePermission(sql, "pas");
      expect(child.explain("open").level).toBe("use");
      expect(child.explain("private").level).toBe("none");
      const live = await resolveAgentEffectivePermission(sql, "pas", undefined, [
        { kind: "user", userId: "old@example.test" },
      ]);
      expect(live.explain("open").level).toBe("none");
    }
    const [other] = await db.sql`INSERT INTO users(email) VALUES ('other@example.test') RETURNING id`;
    await db.sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
      VALUES ('session','parent',ARRAY[${other!.id}]::uuid[],'{}')`;
    expect((await resolveAgentEffectivePermission(sql, "pas")).explain("open").level).toBe("none");
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120000);

it("collects all eight kinds once, guards decisions and retains the maker", async () => {
  const db = await openIsolatedPostgres();
  const sql = db.sql as unknown as LivePostgresSql;
  const app = Fastify();
  try {
    const [old, next] =
      await db.sql`INSERT INTO users(email,disabled,is_admin) VALUES ('old@example.test',false,false),('next@example.test',false,true) RETURNING id`;
    const user = old!.id;
    const repository = createIdentityAwareAdminUsersRepository({ sqlResolver: resolverFor(sql) });
    let refreshes = 0;
    const provider = createLiveAdminUsersRouteProvider({
      currentEmail: () => "next@example.test",
      isAdminEmail: () => true,
      repository,
      listFolders: () => [],
      broadcastAccessChange: async () => {
        refreshes++;
        await new PersistentReportService(createFolderContentSqlAdapter(sql), () => {}).syncBoard("pas");
      },
    });
    registerAdminUsersRoutes(app, {
      provider: { ...provider, agentOwnerAccessChange: createAgentOwnerAccessChange({} as never) },
    });
    await db.sql`INSERT INTO folders(id,name,created_by_user_id) VALUES ('f','Folder',${user})`;
    await db.sql`INSERT INTO sessions(session_id,agent_owner_user_id,created_by_user_id,metadata)
      VALUES ('pas',${user},${user},'[{"type":"persistent_session","value":{"enabled":true}}]')`;
    await db.sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('p','Private',${user}),('other','Other',${next!.id})`;
    await db.sql`INSERT INTO cards(id,title,folder_id,position_key,assignee_kind,assignee_user_id,created_by_user_id)
      VALUES ('card','Card','f','a','human',${user},${user})`;
    await db.sql`INSERT INTO cards(id,title,folder_id,position_key,status,created_by_user_id)
      VALUES ('queued','Queued','f','b','queued',${next!.id})`;
    await db.sql`INSERT INTO folder_operations(id,folder_id,target_kind,target_id,operation_type,actor_kind,actor_user_id,payload_json)
      VALUES('queue','f','card','queued','set_card_status','user',${user},'{"status":"queued"}'),
      ('edit','f','card','card','update_card','user',${next!.id},'{}')`;
    await db.sql`INSERT INTO external_agents(name,owner_email,owner_user_id) VALUES ('Ext','old@example.test',${user})`;
    await db.sql`INSERT INTO external_access_grants(id,kind,owner_email,owner_user_id,label,target_session_id,auth_mode,key_hash)
      SELECT gen_random_uuid(),kind,'old@example.test',${user},kind,'pas','key',repeat('a',64) FROM unnest(array['link','inbound_webhook']) kind`;
    await db.sql`INSERT INTO webhook_subscriptions(id,owner_email,owner_user_id,label,target_session_id,event_types,url,signing_secret)
      VALUES(gen_random_uuid(),'old@example.test',${user},'Out','pas',ARRAY['session.reply'],'https://example.test','fixture')`;
    await db.sql`INSERT INTO recurring_jobs(job_id,owner_user_id,owner_email,execution_caller,name,prompt,schedule_expressions,timezone,node_id,agent_id,folder_id,created_idempotency_key,created_by,updated_by)
      VALUES('job',${user},'old@example.test','{}','Job','prompt','["daily"]','UTC','node','p','f','key','old@example.test','old@example.test')`;
    const url = "/api/admin/handovers";
    await db.sql`INSERT INTO mcp_profiles(id) VALUES ('follows')`;
    await db.sql`INSERT INTO atom_profile_keys(profile_id,atom_key_id,user_id,follow_kind) VALUES ('follows',gen_random_uuid(),${user},'user')`;
    await db.sql`UPDATE agent_profiles SET mcp_profile='follows' WHERE agent_id='p'`;
    await db.sql`UPDATE sessions SET agent_id='p' WHERE session_id='pas'`;
    const keys = await db.sql`SELECT * FROM atom_profile_keys`;
    for (let i = 0; i < 2; i++) {
      const r = await app.inject({
        method: "PATCH",
        url: "/api/admin/users/old@example.test",
        payload: { disabled: true },
      });
      expect(r.statusCode, r.body).toBe(200);
    }
    const list = await app.inject({ url });
    expect(list.statusCode, list.body).toBe(200);
    const items = list.json().items;
    expect(items.filter((i: any) => i.atom_follows_leaver).map((i: any) => i.kind)).toEqual([
      "agent_profile",
      "persistent_session",
    ]);
    expect(items.find((item: any) => item.item_id === "queued").suggested_user_id).toBe(next!.id);
    expect(items.map((i: any) => i.kind)).toEqual([
      "access_link",
      "agent_profile",
      "card",
      "card",
      "external_agent",
      "inbound_webhook",
      "outbound_webhook",
      "persistent_session",
      "recurring_job",
    ]);
    const [ext] = await db.sql`SELECT id FROM external_agents WHERE owner_user_id=${user}`;
    await db.sql`INSERT INTO user_email_aliases(email,user_id) VALUES ('former@example.test',${user})`;
    for (const [createdBy, via] of [
      ["former@example.test", null],
      ["pas", "session"],
      [ext!.id, "external_agent"],
      ["lost", null],
    ]) {
      await db.sql`UPDATE recurring_jobs SET created_by=${createdBy} WHERE job_id='job'`;
      const job = (await app.inject({ url })).json().items.find((item: any) => item.kind === "recurring_job");
      expect(job).toMatchObject({ maker: createdBy === "lost" ? "lost" : "old@example.test", made_via: via });
    }
    const stale = items.find((item: any) => item.kind === "recurring_job");
    const conflict = await app.inject({
      method: "POST",
      url: url + "/decide",
      payload: { item_id: stale.id, revision: stale.revision, decision: "kept" },
    });
    expect(conflict.statusCode).toBe(409);
    await db.sql`UPDATE recurring_jobs SET created_by='old@example.test' WHERE job_id='job'`;
    items.splice(0, items.length, ...(await app.inject({ url })).json().items);
    for (const item of items) {
      const choose = (decision: string) =>
        app.inject({
          method: "POST",
          url: url + "/decide",
          payload: {
            item_id: item.id,
            revision: item.revision,
            decision,
            owner_user_id: next!.id,
          },
        });
      if (item.kind === "agent_profile") expect(item.maker).toBe("not recorded");
      if (item.kind === "recurring_job") expect(item.maker).toBe("old@example.test");
      const secret = ["access_link", "external_agent", "inbound_webhook", "outbound_webhook"].includes(item.kind);
      if (secret) expect((await choose("given")).statusCode).toBe(422);
      const beforeRefresh = refreshes;
      const r = await choose(item.kind === "access_link" ? "deleted" : secret ? "kept" : "given");
      expect(r.statusCode, r.body).toBe(204);
      if (item.kind === "persistent_session") expect(refreshes).toBe(beforeRefresh + 1);
      expect((await choose("kept")).statusCode).toBe(409);
    }
    expect((await db.sql`SELECT * FROM recurring_jobs WHERE job_id='job'`)[0]).toMatchObject({
      owner_user_id: next!.id,
      owner_email: "next@example.test",
      enabled: false,
      created_by: "old@example.test",
      execution_caller: { email: "next@example.test" },
    });
    expect((await app.inject({ url })).json().items.filter((i: any) => i.atom_follows_leaver)).toHaveLength(2);
    expect(await db.sql`SELECT * FROM atom_profile_keys`).toEqual(keys);
    expect((await db.sql`SELECT status,assignee_user_id FROM cards WHERE id='queued'`)[0]).toMatchObject({
      status: "todo",
      assignee_user_id: next!.id,
    });
    expect(await db.sql`SELECT item_title FROM audit_entries WHERE item_title IS NOT NULL`).toHaveLength(0);
    const cardAudits =
      await db.sql`SELECT action,item_kind,item_id,user_id,item_title FROM audit_entries WHERE item_id='card'`;
    expect(cardAudits).toEqual(
      expect.arrayContaining(
        ["card.update", "handover.given"].map((action) => ({
          action,
          item_kind: "card",
          item_id: "card",
          user_id: next!.id,
          item_title: null,
        })),
      ),
    );
    const cards = new CardControlPlaneService(createFolderContentSqlAdapter(sql), {
      appendEventTx: async () => {
        throw Error("unexpected session event");
      },
    });
    await cards.patchCard({
      actorKind: "user",
      actorSessionId: null,
      actorUserId: next!.id,
      cardId: "card",
      title: "Ordinary edit",
    });
    expect(
      await db.sql`SELECT item_title FROM audit_entries WHERE action='card.update' AND item_title IS NOT NULL`,
    ).toEqual([{ item_title: "Ordinary edit" }]);
    const jobs = new SqlRecurringJobRepository(resolverFor(sql));
    const job = await jobs.findJobForOwner("job", "next@example.test");
    expect(job?.enabled).toBe(false);
    await jobs.updateJob({ ...job!, enabled: true }, job!.version);
    const resumed = await jobs.findJobForOwner("job", "next@example.test");
    expect(resumed?.enabled).toBe(true);
    expect(schedulerActorFor(resumed!)).toMatchObject({
      ownerEmail: "next@example.test",
      actorId: "next@example.test",
      callerInfo: { email: "next@example.test" },
    });
    await jobs.createJob({
      ...resumed!,
      jobId: "keep",
      createdIdempotencyKey: "keep",
      ownerEmail: "old@example.test",
      createdBy: "old@example.test",
    });
    const [keyed] = await db.sql`INSERT INTO external_agents(name,owner_email,owner_user_id)
      VALUES ('Keyed','old@example.test',${user}) RETURNING id`;
    await db.sql`INSERT INTO external_agent_credentials(agent_id,token_hash,created_by,revoked_at)
      VALUES (${keyed!.id},repeat('a',64),'old@example.test',NULL),(${keyed!.id},repeat('b',64),'old@example.test',now())`;
    expect((await app.inject({ method: "POST", url, payload: { user_id: user } })).statusCode).toBe(204);
    const keyedItem = (await app.inject({ url })).json().items.find((item: any) => item.item_id === keyed!.id);
    const removeAgent = (revision: string) =>
      app.inject({
        method: "POST",
        url: url + "/decide",
        payload: { item_id: keyedItem.id, revision, decision: "deleted" },
      });
    expect((await removeAgent("stale")).statusCode).toBe(409);
    expect(await db.sql`SELECT id FROM external_agent_credentials WHERE agent_id=${keyed!.id}`).toHaveLength(2);
    const removed = await removeAgent(keyedItem.revision);
    expect(removed.statusCode, removed.body).toBe(204);
    expect(await db.sql`SELECT id FROM external_agent_credentials WHERE agent_id=${keyed!.id}`).toHaveLength(0);
    expect(await db.sql`SELECT id FROM external_agents WHERE id=${keyed!.id}`).toHaveLength(0);
    expect((await removeAgent(keyedItem.revision)).statusCode).toBe(409);
    const keep = (await app.inject({ url })).json().items.find((item: any) => item.item_id === "keep");
    expect(keep.created_by_user_id).toBe(user);
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/decide",
          payload: { item_id: keep.id, revision: keep.revision, decision: "kept" },
        })
      ).statusCode,
    ).toBe(204);
    expect((await jobs.findJobForOwner("keep", "old@example.test"))?.enabled).toBe(false);
    const back = await app.inject({
      method: "PATCH",
      url: "/api/admin/users/old@example.test",
      payload: { disabled: false },
    });
    expect(back.statusCode, back.body).toBe(200);
    for (const state of ["waiting", "manual"]) {
      await db.sql`UPDATE handovers SET atom_state=${state} WHERE user_id=${user}`;
      expect((await app.inject({ url })).json()).toMatchObject({
        items: [],
        handovers: [{ user_id: user, atom_state: state }],
      });
    }
    expect(await db.sql`SELECT owner_user_id FROM external_agents WHERE owner_user_id=${user}`).toHaveLength(1);
    expect(await db.sql`SELECT id FROM external_access_grants WHERE kind='link'`).toHaveLength(0);
    expect((await db.sql`SELECT owner_user_id FROM agent_profiles WHERE agent_id='p'`)[0]?.owner_user_id).toBe(
      next!.id,
    );
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120000);

it("rejects members and Admin agents on every route, including call_settings_api", async () => {
  const app = Fastify();
  const isAdminEmail = (email: string) => email === "admin@example.test";
  registerAgentOwnersRoutes(app, {
    currentEmail: (req) =>
      req.headers["x-soulstream-agent-session-id"] ? "admin@example.test" : "member@example.test",
    isAdminEmail,
  });
  registerMcpHostRoutes(app, {
    authBearerToken: "token",
    nodeCredentials: null,
    environment: "test",
    isAdminEmail,
    resolveSessionOwner: async () => ({
      ownerEmail: "admin@example.test",
      callerInfo: {},
      access: { restricted: false, allowedFolderIds: [] },
    }),
    cluster: { readSession: async () => ({ node_id: "node", agent_id: "worker" }) },
  } as unknown as McpHostOptions);
  try {
    for (const [method, path] of [
      ["GET", "agent-owners"],
      ["POST", "agent-owners/hand-over"],
      ["GET", "handovers"],
      ["POST", "handovers"],
      ["POST", "handovers/decide"],
    ] as const) {
      const url = "/api/admin/" + path;
      for (const headers of [{}, { "x-soulstream-agent-session-id": "admin" }]) {
        expect((await app.inject({ method, url, headers })).statusCode).toBe(403);
      }
      const r = await app.inject({
        method: "POST",
        url: "/api/mcp/host/call_settings_api",
        headers: { authorization: "Bearer token" },
        payload: {
          args: { method, path: url, ...(method === "POST" ? { body: {} } : {}) },
          context: { principal: "internal", caller_session_id: "admin", node_id: "node" },
        },
      });
      expect(r.body).toContain("403");
    }
  } finally {
    await app.close();
  }
});

it("keeps the original profile creator through edits and legacy transfer", async () => {
  const db = await openIsolatedPostgres();
  const sql = db.sql as unknown as LivePostgresSql;
  const app = Fastify();
  try {
    const [old, next] =
      await db.sql`INSERT INTO users(email,is_admin) VALUES ('old@example.test',true),('next@example.test',true) RETURNING id`;
    const portraits = createFakeAgentPortraits();
    registerAgentProfileRoutes(app, {
      repository: createLiveAgentProfileRepository(resolverFor(sql), portraits),
      portraits,
      resolveActorId: async (req) => (req.headers["x-edit"] ? next!.id : old!.id),
      bundleRepository: {
        list: async () => [],
        get: async () => null,
        put: async () => {
          throw Error("unused");
        },
        delete: async () => false,
      },
    });
    registerAgentOwnersRoutes(app, {
      roleSql: async () => sql,
      currentEmail: () => "next@example.test",
      isAdminEmail: () => true,
    });
    const url = "/api/agent-profiles/maker";
    for (const version of [null, 1]) {
      const r = await app.inject({
        method: "PUT",
        url,
        headers: version ? { "x-edit": "yes" } : {},
        payload: { name: version ? "Edited" : "Original", expected_version: version },
      });
      expect(r.statusCode, r.body).toBe(200);
    }
    await db.sql`UPDATE users SET disabled=true WHERE id=${old!.id}`;
    const r = await app.inject({
      method: "POST",
      url: "/api/admin/agent-owners/hand-over",
      payload: { kind: "profile", id: "maker", owner_user_id: next!.id, expected_version: 2 },
    });
    expect(r.statusCode, r.body).toBe(204);
    expect(await db.sql`SELECT owner_user_id,created_by_user_id FROM agent_profiles WHERE agent_id='maker'`).toEqual([
      { owner_user_id: next!.id, created_by_user_id: old!.id },
    ]);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120000);
