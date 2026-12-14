import Fastify from "fastify";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { registerOidcRoutes, type OidcRouteOptions } from "../src/auth/oidc_routes.js";

vi.mock("../src/auth/oidc_client.js", async (load) => ({
  ...(await load<typeof import("../src/auth/oidc_client.js")>()),
  startOidcLogin: vi.fn(async () => ({ url: "https://issuer.example/auth", state: "state", verifier: "verifier" })),
  finishOidcLogin: vi.fn(async (_provider, _callback, current: URL, verifier: string, state: string) => {
    if (current.searchParams.get("state") !== state || verifier !== "verifier") throw new Error("invalid state or verifier");
    return { subject: "subject", email: "alice@example.com", emailVerified: true, name: "Alice", groups:["staff"] };
  }),
}));

describe("OIDC login routes", () => {
  it("rejects invalid state and completes an authorized login with a safe return path", async () => {
    const provider = { id: "provider", name: "Example", issuer: "https://issuer.example", clientId: "client", clientSecret: "secret", enabled: true };
    const options: OidcRouteOptions = {
      providers: { list: async () => [provider], getCredentials: async () => provider, create: async () => provider, update: async () => provider, delete: async () => true },
      syncGroups: vi.fn(async () => {}),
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
    expect(options.syncGroups).toHaveBeenCalledWith("alice@example.com","oidc",provider.issuer,["staff"]);
    expect(valid.headers.location).toBe("/api/oauth/interaction/123");
    expect(String(valid.headers["set-cookie"])).toContain("soul_dashboard_auth=dashboard-token");
    expect(options.identities.login).toHaveBeenCalledWith(provider.issuer, "subject", "alice@example.com", true);
    const verifier = "v".repeat(64);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const mobileStart = await app.inject({ method: "GET", url: `/api/auth/oidc/provider/start?native_challenge=${challenge}` });
    const mobileCookies = (mobileStart.headers["set-cookie"] as string[]).map(value => value.split(";")[0]).join("; ");
    const mobileCallback = await app.inject({ method: "GET", url: "/api/auth/oidc/provider/callback?code=code&state=state", headers: { cookie: mobileCookies } });
    const code = new URL(String(mobileCallback.headers.location)).searchParams.get("code");
    expect(code).toBeTruthy();
    const exchange = (candidate: string) => app.inject({ method: "POST", url: "/api/auth/oidc/native/exchange", payload: { code, verifier: candidate } });
    expect((await exchange("wrong")).statusCode).toBe(400);
    expect((await exchange(verifier)).json()).toEqual({ token: "dashboard-token" });
    expect((await exchange(verifier)).statusCode).toBe(400);
    await app.close();
  });
});
