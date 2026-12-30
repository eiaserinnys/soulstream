import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  createApp,
  createEnvironmentConfigProvider,
  loadOrchServerEnvironment,
  parseOrchServerConfig,
  toOrchServerTsConfig,
} from "../src/index.js";

it("requires an explicit legacy service token access mode", () => {
  const env = minimalEnvironment();
  delete env.LEGACY_SERVICE_ACCESS;
  expect(() => loadOrchServerEnvironment(env)).toThrow("LEGACY_SERVICE_ACCESS");
  for (const value of ["maybe", "ON", "", " on "]) {
    expect(() => loadOrchServerEnvironment({ ...env, LEGACY_SERVICE_ACCESS: value })).toThrow("LEGACY_SERVICE_ACCESS");
  }
  for (const value of ["on", "off"]) {
    expect(loadOrchServerEnvironment({ ...env, LEGACY_SERVICE_ACCESS: value }).legacy_service_access).toBe(value);
  }
});

it("keeps system access optional and separate from worker access", () => {
  const env = minimalEnvironment();
  expect(loadOrchServerEnvironment(env).system_bearer_token).toBe("");
  expect(() => loadOrchServerEnvironment({ ...env, AUTH_BEARER_TOKEN: "same", SYSTEM_BEARER_TOKEN: "same" })).toThrow("SYSTEM_BEARER_TOKEN");
});

const explicitTestConfig = {
  environment: "test",
  databaseUrl: "postgres://soulstream_test@localhost/soulstream_test",
  authBearerToken: "test-token",
};

it("reads PERSISTENT_SESSION_BOOTSTRAP as an off-by-default boolean", () => {
  expect(loadOrchServerEnvironment(minimalEnvironment()).persistent_session_bootstrap).toBe(false);
  expect(loadOrchServerEnvironment({
    ...minimalEnvironment(), PERSISTENT_SESSION_BOOTSTRAP: "",
  }).persistent_session_bootstrap).toBe(false);
  expect(loadOrchServerEnvironment({
    ...minimalEnvironment(), PERSISTENT_SESSION_BOOTSTRAP: "true",
  }).persistent_session_bootstrap).toBe(true);
  expect(() => loadOrchServerEnvironment({
    ...minimalEnvironment(), PERSISTENT_SESSION_BOOTSTRAP: "sometimes",
  })).toThrow(/PERSISTENT_SESSION_BOOTSTRAP/);
});

it("validates Tailscale identity and loopback only when that mode wins", () => {
  const base = { ...minimalEnvironment(), TAILSCALE_AUTH_ENABLED: "true", TAILSCALE_ALLOWED_LOGIN: " Owner@Example.com " };
  expect(loadOrchServerEnvironment(base)).toMatchObject({ tailscale_auth_enabled: true, tailscale_allowed_login: "owner@example.com" });
  expect(() => loadOrchServerEnvironment({ ...base, TAILSCALE_ALLOWED_LOGIN: "" })).toThrow(/TAILSCALE_ALLOWED_LOGIN/);
  expect(() => loadOrchServerEnvironment({ ...base, TAILSCALE_ALLOWED_LOGIN: "a b" })).toThrow(/TAILSCALE_ALLOWED_LOGIN/);
  expect(() => loadOrchServerEnvironment({ ...base, HOST: "0.0.0.0" })).toThrow(/HOST/);
  expect(loadOrchServerEnvironment({ ...base, HOST: "::1" }).host).toBe("::1");
});

