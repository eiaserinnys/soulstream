import { executeMcpTool } from "../../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../../src/mcp/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asExternal, normalizeToolResult, recurringJobCreate as create, remoteSessionArgs as remote, type CaseContext as McpRequestContext } from "../../../soul-server-ts/tests/helpers/mcp_roundtrip_cases.js";
import { createClusterRoundtripFixture } from "../../../soul-server-ts/tests/mcp/cluster-roundtrip-fixture.js";
import { maskCluster, serialize } from "../../../soul-server-ts/tests/mcp/cluster-parity-comparator.js";

const context: McpRequestContext = { callerSessionId: "caller" };
const external = asExternal({ callerSessionId: "forged" });
type Case = [label: string, name: string, args: Record<string, unknown>, context?: McpRequestContext, fails?: boolean, offline?: boolean];
const cases: Case[] = [["recurring external query", "list_recurring_jobs", {}, external, true],
["recurring external mutation", "create_recurring_job", create, external, true],
["settings external", "get_card_orchestration_settings", {}, external, true],
["external node query", "list_nodes", {}, external],
["remote external", "create_remote_agent_session", { ...remote, caller_session_id: "forged" }, external]];
describe("cluster MCP roundtrip", () => {
  let fixture: Awaited<ReturnType<typeof createClusterRoundtripFixture>>;
  beforeAll(async () => { fixture = await createClusterRoundtripFixture(); });
  afterAll(async () => { await fixture?.app.close(); fixture?.registry.disconnectNode("node-a", "test complete"); });
  async function call(name: string, args: Record<string, unknown>, requestContext: McpRequestContext, runtime = fixture.runtime){ return normalizeToolResult(await executeMcpTool(fixture.executionOptions as unknown as McpHostOptions, name as never, args, { principal: "external", callerSessionId: null, nodeId: "worker-node", callerInfo: { source: "llm", agent_node: "worker-node", display_name: "External", user_id: null, avatar_url: null } })); }
  it.each(cases)("preserves %s", async (label, name, args, requestContext = context, fails = false, offline = false) => {
    fixture.seed(offline);
    const next = await call(name, args, requestContext);
    expect(next.isError === true, JSON.stringify(next)).toBe(fails);
    expect(serialize(name, next)).toMatchSnapshot("result");
    expect(JSON.stringify(fixture.sent.map(cmd => maskCluster("create_remote_agent_session", cmd)))).toMatchSnapshot("node commands");
    expect(JSON.stringify(fixture.recurring.validateTarget.mock.calls)).toMatchSnapshot("recurring actors");
    if (name === "list_recurring_job_runs" && !fails) expect((next.structuredContent as any).runs).toHaveLength(1);
    if (label === "remote external") expect(fixture.sent[0]).not.toHaveProperty("caller_session_id");
  });
});
