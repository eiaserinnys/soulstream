import { mcpToolDefinitions } from "@soulstream/mcp-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { McpRequestContext } from "../../src/mcp/request_context.js";
import { callThroughMcpClient, recurringJobCreate as create, remoteSessionArgs as remote } from "../helpers/mcp_roundtrip_cases.js";
import { registerRecurringJobTools } from "../../src/mcp/tools/recurring_jobs.js";
import { registerMultiNodeTools } from "../../src/mcp/tools/multi_node.js";
import { createClusterRoundtripFixture } from "./cluster-roundtrip-fixture.js";
import { maskCluster, serialize } from "./cluster-parity-comparator.js";

const clusterToolNames = [
  "list_recurring_jobs", "get_recurring_job", "preview_recurring_schedule", "create_recurring_job",
  "update_recurring_job", "run_recurring_job", "archive_recurring_job", "list_recurring_job_runs",
  "list_nodes", "list_node_agents", "list_node_model_presets", "reflect_cluster_brief",
  "get_central_agent_profile", "update_central_agent_profile", "delete_central_agent_profile",
  "create_remote_agent_session",
] as const;

describe("cluster MCP contract availability", () => {
  it.each(clusterToolNames)("makes %s executable through the common contract", name => {
    expect(mcpToolDefinitions.find(tool => tool.name === name)).toBeDefined();
  });
});

const context: McpRequestContext = { callerSessionId: "caller" };
type Case = readonly [label: string, name: string, args: Record<string, unknown>, context?: McpRequestContext, fails?: boolean, offline?: boolean];
const cases: Case[] = [
  ["list recurring", "list_recurring_jobs", {}],
  ["get recurring", "get_recurring_job", { job_id: "job-1" }],
  ["preview cron", "preview_recurring_schedule", { timezone: "Asia/Seoul", schedule_expressions: ["0 9 * * *"] }],
  ["create cron", "create_recurring_job", create],
  ["create once", "create_recurring_job", { ...create, schedule_expressions: undefined, run_at: "2099-10-01T09:00:00+09:00" }],
  ["update recurring", "update_recurring_job", { job_id: "job-1", expected_version: 1, enabled: false }],
  ["run recurring", "run_recurring_job", { job_id: "job-1", idempotency_key: "run-key" }],
  ["archive recurring", "archive_recurring_job", { job_id: "job-1", expected_version: 1 }],
  ["recurring history limit", "list_recurring_job_runs", { job_id: "job-1", limit: 1 }],
  ["recurring no session", "create_recurring_job", create, {}, true],
  ["recurring no email", "list_recurring_jobs", {}, { callerSessionId: "no-email" }, true],
  ["other owner include archived", "list_recurring_jobs", { include_archived: true }, { callerSessionId: "other-caller" }],
  ["actual owner get own job", "get_recurring_job", { job_id: "job-other" }, { callerSessionId: "other-caller" }],
  ["actual owner list own runs", "list_recurring_job_runs", { job_id: "job-other", limit: 10 }, { callerSessionId: "other-caller" }],
  ["actual owner update own job", "update_recurring_job", { job_id: "job-other", expected_version: 1, name: "Updated by ownerless" }, { callerSessionId: "other-caller" }],
  ["actual owner run own job", "run_recurring_job", { job_id: "job-other", idempotency_key: "ownerless-run" }, { callerSessionId: "other-caller" }],
  ["actual owner archive own job", "archive_recurring_job", { job_id: "job-other", expected_version: 1 }, { callerSessionId: "other-caller" }],
  ["owned preview", "preview_recurring_schedule", { timezone: "Asia/Seoul", schedule_expressions: ["0 9 * * *"] }, context],
  ["ownerless create denied", "create_recurring_job", { ...create, idempotency_key: "ownerless-create" }, { callerSessionId: "no-email" }, true],
  ["verified owner cannot read another owner's job", "get_recurring_job", { job_id: "job-other" }, context, true],
  ["missing session cannot use ownerless access", "list_recurring_jobs", {}, { callerSessionId: "missing-session" }, true],
  ["recurring missing", "get_recurring_job", { job_id: "missing" }, context, true],
  ["recurring bad version", "update_recurring_job", { job_id: "job-1", expected_version: 999 }, context, true],
  ["recurring archive bad version", "archive_recurring_job", { job_id: "job-1", expected_version: 999 }, context, true],
  ["recurring bad cron", "preview_recurring_schedule", { timezone: "Asia/Seoul", schedule_expressions: ["invalid"] }, context, true],
  ["list nodes", "list_nodes", {}],
  ["list agents", "list_node_agents", { node_id: "node-a" }],
  ["list presets", "list_node_model_presets", { node_id: "node-a" }],
  ["reflect brief", "reflect_cluster_brief", {}],
  ["remote inherited folder", "create_remote_agent_session", remote],
  ["remote explicit folder", "create_remote_agent_session", { ...remote, folder_id: "forbidden-folder" }],
  ["remote null folder", "create_remote_agent_session", { ...remote, folder_id: null }],
  ["remote no notification", "create_remote_agent_session", { ...remote, notify_completion: false }],
  ["remote card", "create_remote_agent_session", { ...remote, card_id: "card-1", reasoning_effort: "high" }],
  ["remote missing preset", "create_remote_agent_session", { ...remote, model_preset: "unknown" }, context, true],
  ["remote missing caller", "create_remote_agent_session", remote, {}, true],
  ["remote limited forbidden", "create_remote_agent_session", { ...remote, folder_id: "forbidden-folder" }, { callerSessionId: "limited" }, true],
  ["remote limited omitted", "create_remote_agent_session", remote, { callerSessionId: "limited" }],
  ["remote administrator unrestricted", "create_remote_agent_session", { ...remote, folder_id: "forbidden-folder" }],
];
for (const [name, args] of [
  ["get_recurring_job", { job_id: "missing" }], ["update_recurring_job", { job_id: "missing", expected_version: 1 }],
  ["run_recurring_job", { job_id: "missing", idempotency_key: "run" }], ["archive_recurring_job", { job_id: "missing", expected_version: 1 }],
  ["list_recurring_job_runs", { job_id: "missing" }],
  ["list_node_agents", { node_id: "missing" }], ["list_node_model_presets", { node_id: "missing" }],
  ["create_remote_agent_session", { ...remote, node_id: "missing" }],
] as const) cases.push([`${name} absent resource`, name, args, context, true]);

