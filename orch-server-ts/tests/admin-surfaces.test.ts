import { registerBootstrapRoutes } from "../src/bootstrap/bootstrap_routes.js";
import type { PlannerReadProvider } from "../src/planner/planner_contract.js";
import { registerPlannerRoutes } from "../src/planner/planner_routes.js";
import { registerNodeClaudeAuthRoutes, type NodeClaudeAuthRouteOptions } from "../src/node/node_claude_auth_routes.js";
import { registerClaudeCentralRoutes, type ClaudeCentralRouteService } from "../src/claude_central/routes.js";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { registerAdminSurfaces } from "../src/admin/admin_access.js";

it("checks Admin before dispatch across dashboard surfaces", async () => {
  const app = Fastify();
  registerAdminSurfaces(app, {
    currentEmail: (req) => String(req.headers.user),
    isAdminEmail: (email) => email === "admin@example.com",
  });
  for (const path of [
    "agent-profiles",
    "context-bundles",
    "claude-auth/central/accounts",
    "nodes/:node_id/claude-auth/start",
    "nodes/claude-auth/callback",
    "skill-guides",
    "planner/today",
    "atom/nodes",
  ]) {
    app.get("/api/" + path, async () => "ok");
  }
  try {
    for (const path of [
      "agent-profiles",
      "context-bundles",
      "claude-auth/central/accounts",
      "nodes/n/claude-auth/start",
      "nodes/claude-auth/callback",
      "skill-guides",
      "planner/today",
      "atom/nodes",
    ]) {
      const get = (user: string) => app.inject({ url: "/api/" + path, headers: { user } });
      expect((await get("user@example.com")).statusCode).toBe(403);
      expect((await get("admin@example.com")).statusCode).toBe(200);
    }
  } finally {
    await app.close();
  }
});

it("allows authenticated worker runtime reads only", async () => {
  const app = Fastify();
  registerAdminSurfaces(app, { currentEmail: () => "member", isAdminEmail: () => false },
    { configuredToken: "service", nodeCredentials: { onRevoked: () => () => {}, resolve: token => token === "paired" ? { node_id: "n", credential_id: "c", company_pc: false } : null } });
  const url = "/api/agent-profiles/runtime";
  app.get(url, async () => "ok");
  app.get("/api/agent-profiles", async () => "ok");
  for (const token of ["service", "paired", "invalid"]) {
    const headers = { authorization: "Bearer " + token, "x-soulstream-node-id": "n" };
    expect((await app.inject({ url, headers })).statusCode).toBe(token === "invalid" ? 403 : 200);
    expect((await app.inject({ url: "/api/agent-profiles", headers })).statusCode).toBe(403);
  }
  await app.close();
});

it("refuses a non-admin change to the host allow-list", async () => {
  const app = Fastify();
  registerAdminSurfaces(app, { currentEmail: () => "user@example.com", isAdminEmail: () => false });
  app.put("/api/agent-profiles/:agent_id", async () => "unexpected");
  try {
    const result = await app.inject({ method: "PUT", url: "/api/agent-profiles/a", payload: { allow_host_and_knowledge: true } });
    expect(result.statusCode).toBe(403);
  } finally { await app.close(); }
});

it("covers the complete Claude route inventory with setup or legacy Admin checks", async () => {
  const app = Fastify();
  const actual: string[] = [];
  app.addHook("onRoute", route => {
    if (route.method !== "HEAD" && route.url.includes("/claude-auth/"))
      actual.push(route.method + " " + route.url);
  });
  registerAdminSurfaces(app, { currentEmail: () => "member", isAdminEmail: () => false });
  registerNodeClaudeAuthRoutes(app, {} as NodeClaudeAuthRouteOptions);
  registerClaudeCentralRoutes(app, { service: {} as ClaudeCentralRouteService });
  const node = "/api/nodes/:node_id/claude-auth";
  const central = "/api/claude-auth/central";
  const setup = [node, central].flatMap(prefix => [
    "GET " + prefix + "/accounts",
    "PATCH " + prefix + "/accounts/:id",
    "DELETE " + prefix + "/accounts/:id",
    "POST " + prefix + "/logins",
    "GET " + prefix + "/logins/:login_id",
    "POST " + prefix + "/logins/:login_id/code",
    "DELETE " + prefix + "/logins/:login_id",
  ]);
  setup.push("GET " + central + "/settings", "PUT " + central + "/settings");
  const legacy = [
    ...["start","status","usage","profile","profiles","headless/start"].map(path => "GET " + node + "/" + path),
    "GET /api/nodes/claude-auth/callback",
    "DELETE " + node + "/token",
    "POST " + node + "/headless/submit-code",
  ];
  try {
    expect(actual.sort()).toEqual([...setup, ...legacy].sort());
    for (const entry of actual) {
      const [method, template] = entry.split(" ");
      const url = template!.replace(/:[a-z_]+/g, "test");
      expect((await app.inject({method: method as "GET"|"POST"|"PUT"|"PATCH"|"DELETE",url})).statusCode,entry).toBe(403);
    }
  } finally { await app.close(); }
});

it("keeps Planner folder reads, ordering and bootstrap starred folders Admin-only", async () => {
  const app = Fastify();
  const starred = { items: [{ id: "private-project" }], nextCursor: null };
  const getStarredFolders = vi.fn(async () => starred);
  registerAdminSurfaces(app, {
    currentEmail: (request) => String(request.headers.user),
    isAdminEmail: (email) => email === "admin@example.com",
  });
  registerPlannerRoutes(app, {
    resolveUser: async (request) => ({ email: String(request.headers.user) }),
    provider: {
      getStarredFolders,
      getFolder: async () => { throw new Error("Folder handler reached"); },
    } as unknown as PlannerReadProvider,
    starredFolderOrder: { moveStarredFolder: async () => { throw new Error("Order handler reached"); } },
    onPageUpdated: () => {},
  });
  app.get("/api/auth/config", async () => ({}));
  app.get("/api/auth/status", async () => ({ authenticated: true }));
  registerBootstrapRoutes(app);
  try {
    const headers = { user: "member@example.com" };
    for (const url of ["/api/planner/folders/private", "/api/planner/starred-folders"]) {
      expect((await app.inject({ url, headers })).statusCode).toBe(403);
    }
    expect((await app.inject({
      method: "PATCH", url: "/api/planner/starred-folders/order", headers,
      payload: { pageId: "private-project", beforePageId: null },
    })).statusCode).toBe(403);
    expect((await app.inject({ url: "/api/bootstrap", headers })).json()).toMatchObject({ starredFolders: null });
    expect(getStarredFolders).not.toHaveBeenCalled();
    expect((await app.inject({ url: "/api/bootstrap", headers: { user: "admin@example.com" } })).json())
      .toMatchObject({ starredFolders: starred });
    expect(getStarredFolders).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});
