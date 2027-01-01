import { expect, it, vi } from "vitest";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import Fastify from "fastify";
import { registerAgentProfileRoutes } from "../src/node/agent_profile_routes.js";
import { createLiveAgentProfileRepository } from "../src/runtime/live_agent_profile_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createFakeAgentPortraits } from "./fake_agent_portraits.js";
import { createAgentAccessProvider } from "../src/admin/agent_access.js";

it("intersects live profile, owner and invoker permissions", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [admin] = await sql<{id: string}[]>`INSERT INTO users (email, is_admin)
      VALUES ('owner@example.test', true) RETURNING id`;
    const [member] = await sql<{id: string}[]>`INSERT INTO users (email)
      VALUES ('member@example.test') RETURNING id`;
    await sql`INSERT INTO folders (id, name) VALUES ('A', 'A'), ('B', 'B')`;
    const [role] = await sql<{id: string}[]>`INSERT INTO roles (name) VALUES ('Custom use') RETURNING id`;
    await sql`INSERT INTO role_entries (role_id, resource_kind, resource_id, level)
      VALUES (${role!.id}, 'folder', 'A', 'use')`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      VALUES (${role!.id}, 'user', ${member!.id}), (${role!.id}, 'user', ${admin!.id})`;
    const [profile] = await sql<{principal_id: string}[]>`
      INSERT INTO agent_profiles (agent_id, name, owner_user_id, summary_mode)
      VALUES ('agent', 'Agent', ${admin!.id}, true) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      SELECT id, 'agent_profile', ${profile!.principal_id} FROM roles WHERE system_key = 'admin'`;
    await sql`INSERT INTO sessions (session_id, agent_id, created_by_user_id, caller_session_id)
      VALUES ('admin', 'agent', ${admin!.id}, NULL), ('member', 'agent', ${member!.id}, NULL),
        ('child', 'agent', ${admin!.id}, 'member'), ('timer', 'agent', ${admin!.id}, NULL),
        ('card-session', 'agent', ${admin!.id}, NULL), ('cycle', 'agent', ${admin!.id}, 'cycle'),
        ('queued-session', 'agent', ${admin!.id}, NULL), ('legacy-session', 'agent', ${admin!.id}, NULL)`;
    await sql`INSERT INTO sessions (session_id, created_by_user_id, agent_owner_user_id, metadata)
      VALUES ('pas', ${admin!.id}, ${member!.id}, '[{"type":"persistent_session","value":{"enabled":true}}]')`;
    await sql`INSERT INTO recurring_jobs
      (job_id, owner_user_id, owner_email, execution_caller, name, prompt, schedule_expressions,
       timezone, node_id, agent_id, folder_id, created_idempotency_key, created_by, updated_by)
      VALUES ('job', ${member!.id}, 'member@example.test', '{}', 'Job', 'Prompt', '["0 9 * * *"]',
        'UTC', 'local', 'agent', 'A', 'create-job', 'member', 'member')`;
    await sql`INSERT INTO recurring_job_runs
      (run_id, job_id, trigger, scheduled_for, session_id, job_snapshot, state)
      VALUES ('run', 'job', 'scheduled', now(), 'timer', '{}', 'running')`;
    await sql`INSERT INTO cards (id, title, folder_id, position_key)
      VALUES ('card', 'Card', 'A', 'a'), ('queued-card', 'Queued card', 'A', 'b')`;
    await sql`UPDATE sessions SET card_id = 'queued-card' WHERE session_id = 'queued-session'`;
    await sql`INSERT INTO folder_operations
      (id, folder_id, target_kind, target_id, operation_type, actor_kind, actor_user_id, actor_session_id, payload_json, created_at)
      VALUES ('queue-create', 'A', 'card', 'queued-card', 'create_card', 'user', 'member@example.test', NULL,
        '{"queue":true}', now() - interval '1 minute'),
        ('queue-dispatch', 'A', 'card', 'queued-card', 'dispatch_card', 'system', NULL, NULL,
        '{"session_id":"queued-session"}', now()),
        ('legacy-execute', 'A', 'card', 'card', 'execute_card', 'agent', NULL, 'member',
        '{"request_id":"legacy-execution","session_id":"legacy-session"}', now())`;
    await sql`INSERT INTO card_execution_requests
      (id, idempotency_key, keys, card_id, session_id, mode, target, previous_status, actor_user_id, state)
      VALUES ('execution', 'execute-card', '{}', 'card', 'card-session', 'create', '{}', 'todo', 'member@example.test', 'succeeded'),
        ('legacy-execution', 'execute-legacy-card', '{}', 'card', 'legacy-session', 'create', '{}', 'todo', NULL, 'succeeded')`;
    const resolve = (id: string) => resolveAgentEffectivePermission(sql, id);
    await sql`INSERT INTO sessions (session_id, agent_id, created_by_user_id, caller_session_id, summary_run)
      VALUES ('summary', 'agent', ${member!.id}, 'member', true)`;
    await sql`INSERT INTO sessions (session_id, agent_id, pas_kind) VALUES ('team-summary-profile', 'agent', 'team')`;
    expect((await resolve("team-summary-profile")).summaryRun).toBe(false);
    const summary = await resolve("summary");
    expect(summary.summaryRun).toBe(true);
    expect(summary.explain("B").level).toBe("view");
    expect(summary.access.policy?.allows("B", "use")).toBe(false);
    expect((await summary.resolveProfileUse())("agent")).toBe(false);
    expect((await resolve("admin")).access.restricted).toBe(false);
    const steered = await resolveAgentEffectivePermission(sql, "admin", undefined, [
      { kind: "user", userId: member!.id },
      { kind: "session", sessionId: "child" },
    ]);
    expect(steered.access.restricted).toBe(true);
    expect(steered.explain("A").level).toBe("use");
    expect(steered.explain("B").level).toBe("none");
    expect(steered.invokerChain).toEqual(expect.arrayContaining([
      { sessionId: "admin", userId: member!.id },
      { sessionId: "child" },
      { sessionId: "member", userId: member!.id },
    ]));
    expect((await resolve("admin")).access.restricted).toBe(false);
    for (const id of ["member", "child", "timer", "pas", "card-session", "queued-session", "legacy-session"]) {
      const permission = await resolve(id);
      expect(permission.access.restricted, id).toBe(true);
      expect(permission.explain("A").level, id).toBe("use");
      expect(permission.explain("B").level, id).toBe("none");
    }
    expect((await resolve("timer")).explain("A").decidingTerm).toBe("timer");
    expect((await resolve("card-session")).explain("A").decidingTerm).toBe("card");
    for (const id of ["card-session", "queued-session", "legacy-session"]) {
      const permission = await resolve(id);
      expect(permission.access.policy?.userId).toBe(member!.id);
      expect(permission.invokerChain.at(-1)?.userId).toBe(member!.id);
    }
    await sql`INSERT INTO card_execution_requests
      (id, idempotency_key, keys, card_id, session_id, mode, target, previous_status, actor_user_id, state)
      VALUES ('resume', 'resume-card', '{}', 'card', 'card-session', 'resume', '{}', 'on_hold', NULL, 'succeeded'),
        ('resume-child', 'resume-child-card', '{}', 'card', 'child', 'resume', '{}', 'on_hold', NULL, 'succeeded'),
        ('resume-admin', 'resume-admin-card', '{}', 'card', 'admin', 'resume', '{}', 'on_hold', NULL, 'succeeded')`;
    expect((await resolve("admin")).access.restricted).toBe(false);
    expect((await resolve("card-session")).explain("A").decidingTerm).toBe("card");
    expect((await resolve("card-session")).explain("B").level).toBe("none");
    expect((await resolve("child")).explain("A").level).toBe("use");
    expect((await resolve("cycle")).access.allowedFolderIds).toEqual([]);
    await sql`UPDATE users SET is_admin = false WHERE id = ${admin!.id}`;
    expect((await resolve("admin")).explain("A").decidingTerm).toBe("owner");
    await sql`UPDATE users SET disabled = true WHERE id = ${admin!.id}`;
    const disabledSummary = await resolve("summary");
    expect(disabledSummary.access.allowedFolderIds).toEqual([]);
    expect(disabledSummary.ownerEmail).toBeNull();
    const disabled = await resolve("admin");
    expect(disabled.access.allowedFolderIds).toEqual([]);
    expect(disabled.ownerEmail).toBeNull();
    await sql`UPDATE users SET disabled = false, is_admin = true WHERE id = ${admin!.id}`;
    await sql`DELETE FROM role_assignments WHERE principal_kind = 'agent_profile' AND principal_id = ${profile!.principal_id}`;
    const [deny] = await sql<{id: string}[]>`INSERT INTO roles (name) VALUES ('Agent deny') RETURNING id`;
    await sql`INSERT INTO role_entries (role_id, resource_kind, resource_id, effect, level)
      VALUES (${deny!.id}, 'folder', 'A', 'deny', NULL)`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      VALUES (${role!.id}, 'agent_profile', ${profile!.principal_id}), (${deny!.id}, 'agent_profile', ${profile!.principal_id})`;
    expect((await resolve("admin")).explain("A")).toMatchObject({
      level: "none", decidingTerm: "profile", decidingEntry: { effect: "deny", role_id: deny!.id },
    });
  } finally {
    await db.cleanup();
  }
}, 60_000);