describe("orch-server-ts config scaffold", () => {
  it("ignores retired dashboard Google settings", () => {
    const legacy = { ...minimalEnvironment(), ENVIRONMENT: "test", GOOGLE_CLIENT_ID: "retired", GOOGLE_CLIENT_SECRET: "retired", GOOGLE_CALLBACK_URL: "https://example.test", GOOGLE_IOS_CLIENT_ID: "retired" };
    expect(loadOrchServerEnvironment(legacy)).toEqual(loadOrchServerEnvironment(minimalEnvironment()));
  });
  it("accepts explicit test config without reading production env", () => {
    expect(parseOrchServerConfig(explicitTestConfig)).toEqual({
      ...explicitTestConfig,
      trustProxy: "loopback",
    });
  });

  it("fails fast when a required config value is missing", () => {
    expect(() => parseOrchServerConfig({ ...explicitTestConfig, databaseUrl: "" })).toThrow(
      /databaseUrl/,
    );
  });

  it("maps the supported environment surface", async () => {
    const config = loadOrchServerEnvironment({
      NODE_NAME: "orch-primary",
      DEFAULT_EXECUTION_NODE_ID: "node-k",
      SOULSTREAM_PUBLIC_URL: "https://dashboard.example.test",
      HOST: "127.0.0.1",
      PORT: "5300",
      DATABASE_URL: "postgres://orch@localhost/orch",
      DASHBOARD_DIR: "/srv/dashboard",
      ATOM_ENABLED: "yes",
      ATOM_SERVER_URL: "https://atom.example.com",
      ATOM_ROOT_NODE_ID: "root-node",
      AUTH_BEARER_TOKEN: "bearer-token",
      CORS_ALLOWED_ORIGINS: "https://one.example, https://two.example",
      ALLOWED_EMAIL: "user@example.com",
      JWT_SECRET: "jwt-secret",
      DASHBOARD_ADMIN_PASSWORD: "install-password",
      LEGACY_SERVICE_ACCESS: "off",
      SYSTEM_BEARER_TOKEN: "system",
      ENVIRONMENT: "production",
      DEFAULT_PAS_AGENT_ID: "claude-default",
      CLAUDE_OAUTH_CLIENT_ID: "claude-client",
      CLAUDE_OAUTH_CALLBACK_URL: "https://example.com/claude/callback",
      TURN_SUMMARY_OPENAI_KEY: "turn-summary-key",
      USAGE_SUMMARY_SHARED_ACCOUNTS:
        "claude:node-k-wsl,node-m;codex:node-k,node-k-wsl,node-m",
      SOUL_RUNNER_PROCESS_ENABLED: "true",
      SOUL_RUNNER_LEASE_TIMEOUT_MS: "120000",
    });

    expect(config).toEqual({
      mcp_external_ingress_enabled: false, mcp_external_ingress_path: undefined,
      mcp_external_ingress_source: undefined, mcp_external_ingress_display_name: undefined,
      mcp_external_ingress_bearer_token: undefined, mcp_external_events_state_file: undefined,
      mcp_allowed_hosts: ["localhost", "127.0.0.1"],
      node_name: "orch-primary",
      default_execution_node_id: "node-k",
      default_pas_agent_id: "claude-default", persistent_session_bootstrap: false,
      host: "127.0.0.1",
      port: 5300,
      trusted_proxy: "loopback",
      database_url: "postgres://orch@localhost/orch",
      dashboard_dir: "/srv/dashboard",
      agent_characters_dir: null,
      soulstream_public_url: "https://dashboard.example.test",
      atom_enabled: true,
      atom_server_url: "https://atom.example.com",
      atom_root_node_id: "root-node",
      skill_catalog_node_id: "",
      domain_catalog_node_id: "",
      legacy_service_access: "off",
      system_bearer_token: "system",
      auth_bearer_token: "bearer-token",
      cors_allowed_origins: ["https://one.example", "https://two.example"],
      allowed_email: "user@example.com",
      jwt_secret: "jwt-secret",
      dashboard_admin_password: "install-password",
      environment: "production",
      claude_oauth_client_id: "claude-client",
      claude_oauth_callback_url: "https://example.com/claude/callback",
      codex_cli_path: null,
      antigravity_cli_path: null,
      portable_node_releases_dir: null,
      typesafe_api_key: "",
      turn_summary_openai_key: "turn-summary-key",
      usage_summary_poll_interval_seconds: 300,
      usage_summary_shared_accounts: [
        {
          provider: "claude",
          nodeIds: ["node-k-wsl", "node-m"],
        },
        {
          provider: "codex",
          nodeIds: ["node-k", "node-k-wsl", "node-m"],
        },
      ],
      soul_runner_process_enabled: true,
      soul_runner_lease_timeout_ms: 120_000,
    });

    expect(toOrchServerTsConfig(config)).toEqual({
      environment: "production",
      databaseUrl: "postgres://orch@localhost/orch",
      legacyServiceAccess: "off",
      systemBearerToken: "system",
      authBearerToken: "bearer-token",
      trustProxy: "loopback",
    });
    const provider = createEnvironmentConfigProvider(config);
    await expect(provider.requireConfig("databaseUrl")).resolves.toBe(
      "postgres://orch@localhost/orch",
    );
    await expect(provider.requireConfig("database_url")).resolves.toBe(
      "postgres://orch@localhost/orch",
    );
    await expect(provider.requireConfig("missing_key")).rejects.toThrow(/missing_key/);
  });

  it("ignores legacy board R2 environment credentials", () => {
    const env = { ...minimalEnvironment(), HOST: "127.0.0.1", R2_BOARD_ASSETS_SECRET_ACCESS_KEY: "legacy-secret" };
    const config = loadOrchServerEnvironment(env);
    expect(JSON.stringify(config)).not.toContain("legacy-secret");
    expect(Object.keys(config).some(key => key.startsWith("r2_board_assets_"))).toBe(false);
  });

  it("preserves Python defaults while giving the TS listener port 5200", () => {
    expect(loadOrchServerEnvironment(minimalEnvironment())).toMatchObject({
      node_name: null,
      default_execution_node_id: null,
      default_pas_agent_id: null, persistent_session_bootstrap: false,
      port: 5200,
      trusted_proxy: "loopback",
      dashboard_dir: "",
      atom_enabled: false,
      atom_root_node_id: null,
      domain_catalog_node_id: "",
      legacy_service_access: "off",
      system_bearer_token: "",
      auth_bearer_token: "",
      cors_allowed_origins: [],
      jwt_secret: "",
      dashboard_admin_password: "",
      turn_summary_openai_key: "",
      usage_summary_poll_interval_seconds: 300,
      usage_summary_shared_accounts: [],
      soul_runner_process_enabled: false,
      soul_runner_lease_timeout_ms: 1_800_000,
    });
  });

  it("keeps Claude OAuth optional for a clean install", () => {
    const env = minimalEnvironment();
    delete env.CLAUDE_OAUTH_CLIENT_ID;
    delete env.CLAUDE_OAUTH_CALLBACK_URL;

    const config = loadOrchServerEnvironment(env);
    expect(config.claude_oauth_client_id).toBe("");
    expect(config.claude_oauth_callback_url).toBe("");
  });

  it("requires JWT_SECRET exactly when the install password enables login", () => {
    expect(() => loadOrchServerEnvironment({
      ...minimalEnvironment(),
      DASHBOARD_ADMIN_PASSWORD: "hunter2",
    })).toThrow(/JWT_SECRET/);

    expect(loadOrchServerEnvironment({
      ...minimalEnvironment(),
      DASHBOARD_ADMIN_PASSWORD: "hunter2",
      JWT_SECRET: "jwt-secret",
    }).dashboard_admin_password).toBe("hunter2");

  });

  it("reads an optional default PAS agent id", () => {
    expect(loadOrchServerEnvironment(minimalEnvironment()).default_pas_agent_id).toBeNull();
    expect(loadOrchServerEnvironment({
      ...minimalEnvironment(),
      DEFAULT_PAS_AGENT_ID: " claude-default ",
    }).default_pas_agent_id).toBe("claude-default");
    expect(loadOrchServerEnvironment({
      ...minimalEnvironment(),
      DEFAULT_PAS_AGENT_ID: "  ",
    }).default_pas_agent_id).toBeNull();
  });

  it("separates the default execution node from the external ingress node label", () => {
    expect(loadOrchServerEnvironment(minimalEnvironment()).default_execution_node_id).toBeNull();
    expect(loadOrchServerEnvironment({
      ...minimalEnvironment(),
      DEFAULT_EXECUTION_NODE_ID: " worker-node ",
    }).default_execution_node_id).toBe("worker-node");
    expect(loadOrchServerEnvironment({
      ...minimalEnvironment(),
      DEFAULT_EXECUTION_NODE_ID: "  ",
    }).default_execution_node_id).toBeNull();
    const config = loadOrchServerEnvironment({
      ...minimalEnvironment(),
      NODE_NAME: "central-mcp",
      DEFAULT_EXECUTION_NODE_ID: "worker-node",
    });
    expect(config.node_name).toBe("central-mcp");
    expect(config.default_execution_node_id).toBe("worker-node");
  });

  it("accepts a positive usage summary polling interval override", () => {
    expect(loadOrchServerEnvironment({
      ...minimalEnvironment(),
      USAGE_SUMMARY_POLL_INTERVAL_SECONDS: "120",
    }).usage_summary_poll_interval_seconds).toBe(120);
    expect(() => loadOrchServerEnvironment({
      ...minimalEnvironment(),
      USAGE_SUMMARY_POLL_INTERVAL_SECONDS: "0",
    })).toThrow(/USAGE_SUMMARY_POLL_INTERVAL_SECONDS/);
  });

  it.each([
    "openai:node-a,node-b",
    "claude:node-a",
    "claude:node-a,,node-b",
    "claude:node-a,node-b;claude:node-b,node-c",
  ])("rejects malformed shared usage account groups: %s", (value) => {
    expect(() => loadOrchServerEnvironment({
      ...minimalEnvironment(),
      USAGE_SUMMARY_SHARED_ACCOUNTS: value,
    })).toThrow(/USAGE_SUMMARY_SHARED_ACCOUNTS/);
  });

  it("configures runner process mode and disconnect grace", () => {
    expect(loadOrchServerEnvironment({
      ...minimalEnvironment(),
      SOUL_RUNNER_PROCESS_ENABLED: "true",
      SOUL_RUNNER_LEASE_TIMEOUT_MS: "90000",
    })).toMatchObject({
      soul_runner_process_enabled: true,
      soul_runner_lease_timeout_ms: 90_000,
    });
    expect(() => loadOrchServerEnvironment({
      ...minimalEnvironment(),
      SOUL_RUNNER_LEASE_TIMEOUT_MS: "0",
    })).toThrow(/SOUL_RUNNER_LEASE_TIMEOUT_MS/);
  });

  it.each([
    "HOST",
    "DATABASE_URL",
    "SOULSTREAM_PUBLIC_URL",
    "ENVIRONMENT",
  ])("fails at startup when required env %s is missing", (key) => {
    const env = minimalEnvironment();
    delete env[key];
    expect(() => loadOrchServerEnvironment(env)).toThrow(new RegExp(key));
  });

  it("rejects malformed supported structured and boolean env values explicitly", () => {
    expect(() => loadOrchServerEnvironment({
      ...minimalEnvironment(),
      ATOM_ENABLED: "sometimes",
    })).toThrow(/ATOM_ENABLED/);
    expect(() => loadOrchServerEnvironment({
      ...minimalEnvironment(),
      CORS_ALLOWED_ORIGINS: '["https://ok.example", 3]',
    })).toThrow(/CORS_ALLOWED_ORIGINS/);
  });

  it("preserves the Python production CORS startup guard", () => {
    expect(() => loadOrchServerEnvironment({
      ...minimalEnvironment(),
      ENVIRONMENT: "production",
    })).toThrow(/CORS_ALLOWED_ORIGINS/);
  });

  it("maps the optional Typesafe key independently of Codex and turn summaries", () => {
    const config = loadOrchServerEnvironment({
      ...minimalEnvironment(),
      CODEX_CLI_PATH: "/configured/codex",
      TYPESAFE_API_KEY: "typesafe-key",
      SKILL_CATALOG_NODE_ID: "skill-catalog-node",
      DOMAIN_CATALOG_NODE_ID: "domain-catalog-node",
    });

    expect(config.codex_cli_path).toBe("/configured/codex");
    expect(config.typesafe_api_key).toBe("typesafe-key");
    expect(config.skill_catalog_node_id).toBe("skill-catalog-node");
    expect(config.domain_catalog_node_id).toBe("domain-catalog-node");
    expect(config.turn_summary_openai_key).toBe("");
  });

  it("requires a production bearer while preserving explicit development unauthenticated mode", () => {
    expect(() => loadOrchServerEnvironment({
      ...minimalEnvironment(),
      ENVIRONMENT: "production",
      CORS_ALLOWED_ORIGINS: "https://dashboard.example",
    })).toThrow(/AUTH_BEARER_TOKEN/);

    expect(loadOrchServerEnvironment({
      ...minimalEnvironment(),
      ENVIRONMENT: "development",
    }).auth_bearer_token).toBe("");

    expect(loadOrchServerEnvironment({
      ...minimalEnvironment(),
      ENVIRONMENT: "production",
      CORS_ALLOWED_ORIGINS: "https://dashboard.example",
      AUTH_BEARER_TOKEN: "service-token",
    }).auth_bearer_token).toBe("service-token");
  });

  it("keeps the checked-in environment reference to bootstrap keys and first-connection values", () => {
    const text = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
    const entries = text
      .split(/\r?\n/)
      .map((line) => /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null);

    expect(entries.map((match) => match[1]).sort()).toEqual([
      "HOST",
      "PORT",
      "DATABASE_URL",
      "ENVIRONMENT",
      "AUTH_BEARER_TOKEN",
      "MIGRATION_DATABASE_URL",
      "SOULSTREAM_PUBLIC_URL",
      "CORS_ALLOWED_ORIGINS",
      "JWT_SECRET",
      "DASHBOARD_ADMIN_PASSWORD",
      "SYSTEM_BEARER_TOKEN",
      "DEFAULT_EXECUTION_NODE_ID",
      "DASHBOARD_DIR",
    ].sort());
    expect(entries.every((match) => match[2] === "")).toBe(true);
    expect(text).toMatch(/first connection/i);
    expect(text).toMatch(/runtime settings/i);
  });

  it("applies allowed-origin and preflight CORS semantics at the app boundary", async () => {
    const app = createApp({
      config: parseOrchServerConfig(explicitTestConfig),
      corsAllowedOrigins: ["https://dashboard.example"],
    });
    app.get("/cors-check", async () => ({ ok: true }));

    const allowed = await app.inject({
      method: "GET",
      url: "/cors-check",
      headers: { origin: "https://dashboard.example" },
    });
    expect(allowed.headers["access-control-allow-origin"]).toBe(
      "https://dashboard.example",
    );
    expect(allowed.headers["access-control-allow-credentials"]).toBe("true");

    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/cors-check",
      headers: {
        origin: "https://dashboard.example",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization, content-type",
      },
    });
    expect(preflight.statusCode).toBe(200);
    expect(preflight.headers["access-control-allow-methods"]).toContain("GET");
    expect(preflight.headers["access-control-allow-headers"]).toBe(
      "authorization, content-type",
    );

    const denied = await app.inject({
      method: "OPTIONS",
      url: "/cors-check",
      headers: { origin: "https://denied.example" },
    });
    expect(denied.statusCode).toBe(400);

    await app.close();
  });

  it("creates a local-only Fastify app skeleton with an explicit health route", async () => {
    const app = createApp({
      config: parseOrchServerConfig(explicitTestConfig),
      exposeLocalHealthRoute: true,
    });

    const response = await app.inject({ method: "GET", url: "/__orch_server_ts/health" });

    expect(app.initialConfig.forceCloseConnections).toBe(true);
    expect(app.server.requestTimeout).toBe(300_000);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true,
      package: "@soulstream/orch-server-ts",
      environment: "test",
      routeOwnersArtifactOnly: true,
    });

    await app.close();
  });
});

function minimalEnvironment(): Record<string, string> {
  return {
    SOULSTREAM_PUBLIC_URL: "https://dashboard.example.test",
    HOST: "127.0.0.1",
    DATABASE_URL: "postgres://orch@localhost/orch",
    LEGACY_SERVICE_ACCESS: "off",
    ENVIRONMENT: "test",
    CLAUDE_OAUTH_CLIENT_ID: "claude-client",
    CLAUDE_OAUTH_CALLBACK_URL: "https://example.com/claude/callback",
  };
}

it("keeps the workstation pool default unless a positive connection limit is configured", () => {
  const env = minimalEnvironment();
  const limit = (value: string) =>
    loadOrchServerEnvironment({ ...env, POSTGRES_MAX_CONNECTIONS: value }).postgres_max_connections;
  expect(limit("")).toBeUndefined();
  expect(limit("7")).toBe(7);
  expect(() => limit("0")).toThrow("POSTGRES_MAX_CONNECTIONS");
});
