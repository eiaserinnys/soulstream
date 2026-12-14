import { describe, expect, it, vi } from "vitest";

import {
  AUTH_COOKIE_NAME,
  createApp,
  createLiveAuthJwtHelper,
  createLiveAuthTokenResolver,
} from "../src/index.js";
import { configWith, createTestOrchConfig } from "./orch_test_config.js";

describe("auth routes with live providers", () => {
  const config = createTestOrchConfig({ authBearerToken: "service-token" });

  it("serves auth status, dev-login, and token handoff through live JWT/token providers", async () => {
    const liveConfig = configWith({
      jwt_secret: "jwt-secret",
      dashboard_admin_password: "password",
      auth_bearer_token: "service-token",
      environment: "production",
      allowed_email: "dev@example.com",
    });
    const jwt = createLiveAuthJwtHelper({
      configProvider: liveConfig,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    const authConfig = {
      loginMode: "password" as const,
      devModeEnabled: true,
      dashboardAdminPasswordSha256: "",
      googleClientId: "google-client",
      googleClientSecret: "google-secret",
      callbackUrl: "/api/auth/google/callback",
      jwtSecretConfigured: true,
      cookieName: AUTH_COOKIE_NAME,
    };
    const app = createApp({
      config,
      authRoutes: {
        configProvider: { getConfig: async () => authConfig },
        httpClient: { post: vi.fn(), get: vi.fn() },
        jwt,
        resolveTokenAccess: createLiveAuthTokenResolver({ nodeCredentials: null, configProvider: liveConfig, jwt }),
        authorizeUser: async user => user.email === "dev@example.com" ? null : "no_user",
      },
    });

    const login = await app.inject({
      method: "POST",
      url: "/api/auth/dev-login",
      payload: { email: "dev@example.com", name: "Dev" },
    });
    const cookie = String(login.headers["set-cookie"]);
    const token = cookie.match(new RegExp(`${AUTH_COOKIE_NAME}=([^;]+)`))?.[1];
    expect(token).toBeTruthy();

    expect((await app.inject({ method: "GET", url: "/api/auth/status", headers: { cookie } })).json()).toMatchObject({
      authenticated: true,
      user: { email: "dev@example.com", name: "Dev" },
    });
    expect((await app.inject({ method: "GET", url: "/api/auth/token", headers: { cookie } })).json()).toEqual({
      token,
    });
    expect((await app.inject({
      method: "GET",
      url: "/api/auth/token",
      headers: { authorization: "Bearer service-token" },
    })).json()).toEqual({ token: "service-token" });

    const denied = await app.inject({
      method: "POST",
      url: "/api/auth/dev-login",
      payload: { email: "other@example.com" },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ detail: "no_user" });

    await app.close();
  });
});

