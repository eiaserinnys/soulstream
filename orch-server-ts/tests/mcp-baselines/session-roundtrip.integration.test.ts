import { executeMcpTool } from "../../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../../src/mcp/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asExternal, normalizeToolResult, type CaseContext as McpRequestContext } from "../../../soul-server-ts/tests/helpers/mcp_roundtrip_cases.js";
import { createSessionRoundtripFixture } from "../../../soul-server-ts/tests/mcp/session-roundtrip-fixture.js";

const parent: McpRequestContext = { callerSessionId: "parent" };
const external = asExternal(parent, "Dot");

describe("session MCP roundtrip", () => {
  let h: Awaited<ReturnType<typeof createSessionRoundtripFixture>>;
  beforeAll(async () => { h = await createSessionRoundtripFixture(); });
  afterAll(async () => { await h?.app.close(); });
  async function call(name: string, args: Record<string, unknown>, context = parent){ return normalizeToolResult(await executeMcpTool(h.options as unknown as McpHostOptions, name as never, args, { principal: "external", callerSessionId: null, nodeId: "local" })); }
  async function roundtrip(name: string, args: Record<string, unknown>, context = parent, settings = {}) {
    h.reset(settings); const next = await call(name, args, context);
    expect(JSON.stringify(next)).toMatchSnapshot(name);
    expect(JSON.stringify({ observations: h.observations(), notifications: h.notifications, renameKeys: h.renameKeys })).toMatchSnapshot(`${name} effects`);


    return next;
  }
  it.each([external])("preserves query and mutation for identity %j", async context => {
    await roundtrip("get_session_event", { session_id: "child", event_id: 4, caller_session_id: "parent" }, context);
    await roundtrip("search_sessions", { query: "needle" }, context);
    await roundtrip("search_session_history", { query: "needle" }, context);
    await roundtrip("set_session_name", { session_id: "child", name: "이름" }, context);
  });
});
