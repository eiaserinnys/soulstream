import Fastify from "fastify";
import { expect, it } from "vitest";
import { createAgentOwnerAccessChange } from "../src/admin/agent_owner_access_change.js";
import { registerAdminUsersRoutes } from "../src/admin/admin_users_routes.js";
import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SessionDeliveryRepository } from "../src/control_plane/repositories/session_delivery_repository.js";
import { createIdentityAwareAdminUsersRepository, createLiveAdminUsersRouteProvider } from "../src/runtime/live_admin_users_route_provider.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { registerCoordinatorSettingsRoutes } from "../src/session/coordinator_settings_routes.js";
import { registerSessionCommandRoutes } from "../src/session/session_command_routes.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createActionHarness } from "./session-action-command-test-helpers.js";
import { resolverFor } from "./sql_test_helpers.js";

const operatorEmail = "operator@example.test";
const ownerEmail = "agent-owner@example.test";
const ownerRoute = `/api/admin/users/${ownerEmail}`;
const ownedProfile = "claude-agent-q";
const pas = [{ type: "persistent_session", value: { enabled: true } }];

async function withOwner(
  run: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>,
  options: { admin?: boolean; coordinator?: boolean; ownsAgents?: boolean; rejectNotice?: boolean } = {},
) {
  const db = await openIsolatedPostgres();
  try {
    const fixture = await setup(db, options);
    try {
      await run(fixture);
    } finally {
      await Promise.all([fixture.app.close(), fixture.node.app.close()]);
    }
  } finally {
    await db.cleanup();
  }
}

