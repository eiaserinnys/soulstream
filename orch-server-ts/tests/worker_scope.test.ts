import { expect, it } from "vitest";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { workerScope } from "../src/mcp/worker_scope.js";
import type { McpHostOptions } from "../src/mcp/types.js";

const policy = evaluateFolders(
  "user",
  ["A", "B"].map((id) => ({ id, parent_folder_id: null })),
  [{ role_id: "r", resource_id: "A", level: "use" }],
);
const options = {
  workerRepositories: async () => ({
    sessionReads: {
      listRunningSessionsSummary: async () => ({ sessions: [], total: 0 }),
    },
  }),
  resolveOwnerAccess: async () => ({ restricted: true, policy }),
  cluster: { readSession: async (id: string) => ({ folder_id: id }) },
  cards: {
    cardServiceProvider: async () => ({
      getCardAccessMeta: async (id: string) => ({ folder_id: id }),
      getAssignedCardContext: async (_id: string, visible: string[]) => ({
        cards: visible.map((id) => ({ id })),
        total: visible.length,
      }),
    }),
  },
} as unknown as McpHostOptions;
it("returns only A folders and cards to members and preserves admin context", async () => {
  expect(await workerScope(options, "user", "A", {})).toMatchObject({
    visible: ["A"],
    assigned: { cards: [{ id: "A" }], total: 1 },
  });
  expect(
    await workerScope(
      { ...options, resolveOwnerAccess: async () => ({ restricted: false }) },
      "admin",
      "A",
      {},
    ),
  ).toEqual({ admin: true });
});
it.each([
  "create_agent_session",
  "send_message_to_session",
  "set_session_persistent",
  "request_session_generation_rollover",
  "list_persistent_instructions",
  "add_persistent_instruction",
  "update_persistent_instruction",
  "list_worktrees",
  "create_worktree",
  "remove_worktree",
  "delete_worktree_branch",
  "register_attachment",
])("denies %s outside A", async (tool) => {
  const target = tool.includes("worktree")
    ? { caller_session_id: "B" }
    : tool === "register_attachment"
      ? { target_scope: { id: "B" } }
      : tool === "create_agent_session"
        ? { folder_id: "B" }
        : tool === "send_message_to_session"
          ? { target_session_id: "B" }
          : { session_id: "B" };
  await expect(
    workerScope(options, "user", "A", { tool, ...target }),
  ).rejects.toThrow("denied");
});

it("requires a session on the calling node even during legacy service access", async () => {
  const { default: Fastify } = await import("fastify");
  const { registerMcpHostRoutes } = await import(
    "../src/mcp/mcp_host_routes.js"
  );
  const app = Fastify();
  registerMcpHostRoutes(app, {
    ...options,
    authBearerToken: "service",
    legacyServiceAccess: "on",
    resolveSessionOwner: async () => ({ ownerEmail: "member", callerInfo: {} }),
    cluster: {
      readSession: async (id: string) => ({ node_id: "local", folder_id: id }),
    },
  } as unknown as McpHostOptions);
  const call = (
    node_id: string,
    caller_session_id: string | null,
    folder_id: string,
  ) =>
    app.inject({
      method: "POST",
      url: "/api/mcp/host/worker_scope",
      headers: {
        authorization: "Bearer service",
        "x-soulstream-node-id": node_id,
      },
      payload: {
        context: { principal: "internal", node_id, caller_session_id },
        args: { tool: "create_agent_session", folder_id },
      },
    });
  try {
    expect((await call("local", null, "A")).statusCode).toBe(403);
    expect((await call("other", "A", "A")).statusCode).toBe(403);
    expect((await call("local", "A", "B")).statusCode).toBe(403);
    expect((await call("local", "A", "A")).statusCode).toBe(200);
  } finally {
    await app.close();
  }
});