it("keeps parent permission when a child steers its parent without widening", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [admin] = await sql<{id: string}[]>`INSERT INTO users (email, is_admin)
      VALUES ('admin@example.test', true) RETURNING id`;
    const [member] = await sql<{id: string}[]>`INSERT INTO users (email)
      VALUES ('member@example.test') RETURNING id`;
    const [profile] = await sql<{principal_id: string}[]>`
      INSERT INTO agent_profiles (agent_id, name, owner_user_id)
      VALUES ('agent', 'Agent', ${admin!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      SELECT id, 'agent_profile', ${profile!.principal_id} FROM roles WHERE system_key = 'admin'`;
    await sql`INSERT INTO sessions (session_id, agent_id, created_by_user_id, caller_session_id)
      VALUES ('P', 'agent', ${admin!.id}, NULL), ('C', 'agent', ${admin!.id}, 'P'),
        ('G', 'agent', ${admin!.id}, 'C'), ('CM', 'agent', ${admin!.id}, 'P'),
        ('X', 'agent', ${admin!.id}, 'Y'), ('Y', 'agent', ${admin!.id}, 'X')`;
    await sql`INSERT INTO steering_launch_invokers (launch_kind, launch_id, user_ids, sender_session_ids)
      VALUES ('session', 'CM', ARRAY[${member!.id}]::uuid[], '{}')`;
    const steer = (sessionId: string, invoker: string) =>
      resolveAgentEffectivePermission(sql, sessionId, undefined, [{ kind: "session", sessionId: invoker }]);
    expect({
      childSteersParent: (await steer("P", "C")).access.restricted,
      grandchildSteersParent: (await steer("P", "G")).access.restricted,
      memberSteeredChildSteersParent: (await steer("P", "CM")).access.restricted,
      cycleAlone: (await resolveAgentEffectivePermission(sql, "X")).access.restricted,
      cycleInvoker: (await steer("P", "X")).access.restricted,
    }).toEqual({
      childSteersParent: false,
      grandchildSteersParent: false,
      memberSteeredChildSteersParent: true,
      cycleAlone: true,
      cycleInvoker: true,
    });
  } finally {
    await db.cleanup();
  }
}, 60_000);

