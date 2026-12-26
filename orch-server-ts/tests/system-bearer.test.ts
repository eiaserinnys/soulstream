import Fastify from "fastify";
import { expect, it } from "vitest";
import { createLiveAuthTokenResolver } from "../src/runtime/live_auth_route_provider.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { verifyServiceBearerAuthorization } from "../src/auth/service_bearer.js";
import { configWith } from "./orch_test_config.js";

it.each([true, false])("separates system, worker and paired credentials (configured %s)", async configured => {
  const app = Fastify();
  const nodeCredentials = {
    resolve: (token: string) => token === "paired" ? { credential_id: "pair", node_id: "local", company_pc: false } : null,
    onRevoked: () => () => {},
  };
  const configProvider = configWith({
    environment: "production", auth_bearer_token: "shared",
    ...(configured && { system_bearer_token: "system" }),
  });
  registerProductionAuthGuard(app, {
    nodeCredentials, resolveTokenAccess: createLiveAuthTokenResolver({ configProvider, nodeCredentials }),
  });
  app.get("/api/cards", async () => ({}));
  app.get("/api/persistent-sessions", async () => ({}));
  app.get("/api/nodes", async () => ({}));
  app.post("/api/sessions", async () => ({}));
  app.post("/api/mcp/host/:tool", async () => ({}));
  try {
    for (const url of ["/api/cards", "/api/persistent-sessions", "/api/nodes", "/api/sessions", "/api/mcp/host/list_nodes"]) {
      const method = url === "/api/cards" || url === "/api/persistent-sessions" || url === "/api/nodes" ? "GET" : "POST";
      for (const node of [true, false]) {
        const call = async (token: string, session = false) => (await app.inject({
          method, url, headers: {
            authorization: "Bearer " + token,
            ...(node && { "x-soulstream-node-id": "local" }),
            ...(session && { "x-soulstream-agent-session-id": "session" }),
          },
        })).statusCode;
        expect(await call("system")).toBe(configured ? 200 : 401);
        expect(await call("system", true)).toBe(configured ? 403 : 401);
        if (url === "/api/nodes") expect(await call("paired")).toBe(200);
        else if (!url.includes("/mcp/")) expect(await call("paired")).toBe(403);
      }
    }
    expect(verifyServiceBearerAuthorization("Bearer system", { configuredToken: "shared", nodeCredentials }).ok).toBe(false);
  } finally {
    await app.close();
  }
});
