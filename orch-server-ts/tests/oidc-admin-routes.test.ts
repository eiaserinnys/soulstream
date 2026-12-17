import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerOidcRoutes, type OidcRouteOptions } from "../src/auth/oidc_routes.js";

describe("OIDC provider administration", () => {
  it("requires an admin and never returns the client secret", async () => {
    const provider = { id: "provider", name: "Example", issuer: "https://issuer.example", clientId: "client", enabled: true };
    const secret = "secret-value";
    const credentials = { ...provider, clientSecret: secret };
    const providers = {
      list: vi.fn(async () => [provider]),
      create: vi.fn(async (input: { id?: string }) => ({ ...provider, id: input.id ?? provider.id })),
      update: vi.fn(async (_id, input) => ({ ...provider, callbackOrigin: input.callbackOrigin })),
      getCredentials: vi.fn(async () => credentials),
      delete: vi.fn(async () => true),
    };
    const options: OidcRouteOptions = {
      providers,
      identities: { login: vi.fn(async () => null) },
      jwt: { issueToken: async () => "", verifyToken: async () => null },
      admin: { currentEmail: request => request.headers.authorization === "admin" ? "admin@example.com" : null, isAdminEmail: () => true },
      publicOrigin: async () => "https://soul.example",
    };
    const app = Fastify();
    registerOidcRoutes(app, options);
    expect((await app.inject({ method: "GET", url: "/api/admin/oidc-providers" })).statusCode).toBe(401);
    const list = await app.inject({ method: "GET", url: "/api/admin/oidc-providers", headers: { authorization: "admin", host: "soul.example" } });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(secret);
    expect(list.json().providers[0].callbackUrl).toBe("https://soul.example/api/auth/oidc/provider/callback");
    const draft = await app.inject({ method: "GET", url: "/api/admin/oidc-providers/new", headers: { authorization: "admin", host: "soul.example" } });
    const { id, callbackUrl } = draft.json();
    const body = { id, name: provider.name, issuer: provider.issuer, clientId: provider.clientId, clientSecret: secret, enabled: true };
    const created = await app.inject({ method: "POST", url: "/api/admin/oidc-providers", headers: { authorization: "admin", host: "soul.example" }, payload: body });
    expect(created.statusCode).toBe(201);
    expect(created.body).not.toContain(secret);
    expect(created.json().callbackUrl).toBe(callbackUrl);
    const updated = await app.inject({ method: "PATCH", url: "/api/admin/oidc-providers/provider", headers: { authorization: "admin" }, payload: body });
    expect(updated.statusCode).toBe(200);
    expect(updated.body).not.toContain(secret);
    const custom = await app.inject({ method: "PATCH", url: "/api/admin/oidc-providers/provider", headers: { authorization: "admin" }, payload: { ...body, callbackOrigin: "https://login.example" } });
    expect(custom.json().callbackUrl).toBe("https://login.example/api/auth/oidc/provider/callback");
    const invalid = await app.inject({ method: "PATCH", url: "/api/admin/oidc-providers/provider", headers: { authorization: "admin" }, payload: { ...body, callbackOrigin: "https://login.example/wrong" } });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });
});
