import { ModelPresetAvailabilityService } from "../src/model/model_preset_availability.js";
import { FolderControlPlaneService } from "../src/folders/folder_control_plane_service.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";
import { MainPas, mainPasName } from "../src/session/main_pas.js";
import { PersistentSessionSettingsService } from "../src/session/persistent_session_settings_service.js";
import { registerPersistentSessionSettingsRoutes } from "../src/session/persistent_session_settings_routes.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import { SessionMutationRepository } from "../src/control_plane/repositories/session_mutation_repository.js";
import { SessionFolderMoveRepository } from "../src/session/session_folder_move_repository.js";
import { SessionDeletionRepository } from "../src/session/session_deletion_repository.js";
import { createLiveDbCatalogRepository } from "../src/runtime/live_db_catalog_repository.js";
import { withSessionCatalogMutationBroadcasts } from "../src/runtime/live_session_catalog_mutation_broadcaster.js";
import { evaluateFolders, type Level } from "../src/board/folder_policy.js";
import { saveMultiUser } from "../src/settings/multi_user.js";
import { CardRepositoryRead } from "../src/cards/control_plane/card_repository_read.js";
import { FolderContentRepository } from "../src/board/folder_content_repository.js";
import { searchSessions } from "../src/search/team_sessions.js";
import { listTurnUsage } from "../src/control_plane/repositories/turn_usage_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";

