import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerOidcRoutes, type OidcRouteOptions } from "../src/auth/oidc_routes.js";

vi.mock("../src/auth/oidc_client.js", async (load) => ({
  ...(await load<typeof import("../src/auth/oidc_client.js")>()),
  startOidcLogin: vi.fn(async () => ({ url: "https://issuer.example/auth", state: "state", verifier: "verifier" })),
  finishOidcLogin: vi.fn(async (_provider, _callback, current: URL, verifier: string, state: string) => {
    if (current.searchParams.get("state") !== state || verifier !== "verifier") throw new Error("invalid state or verifier");
    return { subject: "subject", email: "alice@example.com", emailVerified: true, name: "Alice" };
  }),
}));

describe("OIDC login routes", () => {
  it("rejects invalid state and completes an authorized login with a safe return path", async () => {
    const provider = { id: "provider", name: "Example", issuer: "https://issuer.example", clientId: "client", clientSecret: "secret", enabled: true };
    const options: OidcRouteOptions = {
      providers: { list: async () => [provider], getCredentials: async () => provider, create: async () => provider, update: async () => provider, delete: async () => true },
      identities: { login: vi.fn(async () => "alice@example.com") },
      jwt: { issueToken: async () => "dashboard-token", verifyToken: async () => null },
      admin: { currentEmail: () => null, isAdminEmail: () => false },
    };
    const app = Fastify();
    registerOidcRoutes(app, options);
    const start = await app.inject({ method: "GET", url: "/api/auth/oidc/provider/start?return_to=%2Fapi%2Foauth%2Finteraction%2F123" });
    expect(start.statusCode).toBe(302);
    const cookies = (start.headers["set-cookie"] as string[]).map(value => value.split(";")[0]).join("; ");
    const bad = await app.inject({ method: "GET", url: "/api/auth/oidc/provider/callback?code=code&state=wrong", headers: { cookie: cookies } });
    expect(bad.headers.location).toBe("/?error=auth_failed");
    const valid = await app.inject({ method: "GET", url: "/api/auth/oidc/provider/callback?code=code&state=state", headers: { cookie: cookies } });
    expect(valid.headers.location).toBe("/api/oauth/interaction/123");
    expect(String(valid.headers["set-cookie"])).toContain("soul_dashboard_auth=dashboard-token");
    expect(options.identities.login).toHaveBeenCalledWith(provider.issuer, "subject", "alice@example.com", true);
    await app.close();
  });
});
