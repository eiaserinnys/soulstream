import { expect, it, vi } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { isAskRun, askAssistant } from "../src/mcp/ask_assistant.js";
import { workerScope } from "../src/mcp/worker_scope.js";
import { identify } from "../src/mcp/identify.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import {
  SessionReadCompositeRepository,
  createSessionStartSources,
} from "../src/control_plane/repositories/session_read_composite.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { SessionCommandRouter } from "../src/session/session_command_router.js";
import { SessionCreateNodeSelectionError } from "../src/session/session_create_node_selector.js";
import { createSessionCreateLifecycle } from "../src/session/session_create_lifecycle.js";
import { authorizeTool, visibleSessionResults } from "../src/mcp/owner_access.js";
import { sessionHandlers } from "../src/mcp/session_handlers.js";

it("limits both turns to shared data and verifies home placement from the launch alone", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [a, b, admin] = await sql`INSERT INTO users(email,display_name,is_admin) VALUES
      ('a@test.org','Alice',false),('b@test.org','Bob',false),('admin@test.org','Owner',true) RETURNING id`;
    const [profile] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('agent','Agent',${admin!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES
      ('a','PRIVATE Alice home','home',${a!.id}),('b','PRIVATE home','home',${b!.id})`;
    await sql`INSERT INTO folders(id,name) VALUES ('shared','Shared'),('one','One'),('two','Two')`;
    await sql`INSERT INTO folders(id,name,parent_folder_id) VALUES ('inner','Shared inside home','b'),('other','PRIVATE sibling','b')`;
    for (const [person, only] of [
      [a!.id, "one"],
      [b!.id, "two"],
    ]) {
      const [role] = await sql`INSERT INTO roles(name) VALUES (${only}) RETURNING id`;
      await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
        VALUES (${role!.id},'folder','inner','use'),(${role!.id},'folder','shared','use'),(${role!.id},'folder',${only},'use')`;
      await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${person})`;
    }
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,folder_id,display_name)
      VALUES ('alice','agent',${a!.id},'a','Alice'),('bob','agent',${b!.id},'b','PRIVATE chat')`;
    await sql`UPDATE sessions SET registered_starter_user_id=created_by_user_id WHERE session_id IN ('alice','bob')`;
    await sql`INSERT INTO pages(id,title) VALUES ('page','PRIVATE page')`;
    await sql`UPDATE folders SET project_page_id='page',settings='{"folderPrompt":"PRIVATE instructions"}' WHERE id='b'`;
    await sql`INSERT INTO cards(id,title,position_key,folder_id) VALUES ('card','PRIVATE card','a','b')`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,folder_id,caller_session_id)
      VALUES ('ask','agent',${a!.id},'b','alice')`;
    const reads = new SessionReadRepository(sql as never);
    const composite = new SessionReadCompositeRepository(
      reads,
      {} as never,
      {} as never,
      createSessionStartSources(sql as never),
    );
    const options = {
      isAskRun: (id: string) => isAskRun(sql, id),
      cluster: { readSession: (id: string) => reads.getSession(id) },
      workerRepositories: async () => ({ sessionReadComposites: composite, sessionReads: reads }),
      cards: { cardServiceProvider: async () => ({ getAssignedCardContext: async () => null }) },
    } as unknown as McpHostOptions;
    let access = (await resolveAgentEffectivePermission(sql, "alice")).access;
    const scope = async (args = {}) =>
      workerScope(
        options,
        {
          ownerEmail: "a@test.org",
          callerInfo: {},
          access,
        } as never,
        "ask",
        args,
      );
    const denied = () => expect(scope({ startup: true })).rejects.toMatchObject({ statusCode: 403 });
    await denied();
    await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
      VALUES ('session','ask',ARRAY[${b!.id}::uuid],'{}')`;
    const permission = await resolveAgentEffectivePermission(sql, "ask");
    access = permission.access;
    expect(permission.access.restricted).toBe(true);
    expect(permission.explain("inner").level).toBe("use");
    expect(permission.explain("shared").level).toBe("use");
    for (const folder of ["a", "b", "one", "two"]) expect(permission.explain(folder).level, folder).toBe("none");
    expect(await identify({ sql } as never, "ask")).toEqual({ reason: "shared_run" });
    for (const name of ["load_skill", "search_skills"] as const) {
      await expect(
        authorizeTool(
          { ...options, resolveOwnerAccess: async () => access, cards: { resolveAccess: () => access } as never },
          name,
          {},
          { principal: "internal", nodeId: "local", callerSessionId: "ask" },
        ),
      ).rejects.toMatchObject({ statusCode: 403 });
    }
    const titles = vi.spyOn(reads, "listSessionsSummary");
    const startup = await scope({ startup: true });
    expect(titles).not.toHaveBeenCalled();
    expect(startup).toMatchObject({
      admin: false,
      bundle: { resumeContext: { folderSessions: { sessions: [], total: 0 } } },
    });
    expect(JSON.stringify([startup, await scope()])).not.toContain("PRIVATE");
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,folder_id,caller_session_id)
      VALUES ('child','agent',${a!.id},'shared','ask')`;
    for (const [aliceAdmin, bobAdmin] of [
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      await sql`UPDATE users SET is_admin=CASE WHEN id=${a!.id} THEN ${aliceAdmin}::boolean ELSE ${bobAdmin}::boolean END
        WHERE id IN (${a!.id},${b!.id})`;
      const p = await resolveAgentEffectivePermission(sql, "ask");
      access = p.access;
      expect(access.restricted).toBe(true);
      for (const id of ["a", "b", "other"]) {
        expect(p.explain(id).level, id).toBe("none");
        expect(access.allowedFolderIds).not.toContain(id);
      }
      expect(p.explain("shared").level).toBe(aliceAdmin && bobAdmin ? "manage" : "use");
      expect(p.explain("inner").level).toBe("use");
      if (!bobAdmin) {
        expect(p.explain("one").level).toBe("none");
        expect(p.explain("two").level).toBe("use");
      }
      if (!aliceAdmin) {
        expect(p.explain("two").level).toBe("none");
        expect(p.explain("one").level).toBe("use");
      }
      const start = await scope({ startup: true });
      const later = await scope();
      for (const response of [start, later]) {
        expect(response).toMatchObject({ admin: false, visible: expect.arrayContaining(["shared", "inner"]) });
        expect(response).not.toMatchObject({ visible: expect.arrayContaining(["a"]) });
        expect(response).not.toMatchObject({ visible: expect.arrayContaining(["b"]) });
        expect(JSON.stringify(response)).not.toContain("PRIVATE");
      }
      await checkPrompts(start);
      await expect(scope({ tool: "list_worktrees" })).rejects.toMatchObject({ statusCode: 403 });
      const child = await resolveAgentEffectivePermission(sql, "child");
      expect(child.explain("a").level).toBe("none");
      expect(child.explain("b").level).toBe("none");
      expect(child.access.restricted).toBe(true);
      if (aliceAdmin && bobAdmin) {
        await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
          VALUES ('session','reserved',ARRAY[${b!.id}::uuid],'{}')`;
        const preview = await resolveAgentEffectivePermission(sql, "reserved", {
          profileId: "agent",
          folderId: "b",
          callerSessionId: "alice",
          callerEmail: "a@test.org",
          cardId: null,
          predecessorSessionId: null,
        });
        expect(preview.access.restricted).toBe(true);
        expect(preview.explain("b").level).toBe("none");
        // Alice's message is captured on the team assistant's launch, but the team has no personal starter.
        await sql`INSERT INTO sessions(session_id,agent_id,pas_kind,folder_id)
          VALUES ('team','agent','team','shared')`;
        await sql`INSERT INTO sessions(session_id,agent_id,folder_id,caller_session_id)
          VALUES ('home-run','agent','a','team'),('shared-child','agent','shared','home-run')`;
        await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
          VALUES ('session','home-run',ARRAY[${a!.id}::uuid],'{}')`;
        const registry = new InMemoryNodeRegistry();
        registry.registerNode({ type: "node_register", node_id: "local", supported_backends: ["claude"] });
        const node = registry.getConnectedNode("local")!;
        node.capabilities.non_admin_sandbox_v1 = true;
        const router = new SessionCommandRouter({
          registry,
          resolveExecutionTier: async id =>
            (await resolveAgentEffectivePermission(sql, id)).access.restricted ? "restricted" : "full",
        });
        for (const [agentSessionId, tier] of [
          ["ask", "restricted"], ["child", "restricted"],
          ["home-run", "full"], ["shared-child", "full"],
        ] as const) {
          const run = await resolveAgentEffectivePermission(sql, agentSessionId);
          expect(run.access.restricted).toBe(tier === "restricted");
          for (const folder of ["a", "b", "other"]) {
            expect(run.explain(folder).level, folder).toBe(tier === "restricted" ? "none" : "manage");
          }
          const command = await router.prepareExecutionCommand(node, { type: "ensure_session_running", agentSessionId });
          expect(command.required_execution_tier, agentSessionId).toBe(tier);
        }
        // A disabled starter also loses their identity, but still denies access.
        await sql`UPDATE users SET disabled=true WHERE id=${a!.id}`;
        const disabled = await resolveAgentEffectivePermission(sql, "ask");
        expect(disabled.access.restricted).toBe(true);
        for (const folder of ["a", "b"]) expect(disabled.explain(folder).level).toBe("none");
        await sql`UPDATE users SET disabled=false WHERE id=${a!.id}`;
        const reply = await resolveAgentEffectivePermission(sql, "alice", undefined, [
          { kind: "session", sessionId: "ask" },
        ]);
        expect(reply.access.restricted).toBe(false);
        expect((await resolveAgentEffectivePermission(sql, "bob")).access.restricted).toBe(false);
      }
    }
    await sql`UPDATE users SET is_admin=false WHERE id IN (${a!.id},${b!.id})`;
    access = permission.access;
    await expect(scope({ tool: "list_worktrees" })).rejects.toMatchObject({ statusCode: 403 });
    await sql`UPDATE users SET disabled=true WHERE id=${b!.id}`;
    await denied();
    await sql`UPDATE users SET disabled=false WHERE id=${b!.id}`;
    await sql`UPDATE sessions SET registered_starter_user_id=NULL WHERE session_id='alice'`;
    await denied();
    await sql`UPDATE sessions SET registered_starter_user_id=created_by_user_id WHERE session_id='alice'`;
    await sql`UPDATE sessions SET caller_session_id='bob' WHERE session_id='ask'`;
    await denied();
    await sql`UPDATE sessions SET caller_session_id=NULL WHERE session_id='ask'`;
    await denied();
    await sql`UPDATE sessions SET caller_session_id='alice' WHERE session_id='ask'`;
    await sql`UPDATE folders SET home_user_id=${admin!.id} WHERE id='b'`;
    await denied();
    await sql`UPDATE sessions SET folder_id='two' WHERE session_id='ask'`;
    await denied();
  } finally {
    await db.cleanup();
  }
}, 60000);

it("creates a fresh restricted child, keeps its transcript in the recipient home and audits each decision", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [alice, bob, owner] = await sql`INSERT INTO users(email,display_name,is_admin)
      VALUES ('alice@example.org','Alice',false),('bob@example.org','Bob',false),('admin@example.org','Admin',true) RETURNING id`;
    const [profile] = await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id)
      VALUES ('agent','Agent',${owner!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'agent_profile',${profile!.principal_id} FROM roles WHERE system_key='admin'`;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES
      ('mine','Mine','home',${alice!.id}),('theirs','Theirs','home',${bob!.id})`;
    await sql`INSERT INTO sessions(session_id,folder_id,agent_id,created_by_user_id,registered_starter_user_id)
      VALUES ('caller','mine','agent',${alice!.id},${alice!.id})`;
    const reads = new SessionReadRepository(sql as never);
    const access = async (id: string) => (await resolveAgentEffectivePermission(sql, id)).access;
    const read = vi.fn(),
      refusal = vi.fn(),
      requireProfile = vi.fn(),
      requireFolder = vi.fn();
    const attempts: string[] = [];
    let failure = "all";
    let child = "";
    const options = {
      askSql: sql,
      audit: { recordRead: read, recordRefusal: refusal },
      cards: { resolveAccess: () => access("caller") },
      resolveOwnerAccess: () => access("caller"),
      sessions: { repositoryProvider: async () => ({ sessionReads: reads }) },
      cluster: {
        readSession: (id: string) => reads.getSession(id),
        centralAgentProfiles: {},
        sessions: {
          createSessionLifecycle: createSessionCreateLifecycle({
            resolveCallerInfo: async (_, info) => info!,
            boardItems: {} as never,
            access: { resolveAccess: () => access("caller"), requireFolderAccess: requireFolder } as never,
            profileUse: { require: requireProfile } as never,
          }),
          router: {
            waitForNode: async () => {},
            selectLaunchNode: async ({ modelPresetId }: { modelPresetId: string }) => {
              attempts.push(modelPresetId);
              if (failure === "limit" || failure === "all" || modelPresetId === "first")
                throw new SessionCreateNodeSelectionError({
                  statusCode: 503,
                  code: failure === "limit" ? "NODE_CONCURRENCY_LIMIT" : "NO_AVAILABLE_NODE",
                  message: "not available",
                });
              return { node: { nodeId: "local" }, profileId: "agent", modelPresetId };
            },
            createSession: (payload: object) => ({ ...payload, node: { nodeId: "local" } }),
          },
          bridge: {
            sendPendingCommand: vi.fn(async (payload: { agentSessionId: string }) => {
              child = payload.agentSessionId;
              const [row] =
                await sql`SELECT user_ids FROM steering_launch_invokers WHERE launch_kind='session' AND launch_id=${child}`;
              expect(row?.user_ids).toEqual([bob!.id]);
              await sql`INSERT INTO sessions(session_id,folder_id,agent_id,created_by_user_id,caller_session_id,status)
            VALUES (${child},'theirs','agent',${alice!.id},'caller','running')`;
              return { status: "ok" };
            }),
          },
        },
      },
    };
    const host = options as unknown as McpHostOptions;
    const context = { principal: "internal" as const, nodeId: "local", callerSessionId: "caller" };
    const ask = (person = "Bob", callerSessionId = "caller") =>
      askAssistant(host, { person, question: "SECRET question\nsecond" }, { ...context, callerSessionId });
    expect(JSON.stringify(await ask())).toContain("multi-user");
    await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','test')
      ON CONFLICT(setting_key) DO UPDATE SET value=EXCLUDED.value`;
    expect((await askAssistant(host, {}, { ...context, principal: "external" })).isError).toBe(true);
    expect(JSON.stringify(await ask("Alice"))).toContain("own assistant");
    const missing = await ask("Nobody");
    expect(missing.isError).toBe(true);
    expect(await ask()).toEqual(missing);
    await sql`INSERT INTO sessions(session_id,folder_id,agent_id,agent_owner_user_id,created_by_user_id,pas_kind,metadata)
      VALUES ('main','theirs','agent',${bob!.id},${bob!.id},'main',
      '[{"type":"persistent_session","value":{"enabled":true}},{"type":"persistent_settings","value":{"default_model":{"model_preset":"first"},"fallback_models":[{"model_preset":"second"}],"instructions":"PRIVATE instructions"}}]')`;
    await sql`UPDATE users SET disabled=true WHERE id=${bob!.id}`;
    expect(await ask("bob@example.org")).toEqual(missing);
    await sql`UPDATE users SET disabled=false WHERE id=${bob!.id}`;
    expect(JSON.stringify(await ask())).toContain("No available model");
    failure = "limit";
    expect(JSON.stringify(await ask())).toContain("session limit");
    await sql`INSERT INTO users(email,display_name) VALUES ('other@example.org','Bob')`;
    expect(JSON.stringify(await ask())).toContain("sign-in email");
    failure = "";
    const result = await ask("bob@example.org");
    expect(result.isError).not.toBe(true);
    expect(attempts).toEqual(["first", "second", "first", "first", "second"]);
    expect(child).not.toBe("main");
    expect(child).toBeTruthy();
    expect(await isAskRun(sql, child)).toBe(true);
    expect(requireProfile).toHaveBeenCalledWith({ sessionId: "caller" }, "agent", "mcp");
    expect(requireFolder).not.toHaveBeenCalled();
    const payload = options.cluster.sessions.bridge.sendPendingCommand.mock.calls[0]![0];
    expect(payload).toMatchObject({
      profile: "agent",
      caller_session_id: "caller",
      folderId: "theirs",
      notify_completion: true,
      prompt: expect.stringContaining("From Alice’s PAS, for Alice."),
    });
    expect(JSON.stringify(payload)).not.toContain("PRIVATE");
    for (const field of [
      "predecessor_session_id",
      "initial_instruction",
      "persistent",
      "bypass_concurrency_limit",
      "metadata",
    ])
      expect(payload).not.toHaveProperty(field);
    expect(payload).toMatchObject({ prompt: expect.stringContaining("> SECRET question\n> second") });
    expect(JSON.stringify(await ask("bob@example.org"))).toContain("already an open");
    expect(JSON.stringify(await ask("Alice", child))).toContain("exactly one");
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ userId: alice!.id, subjectUserId: bob!.id }));
    expect(refusal).toHaveBeenCalledTimes(11);
    expect(JSON.stringify([read.mock.calls, refusal.mock.calls])).not.toContain("SECRET");
    for (const tool of [
      "get_session_summary",
      "get_session_event",
      "list_session_events",
      "get_session_story",
      "expand_session_turn",
      "get_session_turn_summaries",
      "get_session_name",
      "get_session_highlight",
    ] as const) {
      await expect(authorizeTool(host, tool, { session_id: child }, context)).rejects.toMatchObject({
        statusCode: 403,
      });
    }
    await expect(
      authorizeTool(host, "send_message_to_session", { target_session_id: child }, context),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await visibleSessionResults(host, [{ session_id: child }])).toEqual([]);
    const list = await sessionHandlers.list_sessions(host, {}, context);
    expect(JSON.stringify(list)).toContain("caller");
    expect(JSON.stringify(list)).not.toContain(child);
    options.cards.resolveAccess = () => access("main");
    await expect(
      authorizeTool(host, "get_session_summary", { session_id: child }, { ...context, callerSessionId: "main" }),
    ).resolves.toBeUndefined();
    const during = await resolveAgentEffectivePermission(sql, "caller", undefined, [
      { kind: "session", sessionId: child },
    ]);
    expect(during.explain("mine").level).toBe("none");
    expect((await resolveAgentEffectivePermission(sql, "caller")).explain("mine").level).toBe("manage");
  } finally {
    await db.cleanup();
  }
}, 60000);