describe("cluster MCP roundtrip", () => {
  let fixture: Awaited<ReturnType<typeof createClusterRoundtripFixture>>;
  beforeAll(async () => { fixture = await createClusterRoundtripFixture(); });
  afterAll(async () => { await fixture?.app.close(); fixture?.registry.disconnectNode("node-a", "test complete"); });
  async function call(name: string, args: Record<string, unknown>, requestContext: McpRequestContext, runtime = fixture.runtime) {
    return callThroughMcpClient(server => {
      registerRecurringJobTools(server, runtime);
      registerMultiNodeTools(server, runtime);
    }, requestContext, name, args);
  }
  it("creates a session with the source session's folder through the HTTP route", async () => {
    fixture.seed();
    const response = await fixture.app.inject({ method: "POST", url: "/api/sessions", headers: { cookie: "soul_dashboard_auth=fixture-admin" }, payload: {
      nodeId: "node-a", profile: "agent-q", prompt: "수행", sourceSessionId: "caller",
    } });
    expect(response.statusCode, response.body).toBe(201);
    expect(fixture.sent[0]).toMatchObject({ type: "create_session", folderId: "inherited-folder" });
    expect(fixture.sent[0]).not.toHaveProperty("sourceSessionId");
  });
  it.each(cases.filter(([, name, , caller]) =>
    (caller?.callerSessionId === "other-caller" && name !== "list_recurring_jobs") || name === "preview_recurring_schedule" && caller === context
  ).map(([label, name, args]): [string, string, Record<string, unknown>] =>
    [label, name, args]))("requires a session owner for %s", async (_label, name, args) => {
    fixture.seed();
    const result = await call(name, args, { callerSessionId: "no-email" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({ error: "Session owner required" });
  });
  it.each(["update_recurring_job", "run_recurring_job", "archive_recurring_job"])("denies cross-owner %s", async name => {
    fixture.seed();
    const args = cases.find(([, tool, , caller]) => caller?.callerSessionId === "other-caller" && tool === name)![2];
    const result = await call(name, args, context);
    expect(result.isError).toBe(true);
    expect((result.structuredContent as any).error).toContain("Recurring job was not found");
  });
  it.each(cases.map(([label, name, args, requestContext = context, fails = false, offline = false]) =>
    [label, name, args, requestContext, fails, offline] as [string, string, Record<string, unknown>, McpRequestContext, boolean, boolean]))("preserves %s", async (label, name, args, requestContext = context, fails = false, offline = false) => {
    fixture.seed(offline);
    const next = await call(name, args, requestContext);
    expect(next.isError === true, JSON.stringify(next)).toBe(fails);
    expect(serialize(name, next)).toMatchSnapshot("result");
    expect(JSON.stringify(fixture.sent.map(cmd => maskCluster("create_remote_agent_session", cmd)))).toMatchSnapshot("node commands");
    expect(JSON.stringify(fixture.recurring.validateTarget.mock.calls)).toMatchSnapshot("recurring actors");
    if (name === "list_recurring_job_runs" && !fails) expect((next.structuredContent as any).runs).toHaveLength(1);
    if (label === "recurring no email") expect(next.structuredContent).toEqual({ error: "Session owner required" });
    if (label === "other owner include archived") {
      expect((next.structuredContent as any).jobs.map((job: any) => job.job_id)).toEqual(["job-other", "job-archived"]);
      expect(fixture.recurring.changeWarn).not.toHaveBeenCalled();
    }
    if (label === "actual owner get own job") {
      expect((next.structuredContent as any).job).toMatchObject({
        job_id: "job-other", owner_email: "other@example.com", created_by: "other@example.com", updated_by: "other@example.com",
      });
      expect(fixture.recurring.changeWarn).not.toHaveBeenCalled();
    }
    if (label === "actual owner list own runs") expect((next.structuredContent as any).runs).toHaveLength(1);
    if (label === "actual owner update own job") {
      expect(fixture.recurring.jobs.get("job-other")).toMatchObject({
        ownerEmail: "other@example.com",
        executionCaller: { source: "browser", email: "other@example.com" },
        updatedBy: "other-caller",
        version: 2,
      });
      expect((next.structuredContent as any).job).toMatchObject({ created_by: "other@example.com", updated_by: "other-caller" });
    }
    if (label === "actual owner run own job") {
      expect((next.structuredContent as any).run).toMatchObject({ job_id: "job-other", trigger: "manual" });
    }
    if (label === "actual owner archive own job") {
      expect(fixture.recurring.jobs.get("job-other")).toMatchObject({
        ownerEmail: "other@example.com", archivedAt: expect.any(String), updatedBy: "other-caller", version: 2,
      });
      expect((next.structuredContent as any).job).toMatchObject({ created_by: "other@example.com", updated_by: "other-caller" });
    }
    if (label === "owned preview") {
      expect((next.structuredContent as any).nextRuns.length).toBeGreaterThan(0);
      expect(fixture.recurring.changeWarn).not.toHaveBeenCalled();
    }
    if (label === "ownerless create denied") {
      expect((next.structuredContent as any).error).toBe("Session owner required");
      expect(fixture.recurring.jobs.size).toBe(3);
      expect(fixture.recurring.changeWarn).not.toHaveBeenCalled();
    }
    if (label === "verified owner cannot read another owner's job") expect((next.structuredContent as any).error).toContain("Recurring job was not found");
    if (label === "missing session cannot use ownerless access") {
      expect((next.structuredContent as any).error).toContain("Caller node mismatch");
      expect(fixture.readSession).toHaveBeenCalledWith("missing-session");
      expect(fixture.recurring.changeWarn).not.toHaveBeenCalled();
    }
    if (label === "list recurring") {
      expect((next.structuredContent as any).jobs.map((job: any) => job.job_id)).toEqual(["job-1"]);
    }
    expect(fixture.recurring.changeWarn).not.toHaveBeenCalled();
    if (label === "remote limited omitted") expect(fixture.sent[0]).toHaveProperty("folderId", "allowed-folder");
    if (label === "remote inherited folder") expect(fixture.sent[0]).toHaveProperty("folderId", "inherited-folder");
    if (label === "remote no notification") expect(fixture.sent[0]).toMatchObject({ caller_session_id: "caller", notify_completion: false });
    if (label === "remote external") expect(fixture.sent[0]).not.toHaveProperty("caller_session_id");
  });
  it.each([
    ["list_nodes", {}, context], ["create_remote_agent_session", remote, {}],
    ["list_recurring_jobs", {}, context], ["list_recurring_jobs", {}, {}], ["list_recurring_jobs", {}, { callerSessionId: "no-email" }],
  ] as const)("preserves unavailable transport for %s %j %j", async (name, args, requestContext) => {
    const runtime = { ...fixture.runtime, orch: undefined };
    expect(serialize(name, await call(name, args, requestContext, runtime))).toMatchSnapshot("result");
  });
});

describe("cluster snapshot masking", () => {
  it("masks only the generated session id and time", () => {
    expect(maskCluster("create_remote_agent_session", { agentSessionId: "first", updatedAt: "old", id: "seed" }))
      .toEqual({ agentSessionId: "<session-id>", updatedAt: "<time>", id: "seed" });
    expect(maskCluster("list_nodes", { agentSessionId: "first", updatedAt: null }))
      .toEqual({ agentSessionId: "first", updatedAt: null });
  });
});
