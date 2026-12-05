import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { createAgentAccessProvider } from "../src/admin/agent_access.js";
import { registerCardDispatchSettingsRoutes } from "../src/cards/card_dispatch_settings_routes.js";
import { registerMcpCentralRoutes } from "../src/mcp_central/routes.js";
import { registerMcpHostRoutes } from "../src/mcp/mcp_host_routes.js";
import { OwnedAgentService } from "../src/owned-agents/service.js";
import type { McpHostOptions } from "../src/mcp/types.js";

const policy = { enabled: true, candidates: [], usageMaxAgeMs: 300000, sessionFolderId: null, systemFolderParentId: null };
function setup() {
  const app = Fastify();
  const resolveSessionOwner = async (id: string) => id === "ownerless" ? null : { ownerEmail: "user@example.com", callerInfo: {} };
  const provider = createAgentAccessProvider({ provider: { currentEmail: () => "user@example.com", isAdminEmail: () => false },
    auth: { configuredToken: "token", environment: "test", nodeCredentials: null }, resolveSessionOwner });
  let settings: any = { nodeConcurrency: {}, version: 1 };
  registerCardDispatchSettingsRoutes(app, { ...provider, get: async () => settings,
    put: async input => (settings = { ...settings, ...input, version: 2 }) });
  const setAgentBindings = vi.fn(async (_id, body) => ({ current_revision: 3, result: [body] }));
  registerMcpCentralRoutes(app, { provider, service: { setAgentBindings } as never });
  const putDefaults = vi.fn(async input => input);
  const putPolicy = vi.fn(async input => ({ ...input, version: 2 }));
  const repo = { registerExisting: vi.fn(async (ownerEmail, name) => ({ id: "key", agentId: "a", createdAt: "now", lastUsedAt: null, revokedAt: null,
    agent: { id: "a", ownerEmail, name, enabled: true, createdAt: "now", updatedAt: "now" } })) };
  const ownedAgents = new OwnedAgentService(repo as never, async email => ({ email, isAdmin: false }) as never, "existing-token");
  const resolveCaller = async (id: string) => ({ ownerEmail: "user@example.com", purpose: id === "decision" ? "card_orchestration_decision" : null });
  const opts = { authBearerToken: "token", nodeCredentials: null, environment: "test", resolveSessionOwner, ownedAgents,
    persistentDefaults: { resolveCaller, isAdminEmail: () => false, service: { get: async () => ({}), put: putDefaults } },
    cardOrchestration: { ...provider, resolveCaller, get: async () => ({}), put: putPolicy, validateFolder: async () => true } } as unknown as McpHostOptions;
  app.get("/api/admin/settings/model-catalog", async () => ({ allowed: true }));
  const getProfile = vi.fn(async () => ({ agent_id: "agent-a" }));
  const putProfile = vi.fn(async (body: unknown) => body);
  app.get("/api/agent-profiles/:agent_id", getProfile);
  app.put("/api/agent-profiles/:agent_id", async request => putProfile(request.body));
  registerMcpHostRoutes(app, opts);
  const call = async (name: string, args: object, caller_session_id: string | null = "user") => (await app.inject({ method: "POST", url: `/api/mcp/host/${name}`,
    headers: { authorization: "Bearer token" }, payload: { args, context: { principal: "internal", caller_session_id, node_id: "node" } } })).json();
  return { app, call, setAgentBindings, putDefaults, putPolicy, repo, getProfile, putProfile };
}
describe("agent settings access", () => {
  it("writes and reads settings for an ownerless session while denying a non-admin browser", async () => {
    const { app, call } = setup();
    try {
      expect(await call("call_settings_api", { method: "PUT", path: "/api/settings/card-dispatch", body: { expectedVersion: 1, nodeConcurrency: { node: 2 } } }, "ownerless"))
        .toMatchObject({ structuredContent: { status: 200, body: { settings: { nodeConcurrency: { node: 2 }, updatedBy: "session:ownerless" } } } });
      expect(await call("call_settings_api", { method: "GET", path: "/api/settings/card-dispatch?test=1" }, "ownerless"))
        .toMatchObject({ structuredContent: { status: 200, body: { settings: { nodeConcurrency: { node: 2 } } } } });
      expect((await app.inject({ method: "GET", url: "/api/settings/card-dispatch" })).statusCode).toBe(403);
    } finally { await app.close(); }
  });
  it("writes central bindings and rejects paths outside the settings surface", async () => {
    const { app, call, setAgentBindings } = setup();
    try {
      expect(await call("call_settings_api", { method: "PUT", path: "/api/mcp/agents/a", body: { node_ids: ["node"], mcp_profile_id: "p" } }))
        .toMatchObject({ structuredContent: { status: 200, body: { current_revision: 3 } } });
      expect(setAgentBindings).toHaveBeenCalledWith("a", { node_ids: ["node"], mcp_profile_id: "p" }, { expectedRevision: undefined });
      for (const path of ["/api/sessions", "/api/mcp/host/get_folder", "/api/settings/../sessions", "/api/settings//x"]) {
        expect((await call("call_settings_api", { method: "GET", path })).isError).toBe(true);
      }
      expect((await call("call_settings_api", { method: "GET", path: "/api/settings/card-dispatch" }, null)).isError).toBe(true);
      expect((await call("call_settings_api", { method: "GET", path: "/api/settings/card-orchestration" }, "decision")).isError).toBe(true);
      expect((await call("call_settings_api", { method: "GET", path: "/api/admin/settings/model-catalog" })).isError).not.toBe(true);
      expect((await call("call_settings_api", { method: "GET", path: "/api/admin/settings/model-catalog" }, "decision")).isError).toBe(true);
    } finally { await app.close(); }
  });
  it("forwards central agent profile reads and writes to the app", async () => {
    const { app, call, getProfile, putProfile } = setup();
    try {
      expect(await call("call_settings_api", { method: "GET", path: "/api/agent-profiles/agent-a" }))
        .toMatchObject({ structuredContent: { status: 200, body: { agent_id: "agent-a" } } });
      expect(await call("call_settings_api", { method: "PUT", path: "/api/agent-profiles/agent-a", body: { name: "Agent A" } }))
        .toMatchObject({ structuredContent: { status: 200, body: { name: "Agent A" } } });
      expect(getProfile).toHaveBeenCalledTimes(1);
      expect(putProfile).toHaveBeenCalledWith({ name: "Agent A" });
      for (const path of ["/api/sessions", "/api/agent-profiles-other", "/api/agent-profiles/../sessions"]) {
        expect((await call("call_settings_api", { method: "GET", path })).isError).toBe(true);
      }
    } finally { await app.close(); }
  });
  it("permits the existing internal tools for a non-admin owner", async () => {
    const { app, call, putDefaults, putPolicy, repo } = setup();
    try {
      expect((await call("update_persistent_session_defaults", { value: { model_preset: "p", fallback_models: [] }, expectedVersion: 1 })).isError).not.toBe(true);
      expect(putDefaults).toHaveBeenCalledWith(expect.objectContaining({ updatedBy: "user@example.com" }));
      expect((await call("update_card_orchestration_settings", { policy, expectedVersion: 1 })).isError).not.toBe(true);
      expect(putPolicy).toHaveBeenCalledWith(expect.objectContaining({ updatedBy: "user@example.com" }));
      expect((await call("register_existing_mcp_agent", {})).isError).not.toBe(true);
      expect(repo.registerExisting).toHaveBeenCalledWith("user@example.com", expect.any(String), expect.any(String));
    } finally { await app.close(); }
  });
});
