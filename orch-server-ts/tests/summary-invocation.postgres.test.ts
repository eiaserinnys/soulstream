import { InMemoryNodeRegistry, NodeCommandTransportHub, SessionCommandRouter, SessionCommandTransportBridge, loadContractFixtures, type NodeRegistrationPayload } from "../src/index.js";
import { launchSummarySession } from "../src/summary-agent/summary_session_launch.js";
import { summaryLaunchPrefix } from "../src/session/steering_delivery_invoker.js";
import { createSessionResourceAccessProvider } from "../src/session/session_resource_access.js";
import { SessionMutationRepository } from "../src/control_plane/repositories/session_mutation_repository.js";
import { SessionReadRepository } from "../src/control_plane/repositories/session_read_repository.js";
import { normalizeBoardAccess, type BoardAccess } from "../src/board/board_access.js";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { createTurnAccess, requireTurn } from "../src/session/turn_access.js";
import Fastify, { type FastifyRequest } from "fastify";
import { expect, it, vi } from "vitest";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import { registerSummaryInvocationRoutes } from "../src/summary-agent/summary_invocation_routes.js";
import { registerAuditRoutes } from "../src/audit/audit_routes.js";
import { createProfileUseAccess } from "../src/session/profile_use_access.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createSummaryInvocation, waitForSummaryTerminal } from "../src/summary-agent/summary_invocation.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("filters links against the invoking person's live permissions and protects audit payloads", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  const { sql } = db;
  try {
    const [owner, caller, admin] = await sql<{ id: string }[]>`
      INSERT INTO users (email, is_admin) VALUES
        ('summary-owner@example.test', true), ('summary-caller@example.test', false),
        ('summary-admin@example.test', true) RETURNING id
    `;
    await sql`INSERT INTO system_settings (setting_key, value, updated_by) VALUES
      ('multi_user', '{"enabled":true}', 'summary-owner@example.test'),
      ('session_review_policy', '{"source_allowlist":["system"]}', 'summary-owner@example.test')
      ON CONFLICT (setting_key) DO UPDATE SET value = excluded.value`;
    await sql`INSERT INTO folders (id, name) VALUES ('secret-folder', 'Secret')`;
    await sql`INSERT INTO agent_profiles (agent_id, name, owner_user_id, summary_mode, summary_result_form)
      VALUES ('summary-agent', 'Summary', ${owner!.id}, true, ${sql.json({
        available: { type: "boolean" }, link: { type: "item_link" },
      })})`;
    const [role] = await sql<{ id: string }[]>`INSERT INTO roles (name) VALUES ('Summary caller') RETURNING id`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      VALUES (${role!.id}, 'user', ${caller!.id})`;
    await sql`INSERT INTO role_entries (role_id, resource_kind, agent_profile_id, level)
      VALUES (${role!.id}, 'agent_profile', 'summary-agent', 'use')`;
    const profiles = createProfileUseAccess({ resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} }, () => {});
    const sessions = new SessionMutationRepository(sql);
    const reads = new SessionReadRepository(sql);
    const run = vi.fn(async ({ sessionId }: { sessionId: string }) => {
      await sessions.registerSession({
        idempotencyKey: sessionId, sessionId, nodeId: "local", agentId: "summary-agent", claudeSessionId: null,
        sessionType: "claude", prompt: "Question", clientId: null, status: "running",
        createdAt: new Date(), updatedAt: new Date(), callerSessionId: null, predecessorSessionId: null,
        callerInfo: { source: "system", email: "summary-owner@example.test" },
      });
      expect(await reads.getSession(sessionId)).toMatchObject({
        summary_run: true, agent_owner_user_id: owner!.id, notify_completion: false, review_required: false,
      });
      await expect(requireTurn({ restricted: false }, reads, sessionId)).rejects.toMatchObject({ statusCode: 403 });
      const guard = createSessionResourceAccessProvider({
        accessProvider: { resolveAccess: async () => ({ restricted: true, allowedFolderIds: [""] }) },
        repository: {
          listFoldersForAccess: async () => [],
          getSessionAccessRecord: async id => {
            const row = await reads.getSession(id);
            return row && { sessionId: id, folderId: row.folder_id, summaryRun: row.summary_run,
              summaryOwnerId: row.agent_owner_user_id };
          },
        },
      });
      const request = (method: string) => ({ method }) as FastifyRequest;
      await expect(guard.requireSessionAccess({ sessionId, request: request("GET") })).rejects.toMatchObject({ statusCode: 403 });
      await expect(guard.requireSessionAccess({ sessionId, request: request("GET"), verifiedAccess: { restricted: false } })).resolves.toBeUndefined();
      await expect(guard.requireSessionAccess({ sessionId, request: request("POST"), verifiedAccess: { restricted: false } })).rejects.toMatchObject({ statusCode: 403 });
      const readPosition = { ...request("PUT"), routeOptions: { url: "/api/sessions/:session_id/read-position" } } as FastifyRequest;
      const ownerAccess = { restricted: true, policy: evaluateFolders(owner!.id, [], []) };
      await expect(guard.requireSessionAccess({ sessionId, request: readPosition, verifiedAccess: ownerAccess })).resolves.toBeUndefined();
      await expect(guard.requireSessionAccess({ sessionId, request: readPosition })).rejects.toMatchObject({ statusCode: 403 });
      await expect(guard.requireSessionAccess({ sessionId, request: readPosition, verifiedAccess: { restricted: false } })).resolves.toBeUndefined();
      const interruptRequest = { method: "POST", headers: {}, routeOptions: { url: "/api/sessions/:session_id/interrupt" } } as FastifyRequest;
      const interrupt = (access: BoardAccess) => createTurnAccess({
        auth: { configuredToken: "fixture", environment: "production", nodeCredentials: null }, read: async () => reads,
        access: { ...guard, resolveAccess: async () => normalizeBoardAccess(access) },
      })(interruptRequest, sessionId, true);
      await expect(interrupt(ownerAccess)).resolves.toMatchObject({ access: ownerAccess });
      await expect(interrupt({ restricted: false })).resolves.toMatchObject({ access: { restricted: false } });
      await expect(interrupt({ restricted: true })).rejects.toMatchObject({ statusCode: 403 });
      const list = await reads.listSessionsSummary({
        limit: 20, offset: 0, allowedFolderIds: [""], summaryViewerId: caller!.id,
      });
      expect(list.sessions.some(row => row.session_id === sessionId)).toBe(false);
      return { status: "completed" as const, raw: JSON.stringify({ available: true, link: { kind: "folder", id: "secret-folder" } }) };
    });
    const invoke = createSummaryInvocation({ sql, profileUse: profiles, run });
    const actor = { user: caller!.id };
    registerSummaryInvocationRoutes(app, { invokeSummary: invoke, resolvePerson: async () => ({ id: caller!.id }) });
    registerAuditRoutes(app, {
      sql,
      resolvePerson: async request => {
        const id = String(request.headers["x-fixture-person"]);
        return { id, isAdmin: id === admin!.id };
      },
    });
    const response = await app.inject({
      method: "POST", url: "/api/agents/summary-agent/summary-invoke", payload: { request: "Question" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ available: true });
    const callingSession = "10000000-0000-4000-8000-000000000010";
    await sql`INSERT INTO agent_profiles (agent_id, name, owner_user_id)
      VALUES ('caller-agent', 'Caller', ${caller!.id})`;
    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      SELECT ${role!.id}, 'agent_profile', principal_id FROM agent_profiles WHERE agent_id = 'caller-agent'`;
    await sql`INSERT INTO sessions (session_id, agent_id, created_by_user_id)
      VALUES (${callingSession}, 'caller-agent', ${caller!.id})`;
    const mcp = await executeMcpTool({ invokeSummary: invoke } as McpHostOptions, "invoke_summary_agent",
      { agent_id: "summary-agent", request: "Agent question" },
      { principal: "internal", callerSessionId: callingSession, nodeId: "local" });
    expect(mcp.structuredContent).toEqual({ available: true });
    run.mockResolvedValueOnce({ status: "completed", raw: "Raw confidential prose" });
    expect(await invoke("summary-agent", "Invalid output", actor, "mcp")).toEqual({
      status: 422, error: "Summary result validation failed",
    });
    const rejected = createSummaryInvocation({ sql, profileUse: profiles, run: async () => ({
      status: "failed", raw: null, creationRejected: true,
    }) });
    await expect(rejected("summary-agent", "Rejected launch", { sessionId: callingSession }, "mcp")).resolves.toMatchObject({ status: 422 });
    const ambiguous = createSummaryInvocation({ sql, profileUse: profiles, run: async () => { throw new Error("ack unavailable"); } });
    await expect(ambiguous("summary-agent", "Unconfirmed launch", { sessionId: callingSession }, "mcp")).resolves.toMatchObject({ status: 422 });
    const failures = await sql`SELECT e.invoker_chain, EXISTS (
      SELECT 1 FROM steering_launch_invokers WHERE launch_id = 'summary:' || i.id::text
    ) AS reserved FROM summary_invocations i JOIN audit_entries e ON (e.id, e.occurred_at) = (i.audit_entry_id, i.audit_occurred_at)
      WHERE i.request_text IN ('Rejected launch', 'Unconfirmed launch') ORDER BY e.id`;
    expect(failures).toEqual([
      { invoker_chain: [expect.objectContaining({ sessionId: callingSession })], reserved: false },
      { invoker_chain: [expect.objectContaining({ sessionId: callingSession })], reserved: true },
    ]);
    await sql`UPDATE users SET disabled = true WHERE id = ${owner!.id}`;
    expect(await invoke("summary-agent", "Disabled", actor, "web")).toMatchObject({ status: 403 });
    await sql`UPDATE users SET disabled = false WHERE id = ${owner!.id}`;
    await sql`UPDATE agent_profiles SET summary_mode = false WHERE agent_id = 'summary-agent'`;
    expect(await invoke("summary-agent", "Summary off", actor, "web")).toMatchObject({ status: 403 });
    await sql`UPDATE agent_profiles SET summary_mode = true, allow_host_and_knowledge = true WHERE agent_id = 'summary-agent'`;
    expect(await invoke("summary-agent", "Host enabled", actor, "web")).toMatchObject({ status: 403 });
    await sql`UPDATE agent_profiles SET allow_host_and_knowledge = false WHERE agent_id = 'summary-agent'`;
    await sql`DELETE FROM role_assignments WHERE role_id = ${role!.id} AND principal_kind = 'user' AND principal_id = ${caller!.id}`;
    expect(await invoke("summary-agent", "Use revoked", actor, "web")).toMatchObject({ status: 403 });
    expect(run).toHaveBeenCalledTimes(3);
    const audit = await sql`SELECT e.result, i.id::text AS id, i.raw_result, i.caller_user_id
      FROM audit_entries e LEFT JOIN summary_invocations i
        ON (i.audit_entry_id, i.audit_occurred_at) = (e.id, e.occurred_at)
      WHERE action = 'summary.invoke' ORDER BY e.id`;
    expect(audit.map(row => row.result)).toEqual(["allowed", "allowed", "failed", "failed", "failed", "failed", "failed", "failed", "failed"]);
    expect(audit[1]?.caller_user_id).toBeNull();
    expect(audit[2]?.raw_result).toBe("Raw confidential prose");
    const raw = (id: string) => app.inject({
      url: "/api/audit/summary-invocations/" + audit[2]?.id,
      headers: { "x-fixture-person": id },
    });
    expect((await raw(caller!.id)).statusCode).toBe(404);
    expect((await raw(admin!.id)).json().raw_result).toBe("Raw confidential prose");
    expect((await raw(owner!.id)).json().raw_result).toBe("Raw confidential prose");
    expect(await sql`SELECT result, item_kind, item_id FROM audit_entries WHERE action = 'summary.result.read' ORDER BY id`).toEqual(
      ["refused", "allowed", "allowed"].map(result => ({ result, item_kind: "summary_invocation", item_id: audit[2]?.id })),
    );
    await expect(waitForSummaryTerminal(sql, "absent-session", 5, 0)).resolves.toEqual({ status: "failed", raw: null });

    await sql`INSERT INTO role_assignments (role_id, principal_kind, principal_id)
      VALUES (${role!.id}, 'user', ${caller!.id})`;
    let lateSessionId = "";
    let acknowledgeStart!: () => void;
    const started = new Promise<void>(resolve => { acknowledgeStart = resolve; });
    const late = createSummaryInvocation({
      sql, profileUse: profiles, responseTimeoutMs: 50,
      run: async launch => {
        await run(launch);
        lateSessionId = launch.sessionId;
        acknowledgeStart();
        return waitForSummaryTerminal(sql, launch.sessionId, 5);
      },
    });
    const queued = late("summary-agent", "Late result", actor, "web");
    await started;
    expect(await queued).toEqual({ status: 504, error: "Summary response timed out" });
    expect(await sql`SELECT id FROM summary_invocations WHERE id = ${lateSessionId}`).toHaveLength(0);
    await expect(waitForSummaryTerminal(sql, lateSessionId, 5, 0)).resolves.toEqual({ status: "failed", raw: null });
    const output = JSON.stringify({ available: true, link: { kind: "folder", id: "secret-folder" } });
    await sql`UPDATE sessions SET status = 'completed', last_assistant_text = ${output} WHERE session_id = ${lateSessionId}`;
    await vi.waitFor(async () => {
      const outcomes = await sql`SELECT e.result, i.raw_result, i.validated_result FROM audit_entries e
        JOIN summary_invocations i ON (i.audit_entry_id, i.audit_occurred_at) = (e.id, e.occurred_at)
        WHERE e.action = 'summary.invoke' AND i.id = ${lateSessionId}`;
      expect(outcomes).toEqual([{ result: "allowed", raw_result: output, validated_result: { available: true } }]);
    });
    const readLate = (id: string) => app.inject({
      url: "/api/audit/summary-invocations/" + lateSessionId,
      headers: { "x-fixture-person": id },
    });
    expect((await readLate(caller!.id)).statusCode).toBe(404);
    expect((await readLate(owner!.id)).json().raw_result).toBe(output);
    expect((await readLate(admin!.id)).json().raw_result).toBe(output);
  } finally {
    await app.close();
    await db.cleanup();
  }
});