async function setup() {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const app = Fastify();
  const [user, admin] = await sql<{ id: string; email: string }[]>`INSERT INTO users(email,is_admin)
    VALUES ('alice@test',false),('admin@test',true) RETURNING id,email`;
  const state = { person: user!, level: "use" as Level, failure: "", nodes: ["plain", "linux"], enabled: false };
  const resolver = { resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} };
  await sql`INSERT INTO folders(id,name) VALUES ('shared','Shared')`;
  await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('pas','PAS',${admin!.id})`;
  const broadcastRename = vi.fn(async (_id: string) => {});
  const availability = new ModelPresetAvailabilityService(
    {
      getConnectedNode: (nodeId) =>
        ({
          nodeId,
          capabilities: { non_admin_sandbox_v1: nodeId === "linux" && state.failure !== "sandbox" },
          modelPresets:
            state.failure === "model"
              ? []
              : [
                  { id: "codex-6.2-quebec", backend: "codex", label: "Codex", available: true, usage_provider: null },
                  { id: "claude-sigma", backend: "claude", label: "Claude", available: true, usage_provider: null },
                ],
        }) as never,
    },
    {
      getSummary: () => ({ nodes: [] }) as never,
      getLimitRejection: () => null,
      getClaudePoolAccountsForAvailability: (_, a) => a,
    },
    sampleModelCatalogStore(),
  );
  const main = new MainPas({
    sql: await resolver.resolveSql(),
    language: "en",
    broadcastRename,
    provisionHome: async (email) => {
      if (state.failure !== "home")
        await sql`INSERT INTO folders(id,name,kind,home_user_id)
        SELECT email,email,'home',id FROM users WHERE email=${email}`;
    },
    canUse: async (id) => id === state.person.id && state.failure !== "profile",
    models: async (email, node) => {
      expect(email).toBe(state.person.email);
      return (
        availability.listForNode(
          node,
          email === admin!.email
            ? "admin"
            : {
                restricted: true,
                useScope: () => ({ kind: "all" }),
                canSetUp: () => false,
              },
        ) ?? []
      );
    },
    remove: async (id) => {
      await sql`SELECT session_delete(${id})`;
    },
  });
  const deletion = new SessionDeletionRepository(resolver);
  const repo = createLiveDbCatalogRepository({
    sqlResolver: resolver,
    syncMainPasName: (id) => main.syncName(id),
    sessionDeletion: { deleteSession: (sessionId, actor) => deletion.deleteSession({ sessionId, actor }) },
  });
  const reads = new SessionReadRepository(sql);
  const launches: Record<string, unknown>[] = [];
  const service = new PersistentSessionSettingsService({
    mainPas: main,
    installLanguage: "en",
    reads: async () => reads,
    resolveCallerId: request => request.headers.authorization ? null : state.person.email,
    isAuthenticatedServiceRequest: request => request.headers.authorization === "Bearer service",
    resolveOwnerUserId: async () => state.person.id,
    defaultExecutionNodeId: () => "plain",
    connectedNodeIds: () => state.nodes,
    defaultPasAgentId: "pas",
    get bootstrapEnabled() {
      return state.enabled;
    },
    modelCatalog: sampleModelCatalogStore(),
    profiles: {
      listAgentProfiles: async (node): Promise<Record<string, { name: string }>> =>
        state.failure === "secondary" && node === "plain" ? {} : { pas: { name: "PAS" } },
    },
    presets: {
      resolveStaticForNode: (_node, id) =>
        ({
          id,
          backend: id.startsWith("claude") ? "claude" : "codex",
          default_effort: "high",
          supported_efforts: ["high", "medium"],
        }) as never,
      requireAvailable: () => undefined as never,
    },
    access: {
      requireSessionAccess: async () => {},
      requireFolderAccess: async () => {},
      resolveAccess: async () => ({
        restricted: true,
        allowedFolderIds: [],
        policy: evaluateFolders(
          state.person.id,
          [
            { id: "shared", kind: "normal", parent_folder_id: null, home_user_id: null },
            { id: state.person.email, kind: "home", parent_folder_id: null, home_user_id: state.person.id },
          ],
          [{ resource_id: "shared", role_id: "role", level: state.level }],
        ),
      }),
    },
    catalog: {
      renameSession: async (id, name) => {
        if (state.failure === "rename") throw new Error("rename failed");
        await repo.sessionCatalogProvider.renameSession(id, name);
      },
    },
    createSession: async (request, body) => {
      expect(request).toHaveProperty("headers");
      launches.push(body);
      if (state.failure === "full" || (state.failure === "busy" && body.nodeId === "plain"))
        return { status: 429, body: { error: { code: "NODE_CONCURRENCY_LIMIT" } } };
      if (state.failure === "create") return { status: 503, body: { reason: "create" } };
      const id = "new-" + launches.length;
      await sql`INSERT INTO sessions(session_id,created_by_user_id,folder_id,agent_id,node_id,status,model_preset)
        VALUES (${id},${state.person.id},${body.folderId === undefined ? null : String(body.folderId)},'pas',${String(body.nodeId)},'completed',${String(body.model_preset)})`;
      return { status: 201, body: { agentSessionId: id } };
    },
    commands: {
      timeoutMs: 1000,
      router: { routeExistingSessionPendingCommand: async (payload: unknown) => payload as never } as never,
      bridge: {
        sendPendingCommand: async (p: { agentSessionId: string; ownerUserId?: string }) => {
          if (state.failure === "settings") throw new Error("settings failed");
          await sql`UPDATE sessions SET agent_owner_user_id=coalesce(agent_owner_user_id,${state.failure === "owner" ? null : (p.ownerUserId ?? null)}),
          metadata='[{"type":"persistent_session","value":{"enabled":true}}]' WHERE session_id=${p.agentSessionId}`;
          if (state.failure === "handover") {
            await sql`UPDATE folders SET kind='normal',home_user_id=NULL,parent_folder_id='shared'
              WHERE home_user_id=${state.person.id}`;
          }
          if (state.failure === "clash")
            await sql`INSERT INTO sessions(session_id,folder_id,pas_kind,agent_owner_user_id,metadata)
          SELECT 'winner',folder_id,'main',agent_owner_user_id,metadata FROM sessions WHERE session_id=${p.agentSessionId}`;
          return { persistent: state.failure !== "ack" };
        },
      } as never,
    },
  });
  registerPersistentSessionSettingsRoutes(app, { service });
  const url = "/api/persistent-sessions";
  const boot = () => app.inject({ method: "POST", url: url + "/bootstrap" });
  const update = (id: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PUT", url: url + "/" + id, payload });
  const switchTo = async (enabled: boolean, version = 0) =>
    expect(await saveMultiUser(sql, admin!.email, enabled, version)).toBeTruthy();
  return {
    sql,
    app,
    boot,
    update,
    url,
    state,
    main,
    service,
    repo,
    reads,
    launches,
    resolver,
    broadcastRename,
    deletion,
    user: user!,
    admin: admin!,
    switchTo,
    close: async () => {
      await app.close();
      await db.cleanup();
    },
  };
}

it("removes a pending assistant when its home changes during setup and starts fresh on return", async () => {
  const h = await setup();
  const { sql, user, state, main, boot } = h;
  try {
    await h.switchTo(true);
    await sql`UPDATE folders SET kind='home', home_user_id=${h.admin.id} WHERE id='shared'`;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('former','Earlier home','home',${user.id})`;
    state.failure = "handover";
    const refusal = await boot();
    expect(refusal.statusCode).toBe(503);
    expect(refusal.body).toContain("PERSISTENT_REGISTRATION_FAILED");
    expect(await sql`SELECT session_id FROM sessions`).toHaveLength(0);
    expect(await main.find(user.id)).toBeNull();
    state.failure = "";
    expect((await boot()).statusCode).toBe(201);
    expect(await sql`SELECT folder_id FROM sessions WHERE pas_kind='main'`).toEqual([{ folder_id: user.email }]);
  } finally { await h.close(); }
});

