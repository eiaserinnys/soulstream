import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { createAgentAccessProvider } from "../src/admin/agent_access.js";
import { registerCardDispatchSettingsRoutes } from "../src/cards/card_dispatch_settings_routes.js";
import { registerMcpCentralRoutes } from "../src/mcp_central/routes.js";
import { registerMcpHostRoutes } from "../src/mcp/mcp_host_routes.js";
import { OwnedAgentService } from "../src/owned-agents/service.js";
import type { McpHostOptions } from "../src/mcp/types.js";

function setup() {
  const app = Fastify();
  const isAdminEmail = (email: string) => email === "admin@example.com";
  const resolveSessionOwner = async (id: string) => id === "ownerless" ? null : { ownerEmail: id === "user" ? "user@example.com" : "admin@example.com", callerInfo: {}, access: { restricted: id !== "admin", allowedFolderIds: [] } };
  const provider = createAgentAccessProvider({ provider: { currentEmail: () => "user@example.com", isAdminEmail },
    auth: { configuredToken: "token", environment: "test", nodeCredentials: null }, resolveSessionOwner });
  let settings: any = { nodeConcurrency: {}, version: 1 };
  registerCardDispatchSettingsRoutes(app, { ...provider, get: async () => settings,
    put: async input => (settings = { ...settings, ...input, version: 2 }) });
  const setAgentBindings = vi.fn(async (_id, body) => ({ current_revision: 3, result: [body] }));
  registerMcpCentralRoutes(app, { provider, service: { setAgentBindings } as never });
  const putDefaults = vi.fn(async input => input);
  const repo = { registerExisting: vi.fn(async (ownerEmail, name) => ({ id: "key", agentId: "a", createdAt: "now", lastUsedAt: null, revokedAt: null,
    agent: { id: "a", ownerEmail, name, enabled: true, createdAt: "now", updatedAt: "now" } })) };
  const ownedAgents = new OwnedAgentService(repo as never, async email => ({ email, isAdmin: false }) as never, "existing-token");
  const resolveCaller = async (_id: string) => ({ ownerEmail: "user@example.com" });
  const opts = { authBearerToken: "token", nodeCredentials: null, environment: "test", resolveSessionOwner, isAdminEmail, ownedAgents,
    cluster: { readSession: async () => ({ node_id: "node", agent_id: "worker" }) },
    persistentDefaults: { resolveCaller, isAdminEmail: () => false, service: { get: async () => ({}), put: putDefaults } } } as unknown as McpHostOptions;
  app.get("/api/admin/settings/model-catalog", async () => ({ allowed: true }));
  const getProfile = vi.fn(async () => ({ agent_id: "agent-a" }));
  const putProfile = vi.fn(async (body: unknown) => body);
  app.get("/api/agent-profiles/:agent_id", getProfile);
  app.put("/api/agent-profiles/:agent_id", async request => putProfile(request.body));
  registerMcpHostRoutes(app, opts);
  const request = (name: string, args: object, caller_session_id: string | null) => app.inject({ method: "POST", url: `/api/mcp/host/${name}`,
    headers: { authorization: "Bearer token" }, payload: { args, context: { principal: "internal", caller_session_id, node_id: "node" } } });
  const call = async (name: string, args: object, session: string | null = "user") => (await request(name, args, session)).json();
  return { app, request, call, setAgentBindings, putDefaults, repo, getProfile, putProfile };
}
describe("agent settings access", () => {
  it("denies ownerless and non-admin settings calls before dispatch", async () => {
    const { app, request, setAgentBindings, getProfile, putProfile } = setup();
    try {
      for (const session of ["ownerless", "user", "restricted-admin"]) {
        for (const path of ["/api/settings/card-dispatch", "/api/agent-profiles/agent-a",
          "/api/mcp/agents/a", "/api/admin/settings/model-catalog"]) {
          for (const method of ["GET", "PUT"]) {
            const response = await request("call_settings_api", { method, path, ...(method === "PUT" ? { body: {} } : {}) }, session);
            if (session === "ownerless") expect(response.statusCode).toBe(403);
            else expect(response.json().isError).toBe(true);
          }
        }
      }
      expect(setAgentBindings).not.toHaveBeenCalled();
      expect(getProfile).not.toHaveBeenCalled();
      expect(putProfile).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
  it("writes and reads settings for an Admin session while denying a non-admin browser", async () => {
    const { app, call } = setup();
    const adminCall = (args: object, session: string | null = "admin") => call("call_settings_api", args, session);
    try {
      expect(await adminCall({ method: "PUT", path: "/api/settings/card-dispatch", body: { expectedVersion: 1, nodeConcurrency: { node: 2 } } }))
        .toMatchObject({ structuredContent: { status: 200, body: { settings: { nodeConcurrency: { node: 2 }, updatedBy: "admin@example.com" } } } });
      expect(await adminCall({ method: "GET", path: "/api/settings/card-dispatch?test=1" }))
        .toMatchObject({ structuredContent: { status: 200, body: { settings: { nodeConcurrency: { node: 2 } } } } });
      expect((await app.inject({ method: "GET", url: "/api/settings/card-dispatch" })).statusCode).toBe(403);
    } finally { await app.close(); }
  });
  it("writes central bindings and rejects paths outside the settings surface", async () => {
    const { app, call, request, setAgentBindings } = setup();
    const adminCall = (args: object, session: string | null = "admin") => call("call_settings_api", args, session);
    try {
      expect(await adminCall({ method: "PUT", path: "/api/mcp/agents/a", body: { node_ids: ["node"], mcp_profile_id: "p" } }))
        .toMatchObject({ structuredContent: { status: 200, body: { current_revision: 3 } } });
      expect(setAgentBindings).toHaveBeenCalledWith("a", { node_ids: ["node"], mcp_profile_id: "p" }, { expectedRevision: undefined });
      for (const path of ["/api/sessions", "/api/mcp/host/get_folder", "/api/settings/../sessions", "/api/settings//x"]) {
        expect((await adminCall({ method: "GET", path })).isError).toBe(true);
      }
      expect((await request("call_settings_api", { method: "GET", path: "/api/settings/card-dispatch" }, null)).statusCode).toBe(403);
      expect((await adminCall({ method: "GET", path: "/api/admin/settings/model-catalog" })).isError).not.toBe(true);
    } finally { await app.close(); }
  });
  it("forwards central agent profile reads and writes to the app", async () => {
    const { app, call, getProfile, putProfile } = setup();
    const adminCall = (args: object, session: string | null = "admin") => call("call_settings_api", args, session);
    try {
      expect(await adminCall({ method: "GET", path: "/api/agent-profiles/agent-a" }))
        .toMatchObject({ structuredContent: { status: 200, body: { agent_id: "agent-a" } } });
      expect(await adminCall({ method: "PUT", path: "/api/agent-profiles/agent-a", body: { name: "Agent A" } }))
        .toMatchObject({ structuredContent: { status: 200, body: { name: "Agent A" } } });
      expect(getProfile).toHaveBeenCalledTimes(1);
      expect(putProfile).toHaveBeenCalledWith({ name: "Agent A" });
      for (const path of ["/api/sessions", "/api/agent-profiles-other", "/api/agent-profiles/../sessions"]) {
        expect((await adminCall({ method: "GET", path })).isError).toBe(true);
      }
    } finally { await app.close(); }
  });
  it("keeps user defaults available and requires effective admin access for connection registration", async () => {
    const { app, call, putDefaults, repo } = setup();
    try {
      expect((await call("update_persistent_session_defaults", { value: { model_preset: "p", fallback_models: [] }, expectedVersion: 1 })).isError).not.toBe(true);
      expect(putDefaults).toHaveBeenCalledWith(expect.objectContaining({ updatedBy: "user@example.com" }));
      expect((await call("register_existing_mcp_agent", {})).isError).toBe(true);
      expect((await call("register_existing_mcp_agent", {}, "restricted-admin")).isError).toBe(true);
      expect(repo.registerExisting).not.toHaveBeenCalled();
      expect((await call("register_existing_mcp_agent", {}, "admin")).isError).not.toBe(true);
      expect(repo.registerExisting).toHaveBeenCalledWith("admin@example.com", expect.any(String), expect.any(String));
    } finally { await app.close(); }
  });
});
