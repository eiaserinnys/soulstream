import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import { SessionMutationRepository, type RegisterSessionMutation } from "../src/control_plane/repositories/session_mutation_repository.js";
import { resolveProductionRouteAuthRequirement } from "../src/index.js";
import { registerAgentToolPolicyRoutes } from "../src/node/agent_tool_policy_routes.js";
import { createLiveAgentToolPolicyRepository } from "../src/runtime/live_agent_tool_policy_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

const first = "a072e243-75f5-439e-b799-97cd6533fb05";
const second = "0a627078-a643-410b-8d5b-0a38f416520d";
const route = "/api/agent-profiles/guarded/tool-policy";

describe("agent tool policy selection", () => {
  let database: IsolatedPostgres;
  const app = Fastify();

  beforeAll(async () => {
    database = await openIsolatedPostgres();
    registerAgentToolPolicyRoutes(app, createLiveAgentToolPolicyRepository({
      resolveSql: async () => database.sql as unknown as LivePostgresSql,
    }));
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await database?.cleanup();
  });

  it("snapshots the immediately preceding selection, including changes and removal", async () => {
    const repository = new SessionMutationRepository(database.sql as unknown as SqlClient);
    const now = new Date();
    const input = (id: string, agentId = "guarded", nodeId = "node-a"): RegisterSessionMutation => ({
      idempotencyKey: `register:${id}`, sessionId: id, nodeId, agentId, claudeSessionId: null,
      sessionType: "claude", prompt: "", clientId: null, status: "initializing",
      createdAt: now, updatedAt: now, callerSessionId: null, predecessorSessionId: null,
    });
    const change = (atom_node_id: string | null) =>
      app.inject({ method: "PUT", url: route, payload: { atom_node_id } });
    expect(resolveProductionRouteAuthRequirement({
      method: "PUT", routeUrl: "/api/agent-profiles/:agent_id/tool-policy",
    })).toBe(true);
    expect((await app.inject({ url: route })).json()).toEqual({ atom_node_id: null });
    expect((await change("invalid")).statusCode).toBe(422);
    expect((await repository.registerSession(input("before"))).toolPolicyAtomNodeId).toBeUndefined();

    expect((await change(first)).statusCode).toBe(200);
    expect((await app.inject({ url: route })).json()).toEqual({ atom_node_id: first });
    expect((await repository.registerSession(input("picked"))).toolPolicyAtomNodeId).toBe(first);
    expect((await repository.registerSession(input("other-node", "guarded", "node-b"))).toolPolicyAtomNodeId).toBe(first);
    expect((await repository.registerSession(input("other-agent", "free"))).toolPolicyAtomNodeId).toBeUndefined();
    await database.sql`
      INSERT INTO worktrees (id, node_id, repo_id, canonical_path, branch, created_from_sha, created_by_session_id, worktree_identity)
      VALUES ('policy-worktree', 'node-a', 'repo', '/tmp/policy-worktree', 'policy', 'sha', 'before', 'identity')
    `;
    expect((await repository.registerSessionWithWorktree({
      ...input("with-worktree"), worktreeId: "policy-worktree",
      worktreeActorSessionId: "before", ownerFolderId: null,
    })).toolPolicyAtomNodeId).toBe(first);

    expect((await change(second)).statusCode).toBe(200);
    expect((await repository.registerSession(input("changed"))).toolPolicyAtomNodeId).toBe(second);
    expect((await repository.registerSession(input("picked"))).toolPolicyAtomNodeId).toBe(first);
    expect((await change(null)).statusCode).toBe(200);
    expect((await repository.registerSession(input("cleared"))).toolPolicyAtomNodeId).toBeUndefined();
    const rows = await database.sql`SELECT session_id, tool_policy_atom_node_id FROM sessions ORDER BY session_id`;
    expect(rows.map((row) => [row.session_id, row.tool_policy_atom_node_id])).toEqual([
      ["before", null], ["changed", second], ["cleared", null], ["other-agent", null],
      ["other-node", first], ["picked", first],
      ["with-worktree", first],
    ]);
    expect(await database.sql`SELECT agent_id FROM agent_profiles`).toEqual([]);
  });
});
