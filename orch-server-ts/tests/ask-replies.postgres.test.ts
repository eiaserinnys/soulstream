import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { TaskCompletionNotifier } from "../../soul-server-ts/src/task/completion_notifier.js";
import { requestProfileUse } from "../../soul-server-ts/src/control_plane/profile_use_client.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import {
  createSessionStartSources,
  SessionReadCompositeRepository,
} from "../src/control_plane/repositories/session_read_composite.js";
import { askAssistant, isAskRun } from "../src/mcp/ask_assistant.js";
import { workerScope } from "../src/mcp/worker_scope.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { replayPendingImmediateDeliveriesForNode } from "../src/production.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { createProfileUseAccess } from "../src/session/profile_use_access.js";
import { SessionCommandRouter, steeringNextTurn } from "../src/session/session_command_router.js";
import { registerSessionCommandRoutes } from "../src/session/session_command_routes.js";
import { registerSessionActionCommandRoutes } from "../src/session/session_action_command_routes.js";
import {
  captureSteeringLaunchInvokers,
  readSteeringDeliveryInvokers,
  reserveAskRun,
} from "../src/session/steering_delivery_invoker.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

type Db = Awaited<ReturnType<typeof openIsolatedPostgres>>;

async function setup({ sql }: Db) {
  const users = await sql<{ id: string }[]>`INSERT INTO users(email,display_name,is_admin)
    VALUES ('x@example.org','X',true),('bob@example.org','Bob',false),('c@example.org','C',false) RETURNING id`;
  const x = users[0]!.id,
    bob = users[1]!.id,
    third = users[2]!.id;
  await sql`INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('multi_user','{"enabled":true}','test')
    ON CONFLICT(setting_key) DO UPDATE SET value=EXCLUDED.value`;
  await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('private','Private',${x}),('agent','Agent',${x})`;
  await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
    SELECT r.id,'agent_profile',p.principal_id FROM roles r CROSS JOIN agent_profiles p
    WHERE r.system_key='admin' AND p.agent_id IN ('private','agent')`;
  await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('a','A','home',${x}),('b','B','home',${bob})`;
  await sql`INSERT INTO folders(id,name) VALUES ('shared','Shared')`;
  await sql`INSERT INTO sessions(session_id,node_id,folder_id,agent_id,created_by_user_id,registered_starter_user_id,execution_registration_id)
    VALUES ('caller','local','shared','private',${x},${x},'reg')`;
  await sql`INSERT INTO sessions(session_id,folder_id,agent_id,agent_owner_user_id,created_by_user_id,pas_kind,metadata,model_preset)
    VALUES ('main','b','agent',${bob},${bob},'main','[{"type":"persistent_session","value":{"enabled":true}}]','model')`;
  const registry = new InMemoryNodeRegistry();
  registry.registerNode({
    type: "node_register",
    node_id: "local",
    supported_backends: ["claude"],
    agents: [{ id: "agent", backend: "claude", default_preset: "model" }],
    model_presets: [{ id: "model", label: "Model", backend: "claude", available: true }],
  });
  const node = registry.getConnectedNode("local")!;
  vi.spyOn(registry, "getConnectedNode").mockReturnValue(node);
  node.capabilities.non_admin_sandbox_v1 = true;
  node.capabilities.steering_scope_v1 = true;
  const state = { backend: "claude", account: true };
  const router = new SessionCommandRouter({
    registry,
    findSessionOwnerNodeId: async () => "local",
    resolveExecutionTier: async (id, launch, delivery, _preview, proposed) => {
      const people = proposed ?? (await readSteeringDeliveryInvokers(sql, id, delivery ? [delivery] : []));
      const { access } = await resolveAgentEffectivePermission(sql, id, launch, people);
      return {
        tier: access.restricted ? "restricted" : "full",
        backend: launch ? "claude" : state.backend,
        steeringNextTurn: steeringNextTurn(access.restricted, id, x, people),
        accounts: {
          customEndpoint: () => false,
          reportDenied: vi.fn(),
          scopes: {
            claude: state.account ? { kind: "all" } : { kind: "accounts", accountIds: [] },
            codex: { kind: "all" },
            antigravity: { kind: "all" },
          },
        },
      };
    },
  });
  return { x, bob, third, router, node, state };
}

it("distinguishes a captured child from a question and preflights the answer before reserving", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const { x, bob, third, router, node, state } = await setup(db);
    const reads = new SessionReadRepository(sql as never);
    const composite = new SessionReadCompositeRepository(
      reads,
      {} as never,
      {} as never,
      createSessionStartSources(sql as never),
    );
    const addChild = async (id: string) => {
      await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,folder_id,caller_session_id,status)
        VALUES (${id},'agent',${x},'b','caller','running')`;
    };
    const send = vi.fn(async ({ command }: { command: { message: { agentSessionId: string } } }) => {
      const id = command.message.agentSessionId;
      await addChild(id);
      return { status: "ok" };
    });
    const refusal = vi.fn();
    const host = {
      askSql: sql,
      audit: { recordRefusal: refusal },
      isAskRun: (id: string) => isAskRun(sql, id),
      cluster: {
        logger: console,
        readSession: (id: string) => reads.getSession(id),
        centralAgentProfiles: {},
        sessions: {
          router: {
            checkAnswerTurn: router.checkAnswerTurn.bind(router),
            waitForNode: async () => {},
            selectLaunchNode: async () => ({ node, profileId: "agent" }),
            createSession: (message: unknown) => ({ node, command: { message } }),
          },
          bridge: { sendPendingCommand: send },
        },
      },
      workerRepositories: async () => ({ sessionReadComposites: composite, sessionReads: reads }),
      cards: { cardServiceProvider: async () => ({ getAssignedCardContext: async () => null }) },
    } as unknown as McpHostOptions;
    const checkScope = async (id: string, question: boolean) => {
      const permission = await resolveAgentEffectivePermission(sql, id);
      expect(await isAskRun(sql, id)).toBe(question);
      expect(permission.explain("b").level === "none").toBe(question);
      if (!question) expect(permission.access.restricted).toBe(true);
      if (question) expect(permission.explain("a").level).toBe("none");
      for (const args of [{ startup: true }, {}]) {
        await workerScope(
          host,
          { ownerEmail: "x@example.org", callerInfo: {}, access: permission.access } as never,
          id,
          args,
        );
      }
    };
    await sql`INSERT INTO session_deliveries(delivery_id,target_session_id,relation_key,intent,source,payload_hash)
      VALUES ('turn','caller','turn','human_live_steer','user_message','fixture')`;
    await sql`INSERT INTO steering_delivery_invokers(delivery_id,user_id) VALUES ('turn',${bob})`;
    await sql`INSERT INTO steering_active_turns VALUES ('caller','reg','turn',ARRAY['turn'],true)`;
    await captureSteeringLaunchInvokers(sql, "session", "ordinary", "caller");
    await addChild("ordinary");
    await checkScope("ordinary", false);
    await sql`UPDATE steering_active_turns SET active=false`;
    await checkScope("ordinary", false);
    const ask = () =>
      askAssistant(
        host,
        { person: "Bob", question: "Hello" },
        { principal: "internal", callerSessionId: "caller", nodeId: "local" },
      );
    const refused = async () => {
      expect(JSON.stringify(await ask())).toContain("can't receive an answer");
      expect(await sql`SELECT launch_id FROM steering_launch_invokers`).toMatchObject([{ launch_id: "ordinary" }]);
      expect(send).not.toHaveBeenCalled();
      expect(await sql`SELECT session_id FROM sessions WHERE caller_session_id='caller'`).toMatchObject([
        { session_id: "ordinary" },
      ]);
    };
    for (const backend of ["codex", "antigravity", "claude"]) {
      state.backend = backend;
      if (backend === "claude") node.capabilities.non_admin_sandbox_v1 = false;
      await refused();
    }
    node.capabilities.non_admin_sandbox_v1 = true;
    node.capabilities.steering_scope_v1 = false;
    await refused();
    node.capabilities.steering_scope_v1 = true;
    state.account = false;
    await refused();
    expect(refusal).toHaveBeenCalledTimes(5);
    state.account = true;
    for (const backend of ["claude", "codex", "antigravity"]) {
      state.backend = backend;
      if (backend !== "claude") await sql`UPDATE users SET is_admin=true WHERE id=${bob}`;
      expect(await ask()).toMatchObject({ structuredContent: { accepted: true } });
      const id = send.mock.calls.at(-1)![0].command.message.agentSessionId;
      await sql`UPDATE steering_delivery_invokers SET user_id=${third} WHERE delivery_id='turn'`;
      await sql`UPDATE steering_active_turns SET active=true`;
      expect((await resolveAgentEffectivePermission(sql, "caller")).runPeople).toContain(third);
      await checkScope(id, true);
      await sql`UPDATE steering_active_turns SET active=false`;
      await sql`UPDATE sessions SET status='completed' WHERE session_id=${id}`;
    }
  } finally {
    await db.cleanup();
  }
}, 60000);

