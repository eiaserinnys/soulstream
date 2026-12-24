import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import { registerRuntimeConfigRoutes } from "../src/admin/runtime_config_routes.js";
import { loadOrchServerEnvironment } from "../src/config.js";
import { createCentralRuntimeConfigValidator } from "../src/production.js";
import type { LiveDbSqlResolver } from "../src/runtime/live_db_sql.js";
import {
  extractCentralRuntimeSeedFromEnv,
  mergeCentralRuntimeConfigIntoOrchConfig,
} from "../src/system/runtime_config_resolver.js";
import { CENTRAL_RUNTIME_CONFIG_KEY } from "../src/system/runtime_config_schema.js";
import type { CentralRuntimeConfigValidator } from "../src/system/runtime_config_store.js";

type SettingRow = {
  setting_key: string;
  value: unknown;
  version: number;
  updated_by: string;
};

function database(
  initial: Record<string, unknown> = {},
  options: { rejectLegacyWhenPasswordEnabled?: boolean } = {},
) {
  const values = new Map<string, SettingRow>(
    Object.entries(initial).map(([key, value]) => [
      key,
      { setting_key: key, value: structuredClone(value), version: 1, updated_by: "seed" },
    ]),
  );
  const sql: any = vi.fn(async (strings: TemplateStringsArray, ...args: any[]) => {
    const text = strings.join("?");
    if (text.includes("AS people")) {
      const passwordEnabled = args[1] === true;
      const people = options.rejectLegacyWhenPasswordEnabled && passwordEnabled ? 2 : 1;
      return [{ people }];
    }
    if (text.includes("INSERT INTO system_settings")) {
      const [key, value, updatedBy] = args;
      if (values.has(key)) return [];
      const row = { setting_key: key, value: structuredClone(value), version: 1, updated_by: updatedBy };
      values.set(key, row);
      return [structuredClone(row)];
    }
    if (text.includes("UPDATE system_settings")) {
      const [value, updatedBy, key, expectedVersion] = args;
      const row = values.get(key);
      if (!row || row.version !== expectedVersion) return [];
      row.value = structuredClone(value);
      row.version += 1;
      row.updated_by = updatedBy;
      return [structuredClone(row)];
    }
    if (text.includes("FROM system_settings")) {
      if (args.length === 0) return [];
      const row = values.get(args[0]);
      return row ? [structuredClone(row)] : [];
    }
    return [];
  });
  sql.json = (value: unknown) => value;
  return { sql, values };
}

function bootstrapConfig() {
  return loadOrchServerEnvironment(
    {
      ENVIRONMENT: "production",
      HOST: "0.0.0.0",
      PORT: "5200",
      DATABASE_URL: "postgres://test@localhost/test_db",
      AUTH_BEARER_TOKEN: "auth-token",
      SOULSTREAM_PUBLIC_URL: "https://soulstream.example",
      CORS_ALLOWED_ORIGINS: "https://app.example",
      JWT_SECRET: "jwt-secret",
    },
    { deferNonBootstrapValidation: true },
  );
}

function adminApp(sql: any, validateCentralRuntimeConfig?: CentralRuntimeConfigValidator) {
  const app = Fastify();
  registerRuntimeConfigRoutes(app, {
    currentEmail: async () => "admin@example.com",
    isAdminEmail: async () => true,
    sql: async () => sql,
    validateCentralRuntimeConfig,
  });
  return app;
}

function resolverFor(sql: any): LiveDbSqlResolver {
  return { resolveSql: async () => sql, close: async () => {} };
}

