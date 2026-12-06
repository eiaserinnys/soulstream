import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerAtomRoutes } from "../src/atom/atom_routes.js";
import { registerInstallationSettingsRoutes } from "../src/admin/installation_settings_routes.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";

const instances = [
  { id: "inst-a", label: "A", serverUrl: "https://atom-a.test", publicUrl: null, rootNodeId: null, apiKey: "key-a" },
  { id: "inst-b", label: "B", serverUrl: "https://atom-b.test", publicUrl: null, rootNodeId: null, apiKey: "key-b" },
];

describe("atom instance routes", () => {
  it("routes by instance and rejects unknown ids", async () => {
    const app = Fastify();
    const get = vi.fn(async () => ({ statusCode: 200, body: [] }));
    registerAtomRoutes(app, { configProvider: { getConfig: () => ({ defaultId: "inst-a", instances }) } as never, httpClient: { get } });
    expect((await app.inject({ url: "/api/atom/nodes?instance=inst-b" })).statusCode).toBe(200);
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ url: "https://atom-b.test/api/tree", headers: { "x-api-key": "key-b" } }));
    expect((await app.inject({ url: "/api/atom/nodes" })).statusCode).toBe(200);
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ url: "https://atom-a.test/api/tree", headers: { "x-api-key": "key-a" } }));
    const unknown = await app.inject({ url: "/api/atom/nodes?instance=inst-x" });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe("ATOM_INSTANCE_NOT_FOUND");
    expect(get).toHaveBeenCalledTimes(2);
    await app.close();
  });

  it("exposes runtime keys only to a node credential", async () => {
    const app = Fastify();
    registerProductionAuthGuard(app, { resolveTokenAccess: async () => ({ ok: true as const }), nodeCredentials: {
      resolve: token => token === "node-token" ? { credential_id: "credential-a", node_id: "node-a", company_pc: false } : null,
      onRevoked: () => () => {},
    } });
    registerInstallationSettingsRoutes(app, { service: { runtimeAtomInstances: () => ({ version: 1, defaultId: "inst-a", instances }) } as never, currentEmail: () => null, isAdminEmail: () => false });
    expect((await app.inject({ url: "/api/atom-instances/runtime" })).statusCode).toBe(403);
    const node = await app.inject({ url: "/api/atom-instances/runtime", headers: { authorization: "Bearer node-token" } });
    expect(node.statusCode).toBe(200);
    expect(node.json().instances[0].apiKey).toBe("key-a");
    await app.close();
  });
});