it("keeps the legacy path and creates one separate main per person, retrying failed registrations", async () => {
  const h = await setup();
  const { sql, boot, state, app, url, launches } = h;
  try {
    expect((await boot()).statusCode).toBe(409);
    state.enabled = true;
    await sql`INSERT INTO sessions(session_id,agent_owner_user_id,display_name,prompt,metadata)
      VALUES ('old',${h.user.id},'Keep','History','[{"type":"persistent_session","value":{"enabled":true,"settings":{"show_character":false}}}]')`;
    expect((await boot()).json()).toEqual({ created: false, session_id: "old" });
    const snapshot = async () => sql`SELECT prompt,metadata,display_name FROM sessions WHERE session_id='old'`;
    const old = await snapshot();
    state.enabled = false;
    await h.switchTo(true);
    expect((await app.inject({ url })).json().create_defaults.main_pas_missing).toBe(true);
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/bootstrap",
          headers: { "x-soulstream-agent-session-id": "old" },
        })
      ).statusCode,
    ).toBe(403);
    for (const [failure, reason] of [
      ["home", "home_unavailable"],
      ["node", "no_connected_node"],
      ["model", "model_unavailable"],
      ["sandbox", "sandbox_unavailable"],
      ["profile", "PROFILE_ACCESS_DENIED"],
    ] as const) {
      state.failure = failure;
      state.nodes = failure === "node" ? [] : ["plain", "linux"];
      const response = (await boot()).json();
      expect(response.reason ?? response.error.code).toBe(reason);
    }
    expect(launches).toHaveLength(0);
    for (const failure of ["create", "rename", "settings", "ack", "owner"]) {
      state.failure = failure;
      expect((await boot()).statusCode).toBe(503);
      expect(await sql`SELECT session_id FROM sessions`).toEqual([{ session_id: "old" }]);
    }
    state.failure = "";
    const [a, b] = await Promise.all([boot(), boot()]);
    expect(a.statusCode, a.body).toBe(201);
    const id = a.json().session_id;
    expect(b.json().session_id).toBe(id);
    expect(launches.at(-1)).toMatchObject({ nodeId: "linux", model_preset: "claude-sigma", folderId: h.user.email });
    const effective = await resolveAgentEffectivePermission(sql, id);
    expect(effective.access.restricted).toBe(true);
    expect(effective.explain("shared").level).toBe("none");
    expect(effective.ownerEmail).toBe(h.user.email);
    expect(await snapshot()).toEqual(old);
    expect(await sql`SELECT pas_kind FROM sessions WHERE session_id='old'`).toEqual([{ pas_kind: "extra" }]);
    expect((await app.inject({ url })).json().create_defaults.main_pas_missing).toBe(false);
    await sql`UPDATE sessions SET metadata='[]', display_name='stale' WHERE session_id=${id}`;
    expect((await boot()).json()).toEqual({ created: false, session_id: id });
    expect((await h.reads.listPersistentSessions()).find((s) => s.session_id === id)?.display_name).toBe("alice's PAS");
    state.person = h.admin;
    const other = await boot();
    expect(other.statusCode, other.body).toBe(201);
    expect(other.json().session_id).not.toBe(id);
    expect(await sql`SELECT session_id FROM sessions WHERE pas_kind='main'`).toHaveLength(2);
  } finally {
    await h.close();
  }
}, 60000);