// Exercise the worker with the actual restricted bundle from PostgreSQL.
async function checkPrompts(startup: unknown) {
  const { ExecutionContextBuilder } = await vi.importActual<{
    ExecutionContextBuilder: new (...args: unknown[]) => {
      build(task: unknown, agent: unknown): Promise<unknown>;
      buildSystemPrompt(task: unknown, agent: unknown): Promise<unknown>;
    };
  }>("../../soul-server-ts/src/context/context_builder.js");
  const { AgentRegistry } = await vi.importActual<{ AgentRegistry: new (profiles: unknown[]) => unknown }>(
    "../../soul-server-ts/src/agent_registry.js",
  );
  const agent = { id: "agent", name: "Agent", backend: "claude", workspace_dir: "/workspace" };
  const task = {
    agentSessionId: "ask",
    profileId: "agent",
    prompt: "Shared question",
    status: "running",
    createdAt: new Date(),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
  };
  const getFolderById = vi.fn();
  const builder = new ExecutionContextBuilder(
    { getFolderById },
    new AgentRegistry([agent]),
    {
      nodeId: "local",
      atom: { enabled: false },
      ownerScope: async () => startup,
    },
    { warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  );
  expect(JSON.stringify(await builder.build(task, agent))).not.toContain("PRIVATE");
  expect(JSON.stringify(await builder.buildSystemPrompt(task, agent))).not.toContain("PRIVATE");
  expect(getFolderById).not.toHaveBeenCalled();
}
