import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  AUTH_COOKIE_NAME,
  createLiveConfigRouteProviders,
  LiveConfigProviderError,
  type LiveConfigProviderBoundary,
} from "../src/index.js";
import type { Sql } from "../src/mcp_central/store_types.js";

describe("live config route provider adapters", () => {
  it("keeps Tailscale available alongside password login", async () => {
    const providers = createLiveConfigRouteProviders(createConfigProvider({
      dashboard_admin_password: "hunter2",
      jwt_secret: "secret", environment: "production", tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.com",
    }));
    const config = await providers.authRoutes.configProvider.getConfig();
    expect(config.loginMethods).toEqual(expect.arrayContaining(["password", "tailscale"]));
    expect(config.tailscaleAllowedLogin).toBe("owner@example.com");
  });
  it("maps dashboard authentication settings into auth route config", async () => {
    const configProvider = createConfigProvider({
      jwt_secret: "jwt-secret",
      environment: "Development",
    });

    const providers = createLiveConfigRouteProviders(configProvider);

    await expect(providers.authRoutes.configProvider.getConfig()).resolves.toEqual({
      loginMode: "none",
      devModeEnabled: true,
      dashboardAdminPasswordSha256: "",
      jwtSecretConfigured: true,
      cookieName: AUTH_COOKIE_NAME,
    });
    expect(configProvider.requireConfig).toHaveBeenCalledWith("jwt_secret");
    expect(configProvider.requireConfig).toHaveBeenCalledWith("environment");
  });

  it("preserves authentication and environment semantics", async () => {
    const devProviders = createLiveConfigRouteProviders(
      createConfigProvider({
        jwt_secret: "",
        environment: "dev",
      }),
    );
    const prodProviders = createLiveConfigRouteProviders(
      createConfigProvider({
        jwt_secret: "jwt-secret",
        environment: "production",
      }),
    );

    await expect(devProviders.authRoutes.configProvider.getConfig()).resolves.toMatchObject({
      loginMode: "none",
      devModeEnabled: true,
      jwtSecretConfigured: false,
    });
    await expect(prodProviders.authRoutes.configProvider.getConfig()).resolves.toMatchObject({
      loginMode: "none",
      devModeEnabled: false,
      jwtSecretConfigured: true,
    });
  });

  it("selects password login from an install password", async () => {
    const passwordProviders = createLiveConfigRouteProviders(
      createConfigProvider({
        jwt_secret: "jwt-secret",
        dashboard_admin_password: "hunter2",
        environment: "production",
        atom_enabled: false,
      }),
    );
    const passwordConfig = await passwordProviders.authRoutes.configProvider.getConfig();
    expect(passwordConfig).toMatchObject({ loginMode: "password", jwtSecretConfigured: true });
    expect(passwordConfig.dashboardAdminPasswordSha256).toBe(
      createHash("sha256").update("hunter2", "utf8").digest("hex"),
    );
    await expect(passwordProviders.publicStatusRoutes.configProvider.getConfig()).resolves.toEqual({
      nodeName: null,
      authEnabled: true,
      atomEnabled: false,
      atomPublicUrl: null,
    });

    const bothProviders = createLiveConfigRouteProviders(
      createConfigProvider({
        jwt_secret: "jwt-secret",
        dashboard_admin_password: "hunter2",
        environment: "production",
        atom_enabled: true,
      }),
    );
    await expect(bothProviders.authRoutes.configProvider.getConfig()).resolves.toMatchObject({
      loginMode: "password",
    });
  });

  it("fails with typed errors when required auth config is missing or wrong type", async () => {
    const missing = createLiveConfigRouteProviders(
      createConfigProvider({
        environment: "production",
      }),
    );
    await expect(missing.authRoutes.configProvider.getConfig()).rejects.toMatchObject({
      name: "LiveConfigProviderError",
      failures: [
        {
          owner: "auth",
          path: "authRoutes.configProvider",
          key: "jwt_secret",
          reason: "missing",
        },
      ],
    });

    const wrongType = createLiveConfigRouteProviders(
      createConfigProvider({
        jwt_secret: "jwt-secret",
        environment: 42,
      }),
    );
    await expect(
      wrongType.authRoutes.configProvider.getConfig(),
    ).rejects.toMatchObject({
      failures: [
        {
          owner: "auth",
          path: "authRoutes.configProvider",
          key: "environment",
          reason: "invalid_type",
        },
      ],
    });
  });

  it("maps Python public status settings from explicit config dependency", async () => {
    const configProvider = createConfigProvider({
      node_name: "orch-live",
      atom_enabled: true,
    });

    const providers = createLiveConfigRouteProviders(configProvider, async () => true);

    await expect(providers.publicStatusRoutes.configProvider.getConfig()).resolves.toEqual({
      nodeName: "orch-live",
      authEnabled: true,
      atomEnabled: true,
      atomPublicUrl: null,
    });
    expect(configProvider.requireConfig).toHaveBeenCalledWith("atom_enabled");
  });

  it("reports authentication disabled without login methods or providers", async () => {
    const providers = createLiveConfigRouteProviders(
      createConfigProvider({
        node_name: null,
        atom_enabled: false,
      }),
    );

    await expect(providers.publicStatusRoutes.configProvider.getConfig()).resolves.toEqual({
      nodeName: null,
      authEnabled: false,
      atomEnabled: false,
      atomPublicUrl: null,
    });
  });

  it("maps enabled Python Atom settings without inventing key names", async () => {
    const configProvider = createConfigProvider({
      atom_enabled: true,
      atom_server_url: "https://atom.example.test/",
      atom_root_node_id: "root-node",
    });

    const sql = (async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const text = parts.join("?");
      if (text.includes("FROM mcp_servers")) return [{
        id: "atom", name: "atom", type: "streamable_http",
        config: { url: "https://atom.example.test/mcp", headers: { "x-api-key": "{{secret:atom-key}}" } },
        node_scope: ["local"], node_overrides: {}, icon: null, version: 1,
      }];
      if (text.includes("FROM mcp_secrets")) {
        const requestedNames = Array.isArray(values[0]) ? values[0] : [values[0]];
        return requestedNames.includes("atom-key") ? [{ name: "atom-key", value: "secret" }] : [];
      }
      throw new Error(`unexpected SQL: ${text} ${String(values[0])}`);
    }) as unknown as Sql;
    const providers = createLiveConfigRouteProviders(configProvider, async () => false, {
      resolveSql: async () => sql, close: async () => {},
    });

    await expect(providers.atomRoutes.configProvider.getConfig()).resolves.toEqual({
      atomEnabled: true,
      atomServerUrl: "https://atom.example.test/",
      atomApiKey: "secret",
      atomRootNodeId: "root-node",
    });
    expect(configProvider.requireConfig).toHaveBeenCalledWith("atom_enabled");
    expect(configProvider.requireConfig).toHaveBeenCalledWith("atom_server_url");
    expect(configProvider.requireConfig).not.toHaveBeenCalledWith("atom_api_key");
  });

  it("preserves the Python disabled Atom contract without requiring URL or API key", async () => {
    const providers = createLiveConfigRouteProviders(
      createConfigProvider({
        atom_enabled: false,
      }),
    );

    await expect(providers.atomRoutes.configProvider.getConfig()).resolves.toEqual({
      atomEnabled: false,
      atomServerUrl: "",
      atomApiKey: "",
      atomRootNodeId: null,
    });
  });

  it("fails with typed errors when required public status config is missing", async () => {
    const providers = createLiveConfigRouteProviders(
      createConfigProvider({
        node_name: "test",
      }),
    );

    await expect(
      providers.publicStatusRoutes.configProvider.getConfig(),
    ).rejects.toMatchObject({
      name: "LiveConfigProviderError",
      failures: [
        {
          owner: "public.status",
          path: "publicStatusRoutes.configProvider",
          key: "atom_enabled",
          reason: "missing",
        },
      ],
    });
  });

  it("fails with typed errors when required Atom config has the wrong type", async () => {
    const providers = createLiveConfigRouteProviders(
      createConfigProvider({
        atom_enabled: true,
        atom_server_url: 42,
      }),
    );

    await expect(providers.atomRoutes.configProvider.getConfig()).rejects.toBeInstanceOf(
      LiveConfigProviderError,
    );
    await expect(
      providers.atomRoutes.configProvider.getConfig(),
    ).rejects.toMatchObject({
      failures: [
        {
          owner: "atom",
          path: "atomRoutes.configProvider",
          key: "atom_server_url",
          reason: "invalid_type",
        },
      ],
    });
  });
});

function createConfigProvider(
  config: Readonly<Record<string, unknown>>,
): LiveConfigProviderBoundary {
  return {
    getConfig: vi.fn(async () => config),
    requireConfig: vi.fn(async (key: string) => config[key]),
  };
}
