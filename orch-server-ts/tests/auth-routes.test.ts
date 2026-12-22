import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  AUTH_COOKIE_NAME,
  authRouteAuthRequirements,
  createApp,
  loadContractFixtures,
  type AuthJwtHelper,
} from "../src/index.js";
import {
  config,
  createAuthRouteOptions,
  createJwtHelper,
  createTokenResolver,
  enabledConfig,
  setCookieHeaders,
} from "./auth-route-test-helpers.js";

describe("Auth route harness", () => {
  const fixtures = loadContractFixtures();

  it("keeps auth routes disabled on the default app", async () => {
    const app = createApp({ config });

    for (const [method, url, payload] of [
      ["GET", "/api/auth/token"],
      ["POST", "/api/auth/google/native", { id_token: "token" }],
      ["GET", "/api/auth/config"],
      ["GET", "/api/auth/google"],
      ["GET", "/api/auth/google/callback?code=c&state=s"],
      ["GET", "/api/auth/status"],
      ["POST", "/api/auth/logout"],
      ["POST", "/api/auth/dev-login", { email: "dev@example.com" }],
      ["POST", "/api/auth/password-login", { password: "secret" }],
    ] as const) {
      expect(await app.inject({ method, url, payload })).toMatchObject({
        statusCode: 404,
      });
    }

    await app.close();
  });

  it("registers Python auth contract rows for route inventory order 101-108", () => {
    expect(authRouteAuthRequirements).toEqual({
      "GET /api/auth/token": true,
      "GET /api/auth/config": false,
      "GET /api/auth/oidc/:providerId/start": false,
      "GET /api/auth/oidc/:providerId/callback": false,
      "GET /api/auth/link/oidc/:providerId/start": true,
      "PATCH /api/auth/me/email": true,
      "PATCH /api/auth/me/slack-id": true,
      "PATCH /api/admin/users/:id/email": true,
      "POST /api/auth/oidc/native/exchange": false,
      "GET /api/admin/oidc-clients": true,
      "POST /api/admin/oidc-clients": true,
      "PATCH /api/admin/oidc-clients/:id": true,
      "POST /api/admin/oidc-clients/:id/rotate-secret": true,
      "DELETE /api/admin/oidc-clients/:id": true,
      "GET /api/admin/oidc-providers": true,
      "GET /api/admin/oidc-providers/new": true,
      "POST /api/admin/oidc-providers": true,
      "PATCH /api/admin/oidc-providers/:providerId": true,
      "DELETE /api/admin/oidc-providers/:providerId": true,
      "GET /api/auth/status": false,
      "POST /api/auth/logout": false,
      "POST /api/auth/dev-login": false,
      "POST /api/auth/ldap-login": false,
      "GET /api/admin/auth/directory": true,
      "PUT /api/admin/auth/directory": true,
      "POST /api/auth/password-login": false,
      "GET /api/admin/auth/password-login": true,
      "PUT /api/admin/auth/password-login": true,
      "GET /api/internal/auth/password-status": true,
    });

    expect(
      fixtures.routeInventory.routes
        .filter((route) => route.order >= 101 && route.order <= 108)
        .map((route) => [route.order, route.methods[0], route.path, route.authRequired]),
    ).toEqual([
      [101, "GET", "/api/auth/token", true],
      [102, "POST", "/api/auth/google/native", false],
      [103, "GET", "/api/auth/config", false],
      [104, "GET", "/api/auth/google", false],
      [105, "GET", "/api/auth/google/callback", false],
      [106, "GET", "/api/auth/status", false],
      [107, "POST", "/api/auth/logout", false],
      [108, "POST", "/api/auth/dev-login", false],
    ]);
  });

  it("returns cookie auth token before Bearer fallback after route-owned auth succeeds", async () => {
    const resolveTokenAccess = createTokenResolver();
    const app = createApp({
      config,
      authRoutes: createAuthRouteOptions({ resolveTokenAccess }),
    });

    const cookieResponse = await app.inject({
      method: "GET",
      url: "/api/auth/token",
      headers: {
        authorization: "Bearer bearer-token",
        cookie: `${AUTH_COOKIE_NAME}=cookie-token`,
      },
    });
    const bearerResponse = await app.inject({
      method: "GET",
      url: "/api/auth/token",
      headers: { authorization: "Bearer bearer-token" },
    });

    expect(cookieResponse.json()).toEqual({ token: "cookie-token" });
    expect(bearerResponse.json()).toEqual({ token: "bearer-token" });
    expect(resolveTokenAccess).toHaveBeenCalledTimes(2);

    await app.close();
  });

  it("maps auth token resolver failures and missing token to detail responses", async () => {
    const rejected = createApp({
      config,
      authRoutes: createAuthRouteOptions({
        resolveTokenAccess: vi.fn(async () => ({
          ok: false,
          statusCode: 403,
          detail: "Forbidden auth token",
        })),
      }),
    });
    const rejectedResponse = await rejected.inject({
      method: "GET",
      url: "/api/auth/token",
    });
    expect(rejectedResponse.statusCode).toBe(403);
    expect(rejectedResponse.json()).toEqual({ detail: "Forbidden auth token" });
    await rejected.close();

    const missing = createApp({
      config,
      authRoutes: createAuthRouteOptions(),
    });
    const missingResponse = await missing.inject({
      method: "GET",
      url: "/api/auth/token",
    });
    expect(missingResponse.statusCode).toBe(401);
    expect(missingResponse.json()).toEqual({ detail: "No auth token in session" });
    await missing.close();
  });

  it("returns Tailscale status only for the permitted Serve identity", async () => {
    const jwt = createJwtHelper();
    const audit = { success: vi.fn(async () => { throw new Error("audit unavailable"); }), refusal: vi.fn(), close: vi.fn(async () => {}) };
    const app = createApp({ config, authRoutes: createAuthRouteOptions({ jwt, audit,
      configProvider: { getConfig: () => ({ ...enabledConfig, loginMode: "tailscale", devModeEnabled: false, tailscaleAllowedLogin: "owner@example.com" }) },
      userPayloadExtra: async () => ({ isAdmin: true, dashboardAccess: { restricted: false, allowedFolderIds: [] } }),
    }) });
    expect((await app.inject("/api/auth/config")).json()).toEqual({ authEnabled: true, devModeEnabled: false, passwordLoginEnabled: false, tailscaleAuthEnabled: true, oidcProviders: [] });
    expect((await app.inject({ method: "GET", url: "/api/auth/status", headers: { "tailscale-user-login": "OWNER@example.com" } })).json()).toEqual({
      authenticated: true, user: { email: "owner@example.com", name: "owner@example.com", picture: "", isAdmin: true, dashboardAccess: { restricted: false, allowedFolderIds: [] } },
    });
    expect((await app.inject({ method: "GET", url: "/api/auth/status", headers: { cookie: "soul_dashboard_auth=valid-jwt" } })).json()).toEqual({ authenticated: false, user: null });
    expect((await app.inject({ method: "GET", url: "/api/auth/token", headers: { "tailscale-user-login": "owner@example.com", cookie: "soul_dashboard_auth=valid-jwt" } })).statusCode).toBe(401);
    expect(jwt.verifyToken).not.toHaveBeenCalled();
    expect(audit.success).not.toHaveBeenCalled();
    expect(audit.refusal).not.toHaveBeenCalled();
    expect((await app.inject({ method: "POST", url: "/api/auth/password-login", payload: { password: "x" } })).statusCode).toBe(404);
    await app.close();
  });

  it("returns auth status from injected JWT verifier and keeps disabled auth permissive", async () => {
    const jwt = createJwtHelper();
    const app = createApp({
      config,
      authRoutes: createAuthRouteOptions({
        jwt,
        oidc: {
          providers: { list: async () => [{ id: "provider", name: "Example", issuer: "https://example.com", clientId: "client", enabled: true }], getCredentials: async () => null, create: vi.fn(), update: vi.fn(), delete: vi.fn() },
          identities: { login: vi.fn() }, jwt,
          admin: { currentEmail: () => null, isAdminEmail: () => false },
        },
        userPayloadExtra: (payload) => ({ dashboardAccess: payload.dashboardAccess }),
      }),
    });

    expect((await app.inject({ method: "GET", url: "/api/auth/status" })).json()).toEqual({
      authenticated: false,
      user: null,
    });
    expect((await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { cookie: `${AUTH_COOKIE_NAME}=valid-jwt` },
    })).json()).toEqual({
      authenticated: true,
      user: {
        email: "user@example.com",
        name: "User",
        picture: "https://example.com/pic.png",
        dashboardAccess: { restricted: true },
      },
    });
    expect((await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { authorization: "Bearer valid-jwt" },
    })).json()).toMatchObject({
      authenticated: true,
      user: { email: "user@example.com" },
    });
    expect((await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: {
        cookie: `${AUTH_COOKIE_NAME}=stale-cookie`,
        authorization: "Bearer valid-jwt",
      },
    })).json()).toMatchObject({
      authenticated: true,
      user: { email: "user@example.com" },
    });
    expect((await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { authorization: "Bearer opaque-service-token" },
    })).json()).toEqual({ authenticated: false, user: null });
    await app.close();

    const disabled = createApp({
      config,
      authRoutes: createAuthRouteOptions({
        configProvider: {
          getConfig: vi.fn(async () => ({ ...enabledConfig, loginMode: "none" as const })),
        },
      }),
    });
    expect((await disabled.inject({ method: "GET", url: "/api/auth/status" })).json()).toEqual({
      authenticated: true,
      user: null,
    });
    await disabled.close();
  });

  it("logs out by deleting the auth cookie even when audit storage fails", async () => {
    const audit = { success: vi.fn(async () => { throw new Error("audit unavailable"); }), refusal: vi.fn(), close: vi.fn(async () => {}) };
    const app = createApp({ config, authRoutes: createAuthRouteOptions({
      audit, resolveAuthenticatedUser: async () => ({ email: "owner@example.com" }),
    }) });

    const response = await app.inject({ method: "POST", url: "/api/auth/logout" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true });
    expect(audit.success).toHaveBeenCalledWith("auth.sign_out", "owner@example.com");
    const cookies = setCookieHeaders(response);
    expect(cookies.some((header) => header.startsWith(`${AUTH_COOKIE_NAME}=;`))).toBe(true);
    expect(cookies.find((header) => header.startsWith(`${AUTH_COOKIE_NAME}=;`))).toContain("Path=/");

    await app.close();
  });

  it("keeps dev-login gates, defaults, authorization, and auth cookie wire", async () => {
    const jwt = createJwtHelper();
    const app = createApp({
      config,
      authRoutes: createAuthRouteOptions({ jwt }),
    });

    const missingEmail = await app.inject({
      method: "POST",
      url: "/api/auth/dev-login",
      payload: {},
    });
    expect(missingEmail.statusCode).toBe(400);
    expect(missingEmail.json()).toEqual({ detail: "Email is required" });

    const success = await app.inject({
      method: "POST",
      url: "/api/auth/dev-login",
      payload: { email: "dev user@example.com" },
    });
    const picture = "https://api.dicebear.com/7.x/identicon/svg?seed=dev%20user%40example.com";
    expect(success.json()).toEqual({ success: true });
    expect(jwt.issueToken).toHaveBeenCalledWith({
      email: "dev user@example.com",
      name: "Developer",
      picture,
    });
    const successCookies = setCookieHeaders(success);
    expect(successCookies.some((header) => header.startsWith(`${AUTH_COOKIE_NAME}=jwt:dev%20user%40example.com:`))).toBe(false);
    expect(successCookies.some((header) => header.startsWith(`${AUTH_COOKIE_NAME}=jwt:dev user@example.com:`))).toBe(true);
    expect(successCookies.find((header) => header.startsWith(`${AUTH_COOKIE_NAME}=jwt:dev user@example.com:`))).toContain("Path=/");

    await app.close();

    const unavailable = createApp({
      config,
      authRoutes: createAuthRouteOptions({
        configProvider: {
          getConfig: vi.fn(async () => ({
            ...enabledConfig,
            devModeEnabled: false,
          })),
        },
      }),
    });
    const unavailableResponse = await unavailable.inject({
      method: "POST",
      url: "/api/auth/dev-login",
      payload: { email: "dev@example.com" },
    });
    expect(unavailableResponse.statusCode).toBe(403);
    expect(unavailableResponse.json()).toEqual({ detail: "Dev login not available" });
    await unavailable.close();

    const noSecret = createApp({
      config,
      authRoutes: createAuthRouteOptions({
        configProvider: {
          getConfig: vi.fn(async () => ({
            ...enabledConfig,
            jwtSecretConfigured: false,
          })),
        },
      }),
    });
    const noSecretResponse = await noSecret.inject({
      method: "POST",
      url: "/api/auth/dev-login",
      payload: { email: "dev@example.com" },
    });
    expect(noSecretResponse.statusCode).toBe(500);
    expect(noSecretResponse.json()).toEqual({ detail: "JWT_SECRET not configured" });
    await noSecret.close();
  });

  it("logs in with the install password only in password mode", async () => {
    const jwt: AuthJwtHelper = {
      issueToken: vi.fn(async (user) => `jwt:${user.email}:${user.picture}`),
      verifyToken: vi.fn(async (token) =>
        token === "jwt:owner@local:" ? { email: "owner@local", name: "Owner", picture: "" } : null),
    };
    const passwordConfig = {
      ...enabledConfig,
      loginMode: "password" as const,
      googleClientId: "",
      googleClientSecret: "",
      dashboardAdminPasswordSha256: sha256Hex("hunter2"),
    };
    const ensureLocalOwner = vi.fn(async () => undefined);
    const app = createApp({
      config,
      authRoutes: createAuthRouteOptions({
        jwt,
        ensureLocalOwner,
        configProvider: { getConfig: vi.fn(async () => passwordConfig) },
      }),
    });

    expect((await app.inject({ method: "GET", url: "/api/auth/config" })).json()).toEqual({
      authEnabled: true,
      devModeEnabled: true,
      passwordLoginEnabled: true,
      oidcProviders: [],
    });

    const wrong = await app.inject({
      method: "POST",
      url: "/api/auth/password-login",
      payload: { password: "wrong" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({ detail: "비밀번호가 맞지 않습니다", code: "invalid_password" });
    expect(ensureLocalOwner).not.toHaveBeenCalled();

    const malformed = await app.inject({
      method: "POST",
      url: "/api/auth/password-login",
      payload: { password: 42 },
    });
    expect(malformed.statusCode).toBe(400);

    const success = await app.inject({
      method: "POST",
      url: "/api/auth/password-login",
      payload: { password: "hunter2" },
    });
    expect(success.statusCode).toBe(200);
    expect(success.json()).toEqual({ success: true });
    expect(ensureLocalOwner).toHaveBeenCalledTimes(1);
    expect(jwt.issueToken).toHaveBeenCalledWith({
      email: "owner@local",
      name: "Owner",
      picture: "",
    });
    const cookie = `${AUTH_COOKIE_NAME}=jwt:owner@local:; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`;
    expect(setCookieHeaders(success)).toEqual([cookie]);

    const status = await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { cookie: cookie.split(";")[0] ?? "" },
    });
    expect(status.json()).toMatchObject({
      authenticated: true,
      user: { email: "owner@local" },
    });
    expect((await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { authorization: "Bearer valid-jwt" },
    })).json()).toEqual({ authenticated: false, user: null });

    const google = await app.inject({ method: "GET", url: "/api/auth/google" });
    expect(google.statusCode).toBe(404);
    expect((await app.inject({
      method: "GET",
      url: "/api/auth/google/callback?code=c&state=state-1",
    })).statusCode).toBe(404);
    expect((await app.inject({
      method: "POST",
      url: "/api/auth/google/native",
      payload: { id_token: "google-id-token" },
    })).statusCode).toBe(404);

    await app.close();

    const disabled = createApp({
      config,
      authRoutes: createAuthRouteOptions({
        configProvider: {
          getConfig: vi.fn(async () => ({ ...enabledConfig, loginMode: "none" as const })),
        },
      }),
    });
    expect((await disabled.inject({
      method: "POST",
      url: "/api/auth/password-login",
      payload: { password: "hunter2" },
    })).statusCode).toBe(404);
    await disabled.close();
  });
});

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

