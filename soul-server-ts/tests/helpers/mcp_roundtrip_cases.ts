import type { CallToolResult } from "@soulstream/mcp-contract";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect } from "vitest";
import { withMcpRequestContext, type McpRequestContext } from "../../src/mcp/request_context.js";
import { toolResult } from "../mcp/typecheck-helpers.js";

export type CaseContext = { callerSessionId?: string; principal?: { authority: string; source: string; displayName: string } };

export const asExternal = (context: CaseContext, displayName = "External"): CaseContext => ({ ...context, principal: { authority: "external", source: "llm", displayName } });

export const recurringJobCreate = { name: "새 작업", prompt: "수행", timezone: "Asia/Seoul", schedule_expressions: ["0 9 * * *"], idempotency_key: "create-key", node_id: "node-a", agent_id: "agent-q", model_preset: null, folder_id: "allowed-folder" };
export const remoteSessionArgs = { node_id: "node-a", agent_id: "agent-q", model_preset: "sol", prompt: "수행" };
export const pageCreateArgs = { id: "new-page", title: "새 페이지", idempotency_key: "new-key" };
export const customViewArgs = { folder_id: "00000000-0000-4000-8000-000000000001", html: "<p>새 뷰</p>", idempotency_key: "create-view" };

/** Orchestrator direct-entry results carry the same key order as the MCP client's results. */
export function normalizeToolResult(value: CallToolResult) {
  const { content, structuredContent, isError, ...rest } = value;
  return { ...rest, content, ...(structuredContent === undefined ? {} : { structuredContent }), ...(isError === undefined ? {} : { isError }) };
}

/** Soul MCP routing entry: registers tools on a fresh server and calls one through an in-memory client. */
export async function callThroughMcpClient(register: (server: McpServer) => void, context: McpRequestContext, name: string, args: Record<string, unknown>) {
  const server = new McpServer({ name: "parity", version: "1" });
  register(server);
  const client = new Client({ name: "parity-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport); await client.connect(clientTransport);
    return toolResult(await withMcpRequestContext(context, () => client.callTool({ name, arguments: args })));
  } finally { await client.close(); await server.close(); }
}

/** Masks only the listed random-ID paths and `*_at`/`*At` times, then serializes results for snapshots. */
export function createResultSerializer(randomIdPaths: Record<string, readonly string[]>, { marker = "<random-id>", space = 2 } = {}) {
  function mask(tool: string, value: unknown, path: string[] = []): unknown {
    if (randomIdPaths[tool]?.includes(path.join("."))) return marker;
    if (Array.isArray(value)) return value.map((child, index) => mask(tool, child, [...path, String(index)]));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
      /_at$|At$/.test(key) && child !== null ? "<time>" : mask(tool, child, [...path, key]) ]));
  }
  function serialize(tool: string, result: unknown): string {
    const value = result as { content: { type: string; text?: string }[]; structuredContent?: unknown; isError?: boolean };
    return JSON.stringify({ ...value, content: value.content.map(item => {
      if (item.type !== "text" || value.isError) return item;
      let parsed: unknown; try { parsed = JSON.parse(item.text!); } catch { return item; }
      expect(item.text).toBe(JSON.stringify(parsed, null, 2));
      return { ...item, text: JSON.stringify(mask(tool, parsed), null, 2) };
    }), ...(value.structuredContent === undefined ? {} : { structuredContent: mask(tool, value.structuredContent) }) }, null, space);
  }
  return { mask, serialize };
}

/** The generated document ID is also the single created board-delta key and its id/itemId. */
export function maskBoardEvents(mask: (tool: string, value: unknown) => unknown, tool: string, events: unknown[]): unknown {
  if (tool !== "create_markdown_document") return mask(tool, events);
  return events.map((event, index) => {
    const record = event as { board_items_delta: Record<string, { id: string; itemId: string }> };
    if (index !== 0) {
      const later = event as { type: string; page_id?: string };
      return mask(tool, later.type === "page_updated" ? { ...later, page_id: "<random-id>" } : later);
    }
    expect(Object.keys(record.board_items_delta)).toHaveLength(1);
    const [item] = Object.values(record.board_items_delta);
    return mask(tool, { ...record, board_items_delta: { "<random-board-id>": { ...item, id: "<random-id>", itemId: "<random-id>" } } });
  });
}
