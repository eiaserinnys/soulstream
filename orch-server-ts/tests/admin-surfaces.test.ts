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
