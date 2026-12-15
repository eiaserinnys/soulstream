import Fastify from "fastify";
import { expect, it } from "vitest";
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
    "pages",
    "pages/block-transfers",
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
      "pages",
      "pages/block-transfers",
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