it.each(["no node", "preparation refusal", "worker refusal", "timeout", "disconnect", "failed send"] as const)(
  "keeps the correct summary reservation after %s",
  async failure => {
    const db = await openIsolatedPostgres();
    const { sql } = db;
    try {
      const [owner] = await sql<{ id: string }[]>`
        INSERT INTO users(email,is_admin) VALUES ('summary-launch@example.test', true) RETURNING id
      `;
      await sql`INSERT INTO system_settings (setting_key, value, updated_by)
        VALUES ('multi_user', '{"enabled":true}', 'summary-launch@example.test')
        ON CONFLICT (setting_key) DO UPDATE SET value = excluded.value`;
      await sql`INSERT INTO agent_profiles (agent_id,name,owner_user_id,summary_mode,summary_result_form)
        VALUES ('claude-agent-q','Summary',${owner!.id},true,'{"available":{"type":"boolean"}}')`;

      const registry = new InMemoryNodeRegistry();
      const transports = new NodeCommandTransportHub();
      const router = new SessionCommandRouter({ registry });
      const bridge = new SessionCommandTransportBridge({ registry, transports,
        ...(failure === "preparation refusal" ? { prepareExecutionCommand: async () => { throw new Error("Preparation refused"); } } : {}),
      });
      const sent = vi.fn();
      if (failure !== "no node") {
        const registration = loadContractFixtures().fakeNodeReconnect.registration as NodeRegistrationPayload;
        const { node } = registry.registerNode(registration);
        const identity = { nodeId: registration.node_id, connectionId: node.connectionId };
        registry.receiveNodeMessage(identity, { type: "runner_inventory", running_session_ids: [] });
        transports.attach({ ...identity, transport: { send(data) {
          const command = JSON.parse(data) as { requestId: string; agentSessionId: string };
          sent(command);
          if (failure === "worker refusal") {
            registry.receiveNodeMessage(identity, { type: "error", requestId: command.requestId, message: "Profile unavailable" });
          }
          if (failure === "disconnect") registry.disconnectNode(identity.nodeId, identity);
          if (failure === "failed send") throw new Error("Transport send failed");
        } } });
      }
      const profileUse = createProfileUseAccess({
        resolveSql: async () => sql as unknown as LivePostgresSql,
        close: async () => {},
      }, () => {});
      const invoke = createSummaryInvocation({
        sql, profileUse,
        run: launch => launchSummarySession(sql, {
          router, bridge, nodeCredentials: null, timeoutMs: 25, createSessionReconcileTimeoutMs: 5,
          findSessionOwnerNodeId: async id => (await sql<{ node_id: string | null }[]>`SELECT node_id FROM sessions WHERE session_id = ${id}`)[0]?.node_id ?? null,
        }, { warn() {} }, launch),
      });
      await expect(invoke("claude-agent-q", "Launch check", { user: owner!.id }, "web"))
        .resolves.toMatchObject({ status: 422 });
      expect(sent).toHaveBeenCalledTimes(failure === "no node" || failure === "preparation refusal" ? 0 : 1);
      const [invocation] = await sql<{ session_id: string }[]>`SELECT session_id FROM summary_invocations`;
      const id = invocation!.session_id;
      const unconfirmed = failure === "timeout" || failure === "disconnect" || failure === "failed send";
      expect(await sql`SELECT launch_id FROM steering_launch_invokers WHERE launch_id = ${summaryLaunchPrefix + id}`)
        .toHaveLength(unconfirmed ? 1 : 0);
      if (unconfirmed) {
        await new SessionMutationRepository(sql).registerSession({
          idempotencyKey: id, sessionId: id, nodeId: "fake-node", agentId: "claude-agent-q",
          claudeSessionId: null, sessionType: "claude", prompt: "Launch check", clientId: null,
          status: "running", createdAt: new Date(), updatedAt: new Date(), callerSessionId: null,
          predecessorSessionId: null, callerInfo: { source: "system", email: "summary-launch@example.test" },
        });
        expect(await new SessionReadRepository(sql).getSession(id)).toMatchObject({
          summary_run: true, agent_owner_user_id: owner!.id,
        });
      }
    } finally {
      await db.cleanup();
    }
  },
);