it("keeps the stored name searchable, guards main mutations even while off and replaces an Admin deletion", async () => {
  const h = await setup();
  const { sql, app, boot, url, repo, resolver, user, admin } = h;
  try {
    await h.switchTo(true);
    const id = (await boot()).json().session_id;
    await sql`INSERT INTO cards(id,title,folder_id,position_key,created_by_user_id)
      VALUES ('work','Work',${user.email},'a',${user.id})`;
    await sql`UPDATE sessions SET card_id='work' WHERE session_id=${id}`;
    await sql`INSERT INTO events(session_id,id,event_type,payload,created_at)
      VALUES (${id},1,'complete','{"model":"claude","usage":{"input_tokens":1,"output_tokens":1}}',now())`;
    const check = async (word: string) => {
      const name = word + "'s PAS";
      expect(
        (await h.reads.listSessionsSummary({ search: word, limit: 10, offset: 0 })).sessions[0]?.display_name,
      ).toBe(name);
      expect((await app.inject({ url })).json().sessions[0].display_name).toBe(name);
      expect((await h.service.listForMcp({ query: word }, { restricted: false })).sessions[0]?.display_name).toBe(name);
      expect(
        (
          await new CardRepositoryRead(createFolderContentSqlAdapter(await resolver.resolveSql())).listSessions("work")
        )[0]?.display_name,
      ).toBe(name);
      const items = await new FolderContentRepository(resolver).listFolderItems({
        folderId: user.email,
        query: null,
        includeArchived: true,
        itemTypes: null,
        limit: 10,
        cursor: 0,
      });
      expect(JSON.stringify(items.items)).toContain(name);
      const team = await searchSessions(
        sql,
        { search: async () => ({ session_results: [] }) } as never,
        word,
        [user.email],
        new AbortController().signal,
        Date.now() + 5000,
      );
      expect(team.results[0]?.title).toBe(name);
      expect(
        (await listTurnUsage(sql, { until: new Date(Date.now() + 60000), limit: 10, cursor: 0 })).rows[0]?.name,
      ).toBe(name);
    };
    await check("alice");
    await h.switchTo(false, 1);
    await repo.adminUsersRepository.updateUser(user.email, { displayName: "Robin" }, admin.email);
    expect(h.broadcastRename).toHaveBeenCalledWith(id);
    await check("Robin");
    expect(mainPasName(null, "kim@test", "ko")).toBe("kim의 PAS");
    expect(mainPasName("A", "kim@test", "ja")).toBe("AのPAS");
    expect(mainPasName("A", "kim@test", "zh-Hans")).toBe("A的 PAS");
    expect((await h.update(id, { enabled: false })).statusCode).toBe(409);
    expect((await h.update(id, { display_name: "other" })).json().error.message).toContain("follows");
    const catalog = withSessionCatalogMutationBroadcasts(
      repo.sessionCatalogProvider,
      repo.folderRouteProvider,
      {} as never,
      {} as never,
    );
    await expect(catalog.renameSession(id, "other")).rejects.toThrow("follows");
    await expect(catalog.updateSessionCatalog(id, { displayName: null })).rejects.toThrow("follows");
    await expect(
      new SessionMutationRepository(sql).renameSession({ sessionId: id, idempotencyKey: "name", displayName: "new" }),
    ).rejects.toThrow("follows");
    await expect(
      new SessionFolderMoveRepository(resolver).commitSessionMove({
        sessionId: id,
        sessionIds: [id],
        folderId: "shared",
      }),
    ).rejects.toThrow("home");
    await expect(
      new FolderControlPlaneService(createFolderContentSqlAdapter(await resolver.resolveSql())).assignSessionToFolder(
        id,
        null,
      ),
    ).rejects.toThrow("home");
    const actor = { actorKind: "user" as const, actorSessionId: null, actorUserId: user.email };
    await expect(catalog.deleteSession(id, undefined, actor)).rejects.toThrow("Admin");
    await expect(catalog.deleteSession(id, undefined, { actorKind: "agent", actorSessionId: id })).rejects.toThrow(
      "Admin",
    );
    await expect(h.deletion.deleteSession({ sessionId: id, actor })).rejects.toThrow("Admin");
    await h.deletion.deleteSession({ sessionId: id, actor: { ...actor, actorUserId: admin.email } });
    expect(await h.main.find(user.id)).toBeNull();
    await h.switchTo(true, 2);
    const replacement = await boot();
    expect(replacement.statusCode, replacement.body).toBe(201);
    expect(replacement.json().session_id).not.toBe(id);
  } finally {
    await h.close();
  }
}, 60000);