it("copies a creator’s current roles to the new profile once", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  const { sql } = db;
  try {
    const [admin] = await sql<{id: string}[]>`INSERT INTO users (email, is_admin)
      VALUES ('admin@example.test', true) RETURNING id`;
    const [member] = await sql<{id: string}[]>`INSERT INTO users (email)
      VALUES ('member@example.test') RETURNING id`;
    const [role] = await sql<{id: string}[]>`
      INSERT INTO roles (name, migration_owner_user_id) VALUES ('Migrated', ${member!.id}) RETURNING id`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      VALUES (${role!.id}, 'user', ${member!.id})`;
    const portraits = createFakeAgentPortraits();
    const agentAccess = createAgentAccessProvider({
      provider: { currentEmail: () => null, isAdminEmail: email => email === "admin@example.test" },
      auth: { configuredToken: "local-service", environment: "production", nodeCredentials: null },
      resolveSessionOwner: async id => id === "lab-admin"
        ? {ownerEmail: "admin@example.test", callerInfo: {}, access: {restricted: false, allowedFolderIds: []}}
        : null,
      readSessionNode: async id => id === "lab-admin" ? "soulstream-lab" : null,
    });
    const resolveActorId = async (request: Parameters<NonNullable<typeof agentAccess.agentActor>>[0]) => {
      if (request.headers["x-fixture-member"]) return member!.id;
      return (await agentAccess.agentActor?.(request)) === "admin@example.test" ? admin!.id : undefined;
    };
    registerAgentProfileRoutes(app, {
      repository: createLiveAgentProfileRepository({
        resolveSql: async () => sql as unknown as LivePostgresSql,
        close: async () => {},
      }, portraits),
      bundleRepository: { list: async () => [], get: async () => null, put: async () => { throw new Error("unused"); }, delete: async () => false },
      portraits,
      resolveActorId,
    });
    for (const id of ["admin-profile", "member-profile"]) {
      const response = await app.inject({
        method: "PUT", url: `/api/agent-profiles/${id}`,
        headers: id === "member-profile" ? {"x-fixture-member": "yes"}
          : {authorization: "Bearer local-service", "x-soulstream-agent-session-id": "lab-admin",
            "x-soulstream-node-id": "soulstream-lab"},
        payload: {name: id, expected_version: null},
      });
      expect(response.statusCode, response.body).toBe(200);
    }
    await sql`DELETE FROM role_assignments WHERE principal_kind = 'user' AND principal_id = ${member!.id}`;
    expect(await sql`SELECT p.agent_id, r.name FROM agent_profiles p
      JOIN role_assignments a ON a.principal_id = p.principal_id AND a.principal_kind = 'agent_profile'
      JOIN roles r ON r.id = a.role_id ORDER BY p.agent_id, r.name`).toEqual([
      {agent_id: "admin-profile", name: "admin"}, {agent_id: "member-profile", name: "Migrated"},
    ]);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 60_000);

it("limits profile home access to the owner or starter and never widens it through steering", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [alice, bob, admin] = await sql`INSERT INTO users(email,is_admin) VALUES
      ('alice@home.test',false),('bob@home.test',false),('admin@home.test',true) RETURNING id`;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('home','Home','home',${alice!.id})`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES
      ('mine','Mine',${alice!.id}),('shared','Shared',${admin!.id})`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES
      ('mine','mine',${alice!.id}),('alice','shared',${alice!.id}),
      ('bob','shared',${bob!.id}),('admin','shared',${admin!.id})`;
    for (const id of ["mine","alice","bob","admin"]) {
      const run = await resolveAgentEffectivePermission(sql,id);
      expect(run.explain("home").level,id).toBe(["mine","alice"].includes(id) ? "manage" : "none");
    }
    const steered = await resolveAgentEffectivePermission(sql,"alice",undefined,[{kind:"user",userId:bob!.id}]);
    expect(steered.explain("home").level).toBe("none");
    const direct = await resolveAgentEffectivePermission(sql, "admin", undefined, [{kind:"user", userId:alice!.id}]);
    const viaAgent = await resolveAgentEffectivePermission(sql, "admin", undefined, [{kind:"session", sessionId:"alice"}]);
    expect(direct.explain("home").level).toBe("none");
    expect(viaAgent.explain("home").level).toBe("none");
    const reverse = await resolveAgentEffectivePermission(sql, "alice", undefined, [{kind:"session", sessionId:"admin"}]);
    expect(reverse.explain("home").level).toBe("none");
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,caller_session_id)
      VALUES ('kid','shared',${admin!.id},'alice'),('grandkid','shared',${admin!.id},'kid')`;
    const descendantLevels = [];
    for (const sender of ["kid", "grandkid"]) {
      const standalone = await resolveAgentEffectivePermission(sql, sender);
      const parent = await resolveAgentEffectivePermission(sql, "alice", undefined, [{kind:"session", sessionId:sender}]);
      descendantLevels.push([sender, standalone.explain("home").level, parent.explain("home").level]);
    }
    expect(descendantLevels).toEqual([["kid","manage","manage"], ["grandkid","manage","manage"]]);
    await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
      VALUES ('session','kid',ARRAY[${bob!.id}]::uuid[],'{}')`;
    const narrowed = await resolveAgentEffectivePermission(sql, "alice", undefined, [{kind:"session", sessionId:"grandkid"}]);
    expect(narrowed.explain("home").level).toBe("none");
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,caller_session_id)
      VALUES ('parent','shared',${admin!.id},NULL),('child','shared',${admin!.id},'parent')`;
    await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
      VALUES ('session','parent',ARRAY[${alice!.id}]::uuid[],'{}')`;
    expect((await resolveAgentEffectivePermission(sql,"child")).explain("home").level).toBe("none");
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('other','Other','home',${bob!.id})`;
    await sql`INSERT INTO sessions(session_id,created_by_user_id,agent_owner_user_id,metadata)
      VALUES ('persistent',${admin!.id},${alice!.id},'[{"type":"persistent_session","value":{"enabled":true}}]')`;
    const persistent = await resolveAgentEffectivePermission(sql,"persistent");
    expect(persistent.explain("home").level).toBe("manage");
    expect(persistent.explain("other").level).toBe("none");
    const [role] = await sql`INSERT INTO roles(name) VALUES ('Home deny') RETURNING id`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT ${role!.id},'agent_profile',principal_id FROM agent_profiles WHERE agent_id='shared'`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,effect,level)
      VALUES (${role!.id},'folder','home','deny',NULL), (${role!.id},'folder','other','allow','manage')`;
    const unrelated = await resolveAgentEffectivePermission(sql, "admin");
    expect(unrelated.explain("other").level).toBe("none");
    expect((await resolveAgentEffectivePermission(sql,"alice")).explain("home").level).toBe("none");
  } finally {
    await db.cleanup();
  }
});

async function withSiblingRuns(check: (sql: Awaited<ReturnType<typeof openIsolatedPostgres>>["sql"], a: string, b: string) => Promise<void>) {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const [creator, a, b] = await sql<{id:string}[]>`INSERT INTO users(email,is_admin) VALUES
      ('creator@example.test',true),('first@example.test',false),('second@example.test',false) RETURNING id`;
    await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES ('first','First','home',${a!.id})`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${creator!.id})`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id) VALUES
      ('root','agent',${creator!.id}),('shared','agent',${creator!.id})`;
    for (const [id, owner] of [["left",a!.id],["right",b!.id]] as const) {
      await sql`INSERT INTO sessions(session_id,created_by_user_id,agent_owner_user_id,metadata)
        VALUES (${id},${creator!.id},${owner},'[{"type":"persistent_session","value":{"enabled":true}}]')`;
      await sql`WITH h AS (
        INSERT INTO handovers(user_id,atom_state,ended_at) VALUES (${creator!.id},'not_connected',now()) RETURNING id
      ) INSERT INTO handover_items(handover_id,kind,item_id,title,decision,decided_at,given_to_user_id)
        SELECT id,'persistent_session',${id},'Assistant','given',now(),${owner} FROM h`;
      await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
        VALUES ('session',${id},'{}',ARRAY['shared'])`;
    }
    await check(sql,a!.id,b!.id);
  } finally {
    await cleanup();
  }
}

const siblings = ["left","right"].map(sessionId => ({ kind: "session" as const, sessionId }));

it("reads each session row once across sibling steering runs", () => withSiblingRuns(async sql => {
  let reads = 0;
  const counted = new Proxy(sql, { apply(target, receiver, args) {
    if (args[0].join("").includes("WITH session_input AS")) reads++;
    return Reflect.apply(target, receiver, args);
  } });
  await resolveAgentEffectivePermission(counted,"root",undefined,siblings);
  expect(reads).toBe(4);
}), 60_000);

it("intersects both starters of a shared steering session", () => withSiblingRuns(async (sql,a,b) => {
  const result = await resolveAgentEffectivePermission(sql,"root",undefined,siblings);
  expect(result.invokerChain.filter(i => i.sessionId === "shared").map(i => i.userId)).toEqual([a,b]);
  expect(result.explain("first").level).toBe("none");
}), 60_000);

it("transfers the stored steering identity along a personal PAS chain", () => withSiblingRuns(async (sql,a) => {
  const result = await resolveAgentEffectivePermission(sql,"left");
  expect(result.invokerChain.map(i => i.userId)).toEqual([a,a]);
}), 60_000);

it("rereads a session row once when the first read is empty", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const [admin] = await sql<{id:string}[]>`INSERT INTO users(email,is_admin)
      VALUES ('admin@reread.test',true) RETURNING id`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${admin!.id})`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT r.id,'agent_profile',p.principal_id FROM roles r, agent_profiles p
      WHERE r.system_key='admin' AND p.agent_id='agent'`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,caller_session_id) VALUES
      ('parent','agent',${admin!.id},NULL),('child','agent',${admin!.id},'parent')`;
    let missed = false;
    const flaky = new Proxy(sql, { apply(target, receiver, args) {
      if (!missed && args[0].join("").includes("WITH session_input AS") && args[1] === "parent") {
        missed = true;
        return Promise.resolve([]);
      }
      return Reflect.apply(target, receiver, args);
    } });
    const result = await resolveAgentEffectivePermission(flaky,"child");
    expect(result.access.restricted).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("parent");
  } finally {
    warn.mockRestore();
    await db.cleanup();
  }
}, 60_000);

