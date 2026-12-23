import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { resolveAgentEffectivePermission } from "../src/session/agent_effective_permission.js";
import { SessionCommandRouter } from "../src/session/session_command_router.js";

it("starts every pre-existing profile unlisted", async () => {
  const db = await openIsolatedPostgres();
  try {
    await db.sql.begin(async sql => {
      await sql`CREATE TEMP TABLE agent_profiles (agent_id text PRIMARY KEY) ON COMMIT DROP`;
      await sql`INSERT INTO agent_profiles VALUES ('a'), ('b')`;
      await sql.unsafe(readFileSync(new URL("../../packages/db-schema/sql/migrations/023_profile_host_and_knowledge.sql", import.meta.url), "utf8"));
      expect([...(await sql`SELECT allow_host_and_knowledge FROM agent_profiles`)]).toEqual([
        { allow_host_and_knowledge: false }, { allow_host_and_knowledge: false },
      ]);
    });
  } finally { await db.cleanup(); }
}, 60000);

it("sends an allow-listed profile as restricted for a non-Admin starter", async () => {
  const db = await openIsolatedPostgres();
  const { sql } = db;
  try {
    const [owner] = await sql<{id: string}[]>`
      INSERT INTO users (email, is_admin) VALUES ('owner@example.test', true) RETURNING id`;
    const [member] = await sql<{id: string}[]>`
      INSERT INTO users (email) VALUES ('member@example.test') RETURNING id`;
    const [profile] = await sql<{principal_id: string}[]>`
      INSERT INTO agent_profiles (agent_id, name, owner_user_id, allow_host_and_knowledge)
      VALUES ('listed', 'Listed', ${owner!.id}, true) RETURNING principal_id`;
    await sql`
      INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      SELECT id, 'agent_profile', ${profile!.principal_id} FROM roles WHERE system_key = 'admin'`;
    const registry = new InMemoryNodeRegistry();
    const node = registry.registerNode({
      type: "node_register",
      node_id: "linux",
      agents: [{ id: "listed", backend: "claude" }],
      supported_backends: ["claude"],
      capabilities: { non_admin_sandbox_v1: true },
    }).node;
    const router = new SessionCommandRouter({
      registry,
      resolveExecutionTier: async (id, launch) =>
        (await resolveAgentEffectivePermission(sql, id, launch)).access.restricted ? "restricted" : "full",
    });
    const message = {
      type: "create_session",
      agentSessionId: "session",
      profile: "listed",
      caller_info: { email: "member@example.test" },
    };
    expect(await router.prepareExecutionCommand(node, message)).toMatchObject({
      required_execution_tier: "restricted",
    });
    expect(await router.prepareExecutionCommand(node, {
      ...message, caller_info: { email: "owner@example.test" },
    })).toMatchObject({ required_execution_tier: "full" });
    await expect(router.prepareExecutionCommand({ ...node, capabilities: {} }, message))
      .rejects.toMatchObject({ code: "SESSION_ISOLATION_UNAVAILABLE" });

    await sql`INSERT INTO sessions (session_id, agent_id, created_by_user_id)
      VALUES ('session', 'listed', ${member!.id})`;
    for (const type of ["ensure_session_running", "intervene"]) {
      expect(await router.prepareExecutionCommand(node, { type, agentSessionId: "session" }))
        .toMatchObject({ required_execution_tier: "restricted" });
    }
  } finally {
    await db.cleanup();
  }
}, 60000);