it("resumes only the verified asker and preserves the delivery cap locally, by relay and by replay", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const app = Fastify();
  try {
    const { x, bob, router, node } = await setup(db);
    const source = randomUUID();
    await reserveAskRun(sql, source, bob);
    await sql`INSERT INTO sessions(session_id,node_id,agent_id,created_by_user_id,folder_id,caller_session_id,status)
      VALUES (${source},'local','agent',${x},'b','caller','completed'),
             ('ordinary','local','agent',${bob},'b','caller','completed'),
             ('other','local','private',${x},'shared',NULL,'completed')`;
    await sql`INSERT INTO steering_launch_invokers(launch_kind, launch_id, user_ids, sender_session_ids) VALUES ('session','ordinary',ARRAY[${bob}::uuid],'{}')`;
    const profile = createProfileUseAccess({ resolveSql: async () => sql as never, close: async () => {} }, vi.fn());
    const ledger = new SessionDeliveryRepository(sql);
    const arrivals: { id: string; text: string; tier: unknown }[] = [];
    const receive = async (id: string, text: string, delivery: string) => {
      const command = await router.prepareExecutionCommand(node, {
        type: "intervene",
        agentSessionId: id,
        delivery_id: delivery,
      });
      arrivals.push({ id, text, tier: command.required_execution_tier });
      return { status: "ok", type: "intervene_ack", outcome: "delivered", delivered: true };
    };
    const transport = {
      routeExistingSessionPendingCommand: async (payload: unknown) => payload,
      selectLaunchNode: async () => ({ profileId: "private", node }),
      waitForNode: async () => {},
    } as never;
    const bridge = {
      sendPendingCommand: async (cmd: { agentSessionId: string; text: string; delivery_id: string }) =>
        receive(cmd.agentSessionId, cmd.text, cmd.delivery_id),
    } as never;
    const ordinaryUse = (agent: string) => profile.require({ sessionId: source }, agent, "mcp");
    registerSessionCommandRoutes(app, {
      router: transport,
      bridge,
      nodeCredentials: null,
      completionProfile: {
        verifiedSource: async (request) => String(request.headers["x-soulstream-agent-session-id"]),
        requireCompletion: profile.requireCompletion,
      },
      requireProfileUse: (_, agent) => ordinaryUse(agent),
      createSessionLifecycle: { prepare: async ({ body }) => ({ payload: body, requireProfileUse: ordinaryUse }) },
    });
    registerSessionActionCommandRoutes(app, {
      router: transport,
      bridge,
      completionProfile: profile,
      isWorkerRelay: () => true,
      resolveWorkerCompletionCaller: async (_, target, child, id) => {
        const row = await ledger.get(id!);
        return row?.intent === "completion_notification" &&
          row.target_session_id === target &&
          child === row.source_session_id
          ? child
          : null;
      },
      requireResumeProfile: (_, target) => profile.requireResume(target, ordinaryUse),
    });
    const orch = { baseUrl: "https://orch.test", headers: {} };
    const paths: string[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      paths.push(path);
      const response = await app.inject({
        method: "POST",
        url: path,
        headers: Object.fromEntries(new Headers(init?.headers)),
        payload: JSON.parse(String(init?.body)),
      });
      return new Response(response.body || null, { status: response.statusCode });
    };
    const reads = new SessionReadRepository(sql as never);
    let revision = 0;
    for (const status of ["completed", "interrupted"]) {
      await sql`UPDATE sessions SET status=${status} WHERE session_id='caller'`;
      for (const mode of ["local", "relay", "replay"]) {
        paths.length = 0;
        arrivals.length = 0;
        const local = {
          addIntervention: async (params: { agentSessionId: string; text: string; deliveryId: string }) =>
            receive(params.agentSessionId, params.text, params.deliveryId),
        };
        const notifier = new TaskCompletionNotifier(
          "local",
          local as never,
          { hasPortrait: () => false } as never,
          vi.fn(),
          app.log as never,
          orch,
          fetchImpl,
          {
            getSession: (id: string) => reads.getSession(id),
            getSessionOwnerNode: async () => ({ node_id: mode === "relay" ? "remote" : "local" }),
            readEvents: async () => [],
          } as never,
          true,
          ledger as never,
        );
        const answer = "answer " + status + " " + mode;
        const task = {
          agentSessionId: source,
          callerSessionId: "caller",
          terminalEventId: ++revision,
          status: "completed",
          lastAssistantText: answer,
        } as never;
        if (mode === "replay") {
          // Stop after durable registration, before the worker can take the first attempt.
          vi.spyOn(ledger, "claimAttemptForTarget").mockRejectedValueOnce(new Error("offline"));
        }
        expect(await notifier.notify(task)).toEqual({ kind: "registered" });
        if (mode === "replay") {
          expect(arrivals).toEqual([]);
          await replayPendingImmediateDeliveriesForNode({
            nodeId: "local",
            connectionId: "test",
            deliveries: ledger,
            sessionRouter: transport,
            sessionBridge: bridge,
            profileUse: profile,
            warn: (message) => {
              throw new Error(message);
            },
          });
        }
        expect(paths).toEqual(
          mode === "local"
            ? ["/api/agent-profiles/private/use"]
            : mode === "relay"
              ? ["/api/sessions/caller/intervene"]
              : [],
        );
        expect(arrivals, answer).toEqual([{ id: "caller", text: expect.stringContaining(answer), tier: "restricted" }]);
        await notifier.notify(task);
        expect(arrivals).toHaveLength(1);
        expect((await resolveAgentEffectivePermission(sql, "caller")).access.restricted).toBe(false);
      }
    }
    const deny = async (from: string, target?: string, agent = "private") => {
      const response = await requestProfileUse(orch, "local", from, agent, fetchImpl, target);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "PROFILE_USE_DENIED" } });
    };
    await deny("ordinary", "caller");
    await deny(source, "other");
    await deny(source, "caller", "agent");
    await deny(source);
    await expect(
      profile.requireDeliveryResume(
        { source_session_id: source, delivery_id: "message", intent: "durable_next_turn" },
        "caller",
      ),
    ).rejects.toMatchObject({ code: "PROFILE_USE_DENIED" });
    const message = await app.inject({
      method: "POST",
      url: "/api/sessions/caller/intervene",
      payload: { text: "ordinary" },
    });
    expect(message.json()).toMatchObject({ error: { code: "PROFILE_USE_DENIED" } });
    const launch = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: { profile: "private", prompt: "launch", caller_session_id: source },
    });
    expect(launch.json()).toMatchObject({ error: { code: "PROFILE_USE_DENIED" } });
    await sql`UPDATE users SET is_admin=false WHERE id=${x}`;
    await deny(source, "caller");
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60000);