it("stays restricted when a lineage session is really missing", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const [admin] = await sql<{id:string}[]>`INSERT INTO users(email,is_admin)
      VALUES ('admin@missing.test',true) RETURNING id`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${admin!.id})`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT r.id,'agent_profile',p.principal_id FROM roles r, agent_profiles p
      WHERE r.system_key='admin' AND p.agent_id='agent'`;
    await sql`INSERT INTO folders(id,name) VALUES ('A','A'),('B','B')`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id,caller_session_id) VALUES
      ('child','agent',${admin!.id},'gone')`;
    const result = await resolveAgentEffectivePermission(sql,"child");
    expect(result.access.restricted).toBe(true);
    expect(result.explain("A").level).toBe("none");
    expect(result.explain("B").level).toBe("none");
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
    await db.cleanup();
  }
}, 60_000);

it("resolves sessions that all steer each other without walking every path", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  try {
    const [admin, member] = await sql<{id:string}[]>`INSERT INTO users(email,is_admin) VALUES
      ('admin@mesh.test',true),('member@mesh.test',false) RETURNING id`;
    await sql`INSERT INTO folders(id,name) SELECT 'f' || n, 'F' || n FROM generate_series(1,300) n`;
    await sql`INSERT INTO agent_profiles(agent_id,name,owner_user_id) VALUES ('agent','Agent',${admin!.id})`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT r.id,'agent_profile',p.principal_id FROM roles r, agent_profiles p WHERE r.system_key='admin'`;
    await sql`INSERT INTO sessions(session_id,agent_id,created_by_user_id)
      SELECT 's' || n,'agent',${admin!.id} FROM generate_series(1,40) n`;
    await sql`INSERT INTO steering_launch_invokers(launch_kind,launch_id,user_ids,sender_session_ids)
      SELECT 'session','s' || n,'{}',ARRAY(SELECT 's' || m FROM generate_series(1,40) m WHERE m <> n)
      FROM generate_series(1,40) n`;
    const open = await resolveAgentEffectivePermission(sql, "s1");
    expect(open.access.restricted).toBe(false);
    expect(open.invokerChain).toHaveLength(40);
    expect(open.explain("f1").terms).toHaveLength(120);
    // One limited person anywhere in the mesh still limits every session in it.
    await sql`UPDATE sessions SET created_by_user_id=${member!.id} WHERE session_id='s40'`;
    const limited = await resolveAgentEffectivePermission(sql, "s1");
    expect(limited.access.restricted).toBe(true);
    expect(limited.access.allowedFolderIds).toEqual([]);
    expect(limited.explain("f1")).toMatchObject({ level: "none", decidingTerm: "starter", decidingSessionId: "s40" });
  } finally {
    await cleanup();
  }
}, 60_000);