async function setup(
  { sql }: Awaited<ReturnType<typeof openIsolatedPostgres>>,
  { admin = false, coordinator = true, ownsAgents = true, rejectNotice = false } = {},
) {
  const [operator] = await sql<{ id: string }[]>`
    INSERT INTO users (email, is_admin) VALUES (${operatorEmail}, true) RETURNING id`;
  const [owner] = await sql<{ id: string }[]>`
    INSERT INTO users (email, display_name, is_admin) VALUES (${ownerEmail}, 'Previous owner', ${admin}) RETURNING id`;
  const [role] = await sql<{ id: string }[]>`INSERT INTO roles (name) VALUES ('Agent owner role') RETURNING id`;
  await sql`INSERT INTO role_entries (role_id, resource_kind, level) VALUES (${role!.id}, 'folder_root', 'use')`;
  await sql`INSERT INTO role_assignments (principal_kind, principal_id, role_id) VALUES ('user', ${owner!.id}, ${role!.id})`;
  await sql`INSERT INTO sessions (session_id, node_id, metadata, agent_owner_user_id)
    VALUES ('sess-contract', 'fake-node', ${sql.json(pas)}, ${operator!.id})`;
  if (ownsAgents) {
    const [profile] = await sql<{ principal_id: string }[]>`
      INSERT INTO agent_profiles (agent_id, name, owner_user_id)
      VALUES (${ownedProfile}, 'Writing profile', ${owner!.id}) RETURNING principal_id`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      SELECT id, 'agent_profile', ${profile!.principal_id} FROM roles WHERE system_key = 'admin'`;
    await sql`INSERT INTO sessions (session_id, status, node_id, agent_id, created_by_user_id)
      VALUES ('profile-run', 'running', 'fake-node', ${ownedProfile}, ${operator!.id})`;
    await sql`INSERT INTO sessions (session_id, status, node_id, display_name, agent_owner_user_id, metadata)
      VALUES ('personal-pas', 'running', 'fake-node', 'Personal PAS', ${owner!.id}, ${sql.json(pas)})`;
  }
  await sql`INSERT INTO agent_profiles (agent_id, name, owner_user_id)
    VALUES ('operator-profile', 'Operator profile', ${operator!.id})`;
  await sql`INSERT INTO sessions (session_id, status, node_id, agent_id, created_by_user_id)
    VALUES ('invoked-run', 'running', 'fake-node', 'operator-profile', ${owner!.id})`;

  const runningSessions = ["invoked-run"];
  if (ownsAgents) {
    await sql`INSERT INTO sessions (session_id, status, node_id, agent_id, caller_session_id)
      VALUES ('child-run', 'running', 'fake-node', 'operator-profile', 'profile-run'),
        ('grandchild-run', 'running', 'fake-node', 'operator-profile', 'child-run')`;
    runningSessions.push("profile-run", "personal-pas", "child-run", "grandchild-run");
  }

  const node = createActionHarness({ maxConcurrent: 8, ackFor: message => {
    if (rejectNotice && message.type === "intervene") {
      return { status: "error", code: "INTERVENE_FAILED", message: "Coordinator rejected the notice" };
    }
    if (message.type === "create_session") {
      return { type: "session_created", agentSessionId: message.agentSessionId };
    }
    return {};
  } });
  for (const id of runningSessions) {
    node.registry.receiveNodeMessage("fake-node", {
      type: "session_created", session: { agent_session_id: id, status: "running" },
    });
  }
  node.registry.receiveNodeMessage("fake-node", {
    type: "runner_inventory", running_session_ids: runningSessions,
  });
  const app = Fastify();
  const repository = createIdentityAwareAdminUsersRepository({ sqlResolver: resolverFor(sql as unknown as LivePostgresSql) });
  const adminAccess = { currentEmail: () => operatorEmail, isAdminEmail: (email: string) => email === operatorEmail };
  const provider = createLiveAdminUsersRouteProvider({
    ...adminAccess, repository, listFolders: () => [], broadcastAccessChange: () => {},
  });
  registerAdminUsersRoutes(app, { provider: {
    ...provider,
    agentOwnerAccessChange: createAgentOwnerAccessChange({
      router: node.router, bridge: node.bridge,
      deliveryRepositoryProvider: async () => new SessionDeliveryRepository(sql as unknown as SqlClient),
    }),
  } });
  registerCoordinatorSettingsRoutes(app, { ...adminAccess, resolveSql: async () => sql as unknown as SqlClient });
  registerSessionCommandRoutes(app, { router: node.router, bridge: node.bridge, nodeCredentials: null });
  if (coordinator) {
    const response = await app.inject({
      method: "PUT", url: "/api/settings/coordinator", payload: { session_id: "sess-contract", expectedVersion: 0 },
    });
    expect(response.statusCode).toBe(200);
  }
  return { sql, app, node, owner: owner!.id, operator: operator!.id, role: role!.id };
}

it("stops owned and invoked sessions, sends one system notice, and restores access after hand-over", async () => {
  await withOwner(async ({ app, sql, node, operator }) => {
    const disable = () => app.inject({ method: "PATCH", url: ownerRoute, payload: { disabled: true } });
    expect((await disable()).statusCode).toBe(200);
    expect((await disable()).statusCode).toBe(200);
    const stops = node.sent.filter(message => message.type === "interrupt_session");
    expect(stops.map(message => message.agentSessionId).sort()).toEqual(["child-run", "grandchild-run", "invoked-run", "personal-pas", "profile-run"]);
    expect(stops.every(message => message.reason === "owner disabled")).toBe(true);
    const notices = node.sent.filter(message => message.type === "intervene");
    expect(notices).toEqual([expect.objectContaining({
      agentSessionId: "sess-contract", user: "system", caller_info: { source: "system" },
      text: expect.stringMatching(/^(?!.*(?:Writing profile|Personal PAS))\[Agent owner disabled\] Previous owner \(agent-owner@example\.test\) was disabled at .+\. 2 items await handover\. Open Settings > Handover\.$/),
    })]);
    expect(await sql`SELECT result FROM audit_entries WHERE action = 'agent_owner.stop'`)
      .toEqual(Array.from({ length: 5 }, () => ({ result: "allowed" })));
    expect(await sql`SELECT result FROM audit_entries WHERE action = 'agent_owner.disable_notice'`)
      .toEqual([{ result: "allowed" }]);
    expect((await resolveAgentEffectivePermission(sql, "profile-run")).ownerEmail).toBeNull();
    const handOver = await app.inject({
      method: "POST", url: "/api/admin/agent-owners/hand-over",
      payload: { kind: "profile", id: ownedProfile, expected_version: 1, owner_user_id: operator },
    });
    expect(handOver.statusCode).toBe(204);
    const start = await app.inject({
      method: "POST", url: "/api/sessions", payload: { profile: ownedProfile, prompt: "Start again" },
    });
    expect(start.statusCode, start.body).toBe(201);
    const { agentSessionId } = start.json();
    expect(node.sent.at(-1)).toMatchObject({ type: "create_session", agentSessionId, profile: ownedProfile });
    // Project the new worker session into the database used by the access check.
    await sql`INSERT INTO sessions (session_id, status, agent_id, created_by_user_id)
      VALUES (${agentSessionId}, 'running', ${ownedProfile}, ${operator})`;
    const restarted = await resolveAgentEffectivePermission(sql, agentSessionId);
    expect(restarted).toMatchObject({ ownerEmail: operatorEmail, agentOwnerUserId: operator });
    expect(restarted.access.restricted).toBe(false);
  });
}, 60_000);

it("interrupts owned sessions after a group role entry loses access", async () => {
  await withOwner(async ({ app, sql, node, role, owner }) => {
    const [group] = await sql<{ id: string }[]>`INSERT INTO groups (name) VALUES ('Agent team') RETURNING id`;
    await sql`DELETE FROM role_assignments WHERE principal_id = ${owner}`;
    await sql`INSERT INTO role_assignments (principal_kind, principal_id, role_id) VALUES ('group', ${group!.id}, ${role})`;
    await sql`INSERT INTO group_members (group_id, user_id) VALUES (${group!.id}, ${owner})`;
    const result = await app.inject({
      method: "POST", url: "/api/admin/roles", payload: { id: role, name: "Agent owner role", entries: [] },
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(node.sent).toEqual([
      expect.objectContaining({ agentSessionId: "child-run", reason: "owner access changed" }),
      expect.objectContaining({ agentSessionId: "grandchild-run", reason: "owner access changed" }),
      expect.objectContaining({ agentSessionId: "personal-pas", reason: "owner access changed" }),
      expect.objectContaining({ agentSessionId: "profile-run", reason: "owner access changed" }),
    ]);
  });
}, 60_000);

it("stops a session invoked by a user who owns no agents and sends no notice", async () => {
  await withOwner(async ({ app, sql, node }) => {
    expect((await app.inject({ method: "PATCH", url: ownerRoute, payload: { disabled: true } })).statusCode).toBe(200);
    expect(node.sent).toEqual([expect.objectContaining({ type: "interrupt_session", agentSessionId: "invoked-run" })]);
    expect(await sql`SELECT delivery_id FROM session_deliveries`).toEqual([]);
  }, { ownsAgents: false });
}, 60_000);

it.each([
  { coordinator: false, rejectNotice: false, reason: "Coordinator is not configured" },
  { coordinator: true, rejectNotice: true, reason: "Coordinator delivery returned HTTP" },
])("keeps disabled agents available for hand-over when the notice fails ($reason)", async options => {
  await withOwner(async ({ app, sql }) => {
    expect((await app.inject({ method: "PATCH", url: ownerRoute, payload: { disabled: true } })).statusCode).toBe(200);
    const response = await app.inject("/api/admin/agent-owners");
    expect(response.json().agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "profile", id: ownedProfile, owner_disabled_at: expect.any(String) }),
      expect.objectContaining({ kind: "persistent_session", id: "personal-pas", owner_disabled_at: expect.any(String) }),
    ]));
    expect(await sql`SELECT result, reason FROM audit_entries WHERE action = 'agent_owner.disable_notice'`)
      .toEqual([{ result: "failed", reason: expect.stringContaining(`Notice not delivered: ${options.reason}`) }]);
  }, options);
}, 60_000);

it.each([false, true])("removes a role from an owner with is_admin=%s", async admin => {
  await withOwner(async ({ app, node }) => {
    expect((await app.inject({ method: "PATCH", url: ownerRoute, payload: { roleIds: [] } })).statusCode).toBe(200);
    expect(node.sent).toEqual(admin ? [] : [
      expect.objectContaining({ agentSessionId: "child-run", reason: "owner access changed" }),
      expect.objectContaining({ agentSessionId: "grandchild-run", reason: "owner access changed" }),
      expect.objectContaining({ type: "interrupt_session", agentSessionId: "personal-pas", reason: "owner access changed" }),
      expect.objectContaining({ type: "interrupt_session", agentSessionId: "profile-run", reason: "owner access changed" }),
    ]);
  }, { admin });
}, 60_000);

it("audits the skipped notice without queuing a delivery to the disabled Coordinator", async () => {
  await withOwner(async ({ app, sql, node, owner }) => {
    await sql`UPDATE sessions SET agent_owner_user_id = ${owner}, status = 'running' WHERE session_id = 'sess-contract'`;
    node.registry.receiveNodeMessage("fake-node", {
      type: "session_created", session: { agent_session_id: "sess-contract", status: "running" },
    });

    expect((await app.inject({ method: "PATCH", url: ownerRoute, payload: { disabled: true } })).statusCode).toBe(200);
    expect(node.sent).toContainEqual(expect.objectContaining({
      type: "interrupt_session", agentSessionId: "sess-contract", reason: "owner disabled",
    }));
    expect(node.sent.some(message => message.type === "intervene")).toBe(false);
    expect(await sql`SELECT delivery_id FROM session_deliveries`).toEqual([]);
    expect(await sql`SELECT result, reason FROM audit_entries WHERE action = 'agent_owner.disable_notice'`)
      .toEqual([{ result: "failed", reason: "Notice not delivered: Coordinator owner is inactive" }]);
  });
}, 60_000);

it("keeps the team Coordinator running when its creator and launch parent lose access", async () => {
  await withOwner(async ({ app, sql, node, owner }) => {
    await sql`UPDATE sessions SET agent_owner_user_id=NULL,pas_kind='team',status='running',
      agent_id='operator-profile',created_by_user_id=${owner},caller_session_id='invoked-run'
      WHERE session_id='sess-contract'`;
    await sql`INSERT INTO folders(id,name) VALUES ('team-space','Team')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT r.id,'agent_profile',p.principal_id FROM roles r,agent_profiles p
      WHERE r.system_key='admin' AND p.agent_id='operator-profile'`;
    expect((await app.inject({ method:"PATCH",url:ownerRoute,payload:{disabled:true} })).statusCode).toBe(200);
    expect(node.sent).not.toContainEqual(expect.objectContaining({type:"interrupt_session",agentSessionId:"sess-contract"}));
    expect(node.sent).toContainEqual(expect.objectContaining({type:"intervene",agentSessionId:"sess-contract"}));
    const permission = await resolveAgentEffectivePermission(sql,"sess-contract");
    expect(permission.access.policy!.allows("team-space","view")).toBe(true);
    expect(permission.access.policy!.allows("team-space","edit")).toBe(true);
    expect(permission.invokerChain).toEqual([{sessionId:"sess-contract"}]);
  });
}, 60_000);
