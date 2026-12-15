import { afterEach, expect, it, vi } from "vitest";
import { createInventoryMcpServer } from "../../src/mcp/tool_access.js";
import { withMcpRequestContext } from "../../src/mcp/request_context.js";
import type { McpRuntime } from "../../src/mcp/runtime.js";
import { startupScope } from "../../src/mcp/worker_scope.js";

afterEach(() => vi.unstubAllGlobals());

it("retries worker context during a restart and stops immediately on a denial", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ admin: true }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  const orch = { baseUrl: "http://orch", headers: {} };
  await expect(startupScope(orch, "local", "A", false)).resolves.toEqual({ admin: true });
  expect(fetch).toHaveBeenCalledTimes(2);
  await expect(startupScope(orch, "local", "A", true)).rejects.toMatchObject({
    status: 403, message: "Worker access denied",
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([
  "create_agent_session",
  "send_message_to_session",
  "set_session_persistent",
  "request_session_generation_rollover",
  "list_persistent_instructions",
  "add_persistent_instruction",
  "update_persistent_instruction",
  "register_attachment",
  "list_worktrees",
  "create_worktree",
  "remove_worktree",
  "delete_worktree_branch",
])("requires verified identity and orch approval before %s", async (name) => {
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(null, { status: 403 }),
  );
  vi.stubGlobal("fetch", fetch);
  const handler = vi.fn();
  let call!: (args: Record<string, unknown>) => Promise<unknown>;
  const server = createInventoryMcpServer(
    {
      registerTool: (_name: string, _config: unknown, fn: typeof call) => {
        call = fn;
      },
    } as never,
    {
      nodeId: "local",
      orch: { baseUrl: "http://orch", headers: {} },
    } as McpRuntime,
  );
  server.registerTool(name, { inputSchema: {} }, handler);
  const args = {
    folder_id: "B",
    session_id: "B",
    target_session_id: "B",
    target_scope: { type: "card", id: "B" },
  };
  await withMcpRequestContext({ callerSessionId: "spoof" }, () => call(args));
  expect(fetch).not.toHaveBeenCalled();
  await withMcpRequestContext(
    { principal: { tier: "full", sessionId: "A" } },
    () => call(args),
  );
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toMatchObject({
    context: { caller_session_id: "A" },
    args: { ...args, tool: name },
  });
  expect(handler).not.toHaveBeenCalled();
});
