import { executeMcpTool } from "../../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../../src/mcp/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBoardRoundtripHarness } from "../../../soul-server-ts/tests/mcp/board-roundtrip-harness.js";
import { asExternal, createResultSerializer, customViewArgs as view, maskBoardEvents, normalizeToolResult, type CaseContext as McpRequestContext } from "../../../soul-server-ts/tests/helpers/mcp_roundtrip_cases.js";

const context: McpRequestContext = { callerSessionId: "header-session" };
const external = asExternal(context);
const cases: readonly [string, string, Record<string, unknown>, boolean?, McpRequestContext?][] = [["external read", "get_custom_view", { custom_view_id: "cv-1" }, false, external],
["external view mutation", "create_custom_view", { ...view, caller_session_id: "argument-session" }, false, external]];

describe("folder-board-custom-view MCP roundtrip", () => {
  let h: Awaited<ReturnType<typeof createBoardRoundtripHarness>>;
  beforeAll(async () => { h = await createBoardRoundtripHarness(); }, 60_000);
  afterAll(async () => { await h?.cleanup(); });
  async function call(name: string, args: Record<string, unknown>) { return normalizeToolResult(await executeMcpTool(h.executionOptions as unknown as McpHostOptions, name as never, args, { principal: "external", callerSessionId: null, nodeId: "test-node" })); }
  async function roundtrip(name: string, args: Record<string, unknown>, requestContext = context, fails = false) {
    await h.seed(); const next = await call(name, args);
    expect(next.isError === true, name).toBe(fails);
    expect(serialize(name, next)).toMatchSnapshot(name);
    expect(JSON.stringify(maskBoardEvents(mask, name, h.events))).toMatchSnapshot(`${name} events`);
    return next;
  }
  it.each(cases)("preserves %s", async (_label, name, args, fails = false, requestContext = context) => {
    await roundtrip(name, args, requestContext, fails);
  });
});

// Exact relative paths in parsed text/structuredContent/events; no blanket UUID masking.
// CatalogBoardItemService.createMarkdownDocument: documentId=randomUUID(); BoardYjs model repeats it.
const { mask, serialize } = createResultSerializer({ create_markdown_document: ["document.id", "boardItem.id", "boardItem.itemId"] });