it("requires manage for extra creation and promotion, defaults to home and preserves off-mode use", async () => {
  const h = await setup();
  const { sql, app, url, state, user } = h;
  try {
    const create = (folder_id?: string) =>
      app.inject({ method: "POST", url, payload: { agent_id: "pas", display_name: "Extra", folder_id } });
    await sql`INSERT INTO sessions(session_id,folder_id,node_id) VALUES ('promote','shared','plain'),('legacy','shared','plain')`;
    expect((await create("shared")).statusCode).toBe(201);
    expect((await h.update("legacy", { enabled: true })).statusCode).toBe(200);
    await h.switchTo(true);
    for (const level of ["use", "edit"] as const) {
      state.level = level;
      expect((await create("shared")).statusCode).toBe(403);
      expect((await h.update("promote", { enabled: true })).statusCode).toBe(403);
    }
    const own = await create();
    expect(own.statusCode, own.body).toBe(201);
    expect(own.json().session).toMatchObject({ folder_id: user.email, pas_kind: "extra" });
    state.level = "manage";
    expect((await create("shared")).statusCode).toBe(201);
    expect((await h.update("promote", { enabled: true })).json().session.pas_kind).toBe("extra");
  } finally {
    await h.close();
  }
}, 60000);

it("returns the concurrent winner on a real unique-index clash and removes the losing session", async () => {
  const h = await setup();
  try {
    await h.switchTo(true);
    h.state.failure = "clash";
    const result = await h.boot();
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toEqual({ created: false, session_id: "winner" });
    expect(await h.sql`SELECT session_id FROM sessions`).toEqual([{ session_id: "winner" }]);
  } finally {
    await h.close();
  }
}, 60000);

it("keeps system reads and folderless service creates working in multi-user mode", async () => {
  const h = await setup();
  try {
    const { app, url } = h;
    const headers = { authorization: "Bearer system" };
    const before = (await app.inject({ url, headers })).json();
    await h.switchTo(true);
    const listed = await app.inject({ url, headers });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual(before);
    const payload = { agent_id: "pas", display_name: "Service" };
    expect((await app.inject({ method: "POST", url, headers, payload })).statusCode).toBe(403);
    const created = await app.inject({ method: "POST", url, headers: { authorization: "Bearer service" }, payload });
    expect(created.statusCode, created.body).toBe(201);
    expect(h.launches[0]).not.toHaveProperty("folderId");
  } finally {
    await h.close();
  }
}, 60000);

it("keeps healthy form defaults when the person cannot use the main profile", async () => {
  const h = await setup();
  try {
    await h.switchTo(true);
    h.state.failure = "profile";
    expect((await h.app.inject({ url: h.url })).json().create_defaults).toMatchObject({
      node_id: "plain", unavailable_reason: null, unavailable_reasons: [],
      main_unavailable_reason: "No access to the default PAS profile",
    });
    expect((await h.boot()).statusCode).toBe(403);
  } finally {
    await h.close();
  }
}, 60000);

it("keeps form warnings for plain while allowing main bootstrap on linux", async () => {
  const h = await setup();
  try {
    await h.switchTo(true);
    h.state.failure = "secondary";
    const defaults = async () => (await h.app.inject({ url: h.url })).json().create_defaults;
    h.state.nodes = ["plain"];
    const plain = await defaults();
    expect(plain.unavailable_reason).toBeTruthy();
    expect(plain.main_unavailable_reason).toBeTruthy();
    h.state.nodes.push("linux");
    expect(await defaults()).toMatchObject({
      node_id: "plain", unavailable_reason: plain.unavailable_reason, bootstrap_enabled: true,
      main_unavailable_reason: null,
      unavailable_reasons: [{ code: "profile_missing" }],
    });
    expect((await h.boot()).statusCode).toBe(201);
    expect(h.launches[0]?.nodeId).toBe("linux");
  } finally {
    await h.close();
  }
}, 60000);

it("tries another node only on capacity rejection and preserves the last 429", async () => {
  const h = await setup();
  try {
    await h.switchTo(true);
    h.state.person = h.admin;
    h.state.failure = "create";
    expect((await h.boot()).statusCode).toBe(503);
    expect(h.launches.map(l => l.nodeId)).toEqual(["plain"]);
    h.state.failure = "full";
    expect((await h.boot()).statusCode).toBe(429);
    expect(h.launches.map(l => l.nodeId)).toEqual(["plain", "plain", "linux"]);
    h.state.failure = "busy";
    expect((await h.boot()).statusCode).toBe(201);
    expect(h.launches.slice(3).map(l => l.nodeId)).toEqual(["plain", "linux"]);
  } finally {
    await h.close();
  }
}, 60000);