describe("central runtime config save validation", () => {
  it("rejects an external-ingress-only save with 422 and its reason without changing the stored version", async () => {
    const bootstrap = bootstrapConfig();
    const seeded = extractCentralRuntimeSeedFromEnv(bootstrap);
    expect(() => mergeCentralRuntimeConfigIntoOrchConfig(bootstrap, seeded)).not.toThrow();
    const { sql } = database({ [CENTRAL_RUNTIME_CONFIG_KEY]: seeded });
    const validate = createCentralRuntimeConfigValidator(bootstrap, resolverFor(sql));
    const app = adminApp(sql, validate);
    try {
      const rejected = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/runtime-config",
        payload: {
          expectedVersion: 1,
          config: { externalIngress: { enabled: true } },
        },
      });
      expect(rejected.statusCode).toBe(422);
      expect(rejected.json()).toMatchObject({
        detail: {
          error: {
            code: "RUNTIME_CONFIG_INVALID",
            issues: [{ field: "externalIngress.nodeName", code: "required", relatedField: "externalIngress.enabled" }],
            message: expect.stringContaining("NODE_NAME is required when MCP_EXTERNAL_INGRESS_ENABLED=true"),
          },
        },
      });

      const unchanged = await app.inject({
        method: "GET",
        url: "/api/admin/settings/runtime-config",
      });
      expect(unchanged.statusCode).toBe(200);
      expect(unchanged.json()).toMatchObject({
        version: 1,
        exists: true,
        config: { externalIngress: { enabled: false, nodeName: null, bearerTokenConfigured: false } },
      });

      const accepted = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/runtime-config",
        payload: {
          expectedVersion: 1,
          config: {
            externalIngress: {
              enabled: true,
              nodeName: "sample-node",
              path: "/ingress/slack",
              source: "slack",
              displayName: "Slack ingress",
              bearerToken: "ingress-token",
            },
          },
        },
      });
      expect(accepted.statusCode).toBe(200);
      expect(accepted.json()).toMatchObject({
        version: 2,
        exists: true,
        config: {
          externalIngress: {
            enabled: true,
            nodeName: "sample-node",
            path: "/ingress/slack",
            source: "slack",
            displayName: "Slack ingress",
            bearerTokenConfigured: true,
          },
        },
      });
    } finally {
      await app.close();
    }
  });

  it("rejects enabling legacy service access when the startup preflight refuses the candidate password", async () => {
    const bootstrap = bootstrapConfig();
    const seeded = extractCentralRuntimeSeedFromEnv(bootstrap);
    expect(seeded.authBoundary.dashboardAdminPassword).toBe("");
    const { sql } = database(
      { [CENTRAL_RUNTIME_CONFIG_KEY]: seeded },
      { rejectLegacyWhenPasswordEnabled: true },
    );
    const validate = createCentralRuntimeConfigValidator(bootstrap, resolverFor(sql));
    const app = adminApp(sql, validate);
    try {
      const response = await app.inject({
        method: "PUT",
        url: "/api/admin/settings/runtime-config",
        payload: {
          expectedVersion: 1,
          config: {
            authBoundary: {
              legacyServiceAccess: "on",
              dashboardAdminPassword: "candidate-password",
            },
          },
        },
      });
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({
        detail: {
          error: {
            code: "RUNTIME_CONFIG_INVALID",
            message: expect.stringContaining("LEGACY_SERVICE_ACCESS=on is unsafe with 2 active users"),
          },
        },
      });
      const stored = await app.inject({
        method: "GET",
        url: "/api/admin/settings/runtime-config",
      });
      expect(stored.json()).toMatchObject({
        version: 1,
        config: {
          authBoundary: {
            legacyServiceAccess: "off",
            dashboardAdminPasswordConfigured: false,
          },
        },
      });
    } finally {
      await app.close();
    }
  });
});

it("returns format issues and preserves the version on validation infrastructure failure", async () => {
  const bootstrap = bootstrapConfig();
  const { sql, values } = database({ [CENTRAL_RUNTIME_CONFIG_KEY]: extractCentralRuntimeSeedFromEnv(bootstrap) });
  const app = adminApp(sql, createCentralRuntimeConfigValidator(bootstrap, {
    ...resolverFor(sql), resolveSql: async () => { throw new Error("offline"); },
  }));
  try {
    const put = (config: object) => app.inject({ method: "PUT", url: "/api/admin/settings/runtime-config", payload: { expectedVersion: 1, config } });
    const invalid = await put({ atom: { enabled: 1 } });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json().detail.error.issues).toContainEqual({ field: "atom.enabled", code: "format" });
    expect((await put({ authBoundary: { legacyServiceAccess: "on" } })).statusCode).toBe(503);
    expect(values.get(CENTRAL_RUNTIME_CONFIG_KEY)?.version).toBe(1);
  } finally {
    await app.close();
  }
});
