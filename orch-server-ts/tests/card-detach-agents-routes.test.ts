import Fastify from "fastify";
import { it, expect, vi } from "vitest";
import { cardTools } from "@soulstream/mcp-contract";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import { settingsApiHandlers } from "../src/mcp/settings_api_handlers.js";
import type { FolderRouteOptions } from "../src/folders/folder_routes.js";

const path = "/api/cards/c/detach-agents";
it.each(["web", "app", "editor", "agent", "oauth", "service", "viewer"])("checks the %s caller", async (kind) => {
  const app = Fastify();
  if (kind === "oauth")
    app.addHook("onRequest", async (request) => {
      Object.assign(request, { oauthClient: { id: "app" } });
    });
  const card = { id: "c", folder_id: "f" };
  const detachAgents = vi.fn(async () => ({ card, detached: ["session"], stopUnconfirmed: [] }));
  registerCardRoutes(app, {
    authBearerToken: "internal",
    environment: "test",
    provider: { listFolders: async () => [{ id: "f" }] },
    accessProvider: { resolveAccess: async () => ({ restricted: kind === "viewer" || kind === "editor", allowedFolderIds: kind === "editor" ? ["f"] : [] }) },
    resolveDashboardUserId: async () => (kind === "service" ? null : "person"),
    cardServiceProvider: async () => ({ getCardAccessMeta: async () => card, detachAgents }),
  } as unknown as FolderRouteOptions);
  try {
    const res = await app.inject({
      method: "POST",
      url: path,
      headers: {
        "user-agent": kind === "app" ? "SoulApp/1" : "browser",
        ...(kind === "agent" ? { "x-soulstream-agent-session-id": "a", authorization: "Bearer internal" } : {}),
        ...(kind === "service" ? { authorization: "Bearer internal" } : {}),
      },
    });
    if (kind === "web" || kind === "app" || kind === "editor") {
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ detached: ["session"], stopUnconfirmed: [] });
      expect(detachAgents).toHaveBeenCalledWith("c", "f", expect.any(Object), kind === "editor" ? ["f"] : null);
    } else {
      expect(res.statusCode).toBe(403);
      expect(res.json().detail.error.code).toBe(kind === "viewer" ? "FOLDER_ACCESS_DENIED" : "HUMAN_ONLY");
      expect(detachAgents).not.toHaveBeenCalled();
    }
  } finally {
    await app.close();
  }
});
it("exposes no detach tool or settings API path", async () => {
  expect(Object.keys(cardTools).filter((k) => k.includes("detach"))).toEqual([]);
  const result = await settingsApiHandlers.call_settings_api(
    {
      app: {},
      resolveSessionOwner: async () => ({ access: { restricted: false } }),
    } as never,
    { method: "POST", path },
    { principal: "internal", callerSessionId: "agent" } as never,
  );
  expect(JSON.stringify(result)).toContain("Settings API path is not allowed");
});
