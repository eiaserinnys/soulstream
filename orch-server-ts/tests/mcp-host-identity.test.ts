import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { registerMcpHostRoutes } from "../src/mcp/mcp_host_routes.js";
import * as executor from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";

it.each(["list_turn_usage", "summarize_turn_usage"])("denies %s to restricted sessions on a paired node", async tool => {
  const app = Fastify();
  registerMcpHostRoutes(app, {
    authBearerToken: "service",
    nodeCredentials: { resolve: (node_id: string) => ({ node_id }) },
    cluster: { readSession: async () => ({ node_id: "local", agent_id: "worker" }) },
    resolveSessionOwner: async () => ({ ownerEmail: "reader@example.com", callerInfo: {}, access: {restricted:true} }),
  } as unknown as McpHostOptions);
  try {
    const response = await app.inject({
      method: "POST", url: "/api/mcp/host/" + tool, headers: { authorization: "Bearer local" },
      payload: { args: {}, context: {principal:"internal", node_id:"local", caller_session_id:"s"} },
    });
    expect(response.statusCode).toBe(403);
    expect(response.body).toContain("restricted sessions");
  } finally { await app.close(); }
});

it("binds the paired node and ignores caller claims", async () => {
  const app = Fastify();
  const execute = vi.spyOn(executor, "executeMcpTool").mockResolvedValue({ content: [] });
  registerMcpHostRoutes(app, {
    authBearerToken: "service",
    systemBearerToken: "system",
    nodeCredentials: { resolve: (node_id: string) => ({ node_id }) },
    cluster: { readSession: async () => ({ node_id: "local", agent_id: "worker" }) },
    resolveSessionOwner: async () => ({ ownerEmail: "owner@example.com", callerInfo: {} }),
  } as unknown as McpHostOptions);
  const call = (token: string, restricted_messaging: boolean) =>
    app.inject({
      method: "POST",
      url: "/api/mcp/host/list_folders",
      headers: {
        authorization: "Bearer " + token,
        ...(token === "service" ? { "x-soulstream-agent-session-id": "s" } : {}),
      },
      payload: {
        args: {},
        context: {
          principal: "internal",
          node_id: "local",
          caller_session_id: "s",
          callerInfo: { email: "admin@example.com", restricted_messaging },
          email: "admin@example.com",
          restricted_messaging,
        },
      },
    });
  try {
    expect((await call("service", false)).statusCode).toBe(403);
    expect((await call("other", false)).statusCode).toBe(403);
    expect(execute).not.toHaveBeenCalled();
    for (const claim of [false, true]) expect((await call("local", claim)).statusCode).toBe(200);
    const callers = execute.mock.calls.map((call) => call[3].callerInfo);
    expect(callers[0]).toMatchObject({ email: "owner@example.com", source: "agent", agent_node: "local" });
    expect(callers[1]).toEqual(callers[0]);
  } finally {
    execute.mockRestore();
    await app.close();
  }
});

it.each([
  { node: true, mode: "on" },
  { node: true, mode: "off" },
  { node: false, mode: "off" },
] as const)("keeps body-bound calls scoped with node header $node and switch $mode", async ({ node, mode }) => {
  const app = Fastify();
  const resolveOwnerAccess = vi.fn(async () => ({ restricted: true, allowedFolderIds: [] }));
  registerMcpHostRoutes(app, {
    legacyServiceAccess: mode, systemBearerToken: "system", authBearerToken: "service",
    nodeCredentials: { resolve: (token: string) => token === "paired" ? { node_id: "local" } : null },
    cluster: {
      nodes: { snapshotService: { listNodes: () => ({ nodes: [{ nodeId: "local" }] }) } },
      readSession: async (id: string) => id === "s" ? { node_id: "local", agent_id: "agent" } : null,
    },
    resolveSessionOwner: async () => ({ ownerEmail: "member@example.com" }),
    resolveOwnerAccess,
  } as unknown as McpHostOptions);
  const call = (id: unknown, token = "service") => app.inject({
    method: "POST", url: "/api/mcp/host/list_nodes",
    headers: { authorization: "Bearer " + token, ...(node && { "x-soulstream-node-id": "local" }) },
    payload: { args: {}, context: { principal: "internal", node_id: "local", caller_session_id: id, systemCaller: true } },
  });
  try {
    expect((await call("s")).json()).toMatchObject({ isError: true, content: [{ text: "Folder access denied" }] });
    expect(resolveOwnerAccess).toHaveBeenCalledWith("member@example.com");
    expect((await call("")).statusCode).toBe(403);
    expect((await call("missing")).statusCode).toBe(403);
    expect((await call(1)).statusCode).toBe(422);
    for (const response of [await call(null), await call(undefined, "paired")]) {
      if (mode === "off") expect(response.statusCode).toBe(403);
      else expect(response.json().structuredContent).toMatchObject({ nodes: [{ nodeId: "local" }] });
    }
    expect((await call(null, "system")).json().structuredContent).toMatchObject({ nodes: [{ nodeId: "local" }] });
    for (const id of ["s", "", 1]) expect((await call(id, "system")).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});