it("lets a member change and clear only their own Slack ID and returns it in status", async () => {
  let slackId: string | null = null;
  const jwt = createJwtHelper();
  const app = createApp({ config, authRoutes: createAuthRouteOptions({
    jwt, userPayloadExtra: () => ({ slackId }),
    oidc: {
      jwt, providers: { list: async () => [] } as unknown as NonNullable<ReturnType<typeof createAuthRouteOptions>["oidc"]>["providers"],
      identities: { login: vi.fn() }, admin: { currentEmail: () => "user@example.com", isAdminEmail: () => false },
      resolveUser: async () => jwt.verifyToken("valid-jwt"), resolveUserId: async () => "member",
      setSlackId: async (uid, id) => { expect(uid).toBe("member"); slackId = id; },
    },
  }) });
  const headers = { cookie: "soul_dashboard_auth=valid-jwt" };
  for (const value of [" U123456 ", "W123456", "   "]) {
    const reply = await app.inject({ method: "PATCH", url: "/api/auth/me/slack-id", headers, payload: { slackId: value, uid: "other" } });
    expect(reply.statusCode).toBe(200);
    expect((await app.inject({ url: "/api/auth/status", headers })).json().user.slackId).toBe(value.trim() || null);
  }
  expect((await app.inject({ method: "PATCH", url: "/api/auth/me/slack-id", headers, payload: { slackId: "invalid" } })).statusCode).toBe(400);
  await app.close();
});
