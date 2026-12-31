import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AUTH_COOKIE_NAME,
  createEnvironmentConfigProvider,
  createLiveAuthJwtHelper,
  createLiveProductionApplication,
  createProductionOrchestrator,
  loadOrchServerEnvironment,
} from "../src/index.js";
import type {
  LiveDbSqlResolver,
  LivePostgresSql,
} from "../src/runtime/live_db_sql.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";
import { extractCentralRuntimeSeedFromEnv } from "../src/system/runtime_config_resolver.js";
import { HandoverGate } from "../src/runtime/handover_gate.js";

const catalog = sampleModelCatalogStore();

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    ),
  );
});

describe("production orchestrator entrypoint", () => {
  it("assembles the complete live provider bundle without contacting external services", async () => {
    const config = loadOrchServerEnvironment(minimalEnvironment());
    const shutdownStages: string[] = [];
    const databaseSchema = {
      migration_id: "088_test_schema",
      checksum: "test-schema-checksum",
      ordinal: 88,
    };
    const unexpectedSqlStatements: string[] = [];
    const nodeCredentialQueries: string[] = [];
    const centralRuntimeRows: Array<{ value: unknown; version: number }> = [];
    const sqlTransactions: Promise<unknown>[] = [];
    const schemaQuery = vi.fn(async (strings: TemplateStringsArray, ...args: unknown[]) => {
      const statement = strings.join(" ");
      if (statement.includes("FROM schema_migrations")) return [databaseSchema];
      if (statement.includes("UPDATE oauth_entities") || statement.includes("DELETE FROM oauth_entities")) return [];
      if (statement.includes("FROM oidc_providers")) return [];
      if (statement === "SELECT config FROM ldap_config") return [];
      if (statement.includes("FROM node_credentials")) {
        nodeCredentialQueries.push(statement);
        return [];
      }
      if (statement.includes("FROM role_entries") || statement.includes("SELECT id,parent_folder_id, kind, home_user_id FROM folders")) return [];
      if (statement.includes("FROM users")) {
        return [{
          email: "dashboard@example.com",
          is_admin: true,
          id: "00000000-0000-4000-8000-000000000001",
          created_at: new Date("2026-07-10T00:00:00.000Z"),
        }];
      }
      if (statement.includes("FROM system_settings") && args[0] === "model_catalog") return [{ value: catalog.snapshot(), version: 1 }];
      if (statement.includes("FROM system_settings") && args[0] === "persistent_defaults") return [];
      if (statement.includes("FROM system_settings") && args[0] === "audit_retention_days") return [];
      if (
        statement.includes("expire_audit_entries_partitions") ||
        statement.includes("DELETE FROM summary_invocations") ||
        statement.includes("set_config('lock_timeout'") ||
        statement.includes("ensure_audit_entries_partition") ||
        statement.includes("INSERT INTO audit_entries")
      ) return [];
      if (statement.includes("INSERT INTO system_settings") && args[0] === "central_runtime_config") {
        if (centralRuntimeRows.length > 0) return [];
        const row = { value: args[1], version: 1 };
        centralRuntimeRows.push(row);
        return [row];
      }
      if (statement.includes("FROM system_settings") && args[0] === "central_runtime_config") {
        return centralRuntimeRows.map((row) => ({ ...row }));
      }
      if (statement.includes("FROM system_settings")) {
        return [{
          value: {
            state: "ready",
            normalization_version: 1,
            covered_since: "2026-10-01T00:00:00.000+09:00",
          },
          version: 1,
        }];
      }
      if (
        statement.includes("folder_get_all()") ||
        statement.includes("FROM sessions") ||
        statement.includes("FROM session_statistics_daily_batches") ||
        statement.includes("FROM session_statistics_facts") ||
        statement.includes("pg_try_advisory_xact_lock(485, 1)") ||
        statement.includes("SET TRANSACTION") ||
        statement.trim() === "SET LOCAL jit = off" ||
        statement.trim() === "SET LOCAL client_min_messages = warning"
      ) return [];
      unexpectedSqlStatements.push(statement);
      expect(statement).toContain("FROM schema_migrations");
      return [databaseSchema];
    });
    const sql = Object.assign(schemaQuery, {
      json: (value: unknown) => value,
      array: (values: readonly unknown[]) => values,
      begin: <T>(callback: (transaction: LivePostgresSql) => Promise<T>) => {
        const transaction = callback(sql);
        sqlTransactions.push(transaction);
        return transaction;
      },
    }) as unknown as LivePostgresSql;
    const sqlResolver: LiveDbSqlResolver = {
      resolveSql: vi.fn(async () => sql),
      close: vi.fn(async () => undefined),
    };
    const application = await createLiveProductionApplication(
      config,
      { warn: vi.fn(), onShutdownStage: (step) => shutdownStages.push(step) },
      {
      sqlResolver },
    );
    const jwt = createLiveAuthJwtHelper({
      configProvider: createEnvironmentConfigProvider(config),
    });
    const jwtToken = await jwt.issueToken({
      email: "dashboard@example.com",
      name: "Dashboard User",
    });

    const health = await application.app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({
      status: "ok",
      version: "0.1.0",
      database_schema: databaseSchema,
    });
    // The node credential store loads its active-token map once during
    // composition, through the shared resolver.
    expect(nodeCredentialQueries).toHaveLength(1);
    expect(nodeCredentialQueries[0]).toContain("WHERE revoked_at IS NULL");
    // The defaults cache, the Antigravity switch (seed and cache), the summary settings cache, the session isolation settings cache, the default execution node and installation settings caches, the node resource alert settings cache, the node credential store and the runtime config seed load during composition.
    // The audit retention job also resolves SQL once at startup.
    expect(sqlResolver.resolveSql).toHaveBeenCalledTimes(18);
    const rewrites = schemaQuery.mock.calls.filter(([strings]) => strings.join(" ").includes("UPDATE oauth_entities"));
    expect(rewrites).toHaveLength(4);
    const cleanup = schemaQuery.mock.calls.filter(([strings]) => strings.join(" ").includes("DELETE FROM oauth_entities"));
    expect(cleanup).toHaveLength(1);
    const auditExpiryCalls = () => schemaQuery.mock.calls.filter(([strings, ...args]) => {
      const statement = strings.join(" ");
      return args[0] === "audit_retention_days" ||
        statement.includes("expire_audit_entries_partitions") ||
        statement.includes("DELETE FROM summary_invocations") ||
        statement.includes("set_config('lock_timeout'") ||
        statement.includes("ensure_audit_entries_partition") ||
        statement.includes("INSERT INTO audit_entries");
    });
    await vi.waitFor(() => expect(auditExpiryCalls()).toHaveLength(6));
    expect(schemaQuery).toHaveBeenCalledTimes(13 + rewrites.length + cleanup.length + auditExpiryCalls().length);
    expect(schemaQuery.mock.calls.some(([, ...args]) => args[0] === "persistent_defaults")).toBe(true);
    expect(application.app.hasRoute({
      method: "GET",
      url: "/api/session-statistics",
    })).toBe(true);
    expect(application.app.hasRoute({
      method: "GET",
      url: "/api/session-statistics/days/:date",
    })).toBe(true);
    expect(application.app.hasRoute({
      method: "GET",
      url: "/api/admin/settings/runtime-config",
    })).toBe(true);
    expect(application.app.hasRoute({
      method: "GET",
      url: "/api/worker-config/runtime",
    })).toBe(true);
    expect(application.app.hasRoute({
      method: "POST",
      url: "/api/worker-config/seed",
    })).toBe(true);
    const databaseCallsBeforeStatisticsAuth = vi.mocked(sqlResolver.resolveSql).mock.calls.length;
    for (const url of [
      "/api/session-statistics",
      "/api/session-statistics/days/2026-10-19",
    ]) {
      const unauthenticated = await application.app.inject({ method: "GET", url });
      expect(unauthenticated.statusCode, url).toBe(401);
    }
    // The first refusal initializes the shared audit writer. Neither request reaches the statistics provider.
    expect(sqlResolver.resolveSql).toHaveBeenCalledTimes(databaseCallsBeforeStatisticsAuth + 1);

    const statisticsOverview = await application.app.inject({
      method: "GET",
      url: "/api/session-statistics?period=week&anchor=2000-01-01",
      headers: { cookie: `${AUTH_COOKIE_NAME}=${jwtToken}` },
    });
    expect(unexpectedSqlStatements).toEqual([]);
    expect(statisticsOverview.statusCode).toBe(200);
    const statisticsDay = await application.app.inject({
      method: "GET",
      url: "/api/session-statistics/days/2000-01-01?period=week&anchor=2000-01-01",
      headers: { cookie: `${AUTH_COOKIE_NAME}=${jwtToken}` },
    });
    expect(statisticsDay.statusCode).toBe(200);

    const systemPortrait = await application.app.inject({
      method: "GET",
      url: "/api/system/portraits/system",
      headers: { authorization: "Bearer production-service-token" },
    });
    expect(systemPortrait.statusCode).toBe(200);
    expect(systemPortrait.headers["content-type"]).toBe("image/png");
    expect(systemPortrait.body.length).toBeGreaterThan(0);

    const protectedRoutes = ["/api/status", "/api/nodes", "/api/auth/token"];
    for (const url of protectedRoutes) {
      const unauthenticated = await application.app.inject({ method: "GET", url });
      expect(unauthenticated.statusCode, url).toBe(401);

      const serviceBearer = await application.app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer production-service-token" },
      });
      expect(serviceBearer.statusCode, url).toBe(200);

      const dashboardJwt = await application.app.inject({
        method: "GET",
        url,
        headers: { cookie: `${AUTH_COOKIE_NAME}=${jwtToken}` },
      });
      expect(dashboardJwt.statusCode, url).toBe(200);
    }
    expect(application.app.printRoutes()).toContain("ws/node");
    expect(application.app.hasRoute({ method: "POST", url: "/api/folders" })).toBe(true);
    expect(application.app.hasRoute({ method: "POST", url: "/api/page-yjs/host/:operation" }))
      .toBe(true);
    expect(application.app.hasRoute({ method: "POST", url: "/api/recurring-jobs" }))
      .toBe(true);
    expect(application.app.hasRoute({ method: "POST", url: "/api/recurring-jobs/host/:operation" }))
      .toBe(true);
    expect(application.app.hasRoute({ method: "GET", url: "/api/pages" })).toBe(true);
    expect(application.app.hasRoute({ method: "GET", url: "/api/pages/:pageId" })).toBe(true);
    expect(application.app.hasRoute({ method: "GET", url: "/api/pages/search" })).toBe(true);
    expect(application.app.hasRoute({ method: "GET", url: "/api/pages/:pageId/backlinks" }))
      .toBe(true);
    expect(application.app.hasRoute({ method: "POST", url: "/api/pages/daily" })).toBe(false);
    expect(application.app.hasRoute({ method: "POST", url: "/api/pages/:pageId/operations" }))
      .toBe(true);
    expect(application.app.hasRoute({ method: "PATCH", url: "/api/pages/:pageId/starred" }))
      .toBe(true);
    expect(application.app.hasRoute({
      method: "GET",
      url: "/api/admin/runtime-memory",
    })).toBe(true);
    expect(await application.app.inject({
      method: "GET",
      url: "/api/admin/runtime-memory",
    })).toMatchObject({ statusCode: 401 });

    // The refresh timer must finish its transaction through the SQL double too.
    // An empty advisory-lock result skips calculation without external services.
    await vi.waitFor(() => {
      expect(schemaQuery.mock.calls.some(([strings]) =>
        strings.join(" ").includes("pg_try_advisory_xact_lock(485, 1)")
      )).toBe(true);
    });
    await Promise.all(sqlTransactions);
    expect(unexpectedSqlStatements).toEqual([]);

    await application.app.close();
    await application.closeResources();
    expect(sqlResolver.close).toHaveBeenCalledOnce();
    expect(shutdownStages).toEqual([
      "librarian_stop",
      "atom_auto_sync_stop",
      "maintenance_stop", "session_reconciliation_close", "recurring_scheduler_stop",
      "usage_summary_stop", "claude_central_stop", "card_dispatch_drain", "automation_runtime_stop", "turn_summary_drain",
      "push_notifier_close", "search_pool_close", "cogito_search_pool_close", "db_catalog_close",
    ]);
  });

  it("marks readiness after the gated background startup finishes", async () => {
    const receiptDeletes = vi.fn(() => Object.assign([], { count: 2 }));
    const sql = Object.assign(async (strings: TemplateStringsArray) => {
      const statement = strings.join(" ");
      if (statement.includes("DELETE FROM event_ingress_receipts")) return receiptDeletes();
      return statement.includes("FROM system_settings") && statement.includes("model_catalog")
        ? [{ value: catalog.snapshot(), version: 1 }]
        : statement.includes("FROM schema_migrations")
          ? [{ migration_id: "088_test_schema", checksum: "test-schema-checksum", ordinal: 88 }] : [];
    }, {
      json: (value: unknown) => value,
      array: (values: readonly unknown[]) => values,
      begin: async <T>(callback: (transaction: LivePostgresSql) => Promise<T>) => callback(sql),
    }) as unknown as LivePostgresSql;
    const pageGate = new HandoverGate();
    const application = await createLiveProductionApplication(
      loadOrchServerEnvironment(minimalEnvironment()),
      { warn: vi.fn() },
      { sqlResolver: { resolveSql: async () => sql, close: async () => undefined }, pageGate },
    );
    try {
      const logInfo = vi.spyOn(application.app.log, "info");
      await application.startBackground();
      expect((await application.app.inject({ method: "GET", url: "/api/health" })).json().ready).toBe(false);
      pageGate.open();
      await vi.waitFor(async () => {
        expect((await application.app.inject({ method: "GET", url: "/api/health" })).json().ready).toBe(true);
        expect(receiptDeletes).toHaveBeenCalledOnce();
        expect(logInfo).toHaveBeenCalledWith({ deleted: 2 }, "Expired event ingress receipts deleted");
      });
    } finally {
      pageGate.open();
      await application.stopBackground?.();
      await application.app.close();
      await application.closeResources();
    }
  });
  it("uses the handover resource shutdown separately from the normal shutdown", async () => {
    const closeResources = vi.fn(async () => undefined);
    const closeHandoverResources = vi.fn(async () => undefined);
    const server = await createProductionOrchestrator({
      config: loadOrchServerEnvironment({ ...minimalEnvironment(), PORT: "0" }),
      applicationFactory: async () => ({
        app: Fastify({ forceCloseConnections: true }),
        startBackground: async () => undefined,
        closeResources,
        closeHandoverResources,
      }),
    });
    await server.listen();
    server.stopListening();
    await server.closeForHandover();
    expect(closeHandoverResources).toHaveBeenCalledOnce();
    expect(closeResources).not.toHaveBeenCalled();
  });

  it("listens on an ephemeral port and serves health, status, and dashboard over real HTTP", async () => {
    const dashboardDir = await createDashboardDirectory();
    const events: string[] = [];
    const server = await createProductionOrchestrator({
      config: loadOrchServerEnvironment({
        ...minimalEnvironment(),
        PORT: "0",
        DASHBOARD_DIR: dashboardDir,
      }),
      applicationFactory: async () => {
        const app = Fastify({ forceCloseConnections: true });
        app.get("/api/health", async () => ({ status: "ok" }));
        app.get("/api/status", async () => ({ healthy: true }));
        app.addHook("onClose", async () => {
          events.push("app-close");
        });
        return {
          app,
          async startBackground() {
            events.push("background-start");
          },
          async closeResources() {
            events.push("resources-close");
          },
        };
      },
    });

    const address = await server.listen();
    expect(events).toEqual(["background-start"]);
    await expect(fetch(`${address}/api/health`).then((response) => response.json()))
      .resolves.toEqual({ status: "ok" });
    await expect(fetch(`${address}/api/status`).then((response) => response.json()))
      .resolves.toEqual({ healthy: true });
    const dashboard = await fetch(`${address}/nested/route`);
    expect(dashboard.status).toBe(200);
    expect(await dashboard.text()).toBe("production-dashboard");

    await server.close();
    await server.close();
    expect(events).toEqual([
      "background-start",
      "app-close",
      "resources-close",
    ]);
  });

  it("serves the live dashboard and assets without authentication", async () => {
    const dashboardDir = await createDashboardDirectory();
    await mkdir(join(dashboardDir, "assets"));
    await writeFile(join(dashboardDir, "assets", "app.js"), "window.dashboardReady = true;");
    const { sql } = centralRuntimeSql();
    const sqlResolver: LiveDbSqlResolver = {
      resolveSql: vi.fn(async () => sql),
      close: vi.fn(async () => undefined),
    };
    const server = await createProductionOrchestrator({
      config: loadOrchServerEnvironment({
        ...minimalEnvironment(),
        PORT: "0",
        DASHBOARD_DIR: dashboardDir,
      }),
      applicationFactory: async (config, context) => {
        const application = await createLiveProductionApplication(
          config,
          context,
          {
          sqlResolver },
        );
        return { ...application, startBackground: async () => undefined };
      },
    });

    const address = await server.listen();
    try {
      const root = await fetch(`${address}/`);
      expect(root.status).toBe(200);
      expect(await root.text()).toBe("production-dashboard");

      const asset = await fetch(`${address}/assets/app.js`);
      expect(asset.status).toBe(200);
      expect(await asset.text()).toBe("window.dashboardReady = true;");

      const spaRoute = await fetch(`${address}/login/continue`);
      expect(spaRoute.status).toBe(200);
      expect(await spaRoute.text()).toBe("production-dashboard");
    } finally {
      await server.close();
    }
  });

  it("uses the stored central row over differing env values", async () => {
    const seed = extractCentralRuntimeSeedFromEnv(loadOrchServerEnvironment(minimalEnvironment()));
    seed.authBoundary.allowedEmail = "db@example.com";
    seed.authBoundary.jwtSecret = "db-jwt-secret";
    const { sql, inserts } = centralRuntimeSql({ value: seed, version: 2 });
    const application = await createLiveProductionApplication(
      loadOrchServerEnvironment({
        ...minimalEnvironment(),
        ALLOWED_EMAIL: "env@example.com",
        JWT_SECRET: "env-jwt-secret",
      }),
      { warn: vi.fn() },
      {
        sqlResolver: {
          resolveSql: vi.fn(async () => sql),
          close: vi.fn(async () => undefined),
        },
      },
    );
    try {
      expect(application.effectiveConfig?.allowed_email).toBe("db@example.com");
      expect(application.effectiveConfig?.jwt_secret).toBe("db-jwt-secret");
      expect(inserts).toHaveLength(0);
    } finally {
      await application.closeResources();
      await application.app.close();
    }
  });

  it("stops startup without saving when the env central seed candidate violates merge rules", async () => {
    const { sql, inserts } = centralRuntimeSql();
    const warn = vi.fn();
    const env = loadOrchServerEnvironment(
      { ...minimalEnvironment(), SOULSTREAM_PUBLIC_URL: "" },
      { deferNonBootstrapValidation: true },
    );
    await expect(createLiveProductionApplication(
      env,
      { warn },
      {
        sqlResolver: {
          resolveSql: vi.fn(async () => sql),
          close: vi.fn(async () => undefined),
        },
      },
    )).rejects.toThrow(/SOULSTREAM_PUBLIC_URL/);
    expect(inserts).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("SOULSTREAM_PUBLIC_URL"));
  });

  it("seeds the central row from env once and starts after the env is corrected", async () => {
    const { sql, inserts } = centralRuntimeSql();
    const application = await createLiveProductionApplication(
      loadOrchServerEnvironment({ ...minimalEnvironment(), ALLOWED_EMAIL: "env@example.com" }),
      { warn: vi.fn() },
      {
        sqlResolver: {
          resolveSql: vi.fn(async () => sql),
          close: vi.fn(async () => undefined),
        },
      },
    );
    try {
      expect(inserts).toHaveLength(1);
      expect(inserts[0]).toMatchObject({ authBoundary: { allowedEmail: "env@example.com" } });
      expect(application.effectiveConfig?.allowed_email).toBe("env@example.com");
    } finally {
      await application.closeResources();
      await application.app.close();
    }
  });

  it("reuses the running background stop instead of starting another one", async () => {
    const dashboardDir = await createDashboardDirectory();
    const { sql } = centralRuntimeSql();
    const sqlResolver: LiveDbSqlResolver = {
      resolveSql: vi.fn(async () => sql),
      close: vi.fn(async () => undefined),
    };
    let releaseDrain!: () => void;
    const drainGate = new Promise<void>(resolve => { releaseDrain = resolve; });
    const drain = vi.fn(async () => { await drainGate; });
    const application = await createLiveProductionApplication(
      loadOrchServerEnvironment({
        ...minimalEnvironment(),
        PORT: "0",
        DASHBOARD_DIR: dashboardDir,
      }),
      { warn: () => {} },
      { sqlResolver, turnSummaryPipeline: { accept: () => {}, drain } },
    );
    try {
      const first = application.stopBackground!();
      await vi.waitFor(() => expect(drain).toHaveBeenCalledOnce());
      const second = application.stopBackground!();
      expect(second).toBe(first);
      releaseDrain();
      await Promise.all([first, second]);
      expect(drain).toHaveBeenCalledOnce();
    } finally {
      await application.closeResources();
      await application.app.close();
    }
  });

  it("cleans resources without listening when background startup fails", async () => {
    const closeResources = vi.fn(async () => undefined);
    const server = await createProductionOrchestrator({
      config: loadOrchServerEnvironment({ ...minimalEnvironment(), PORT: "0" }),
      warn: vi.fn(),
      applicationFactory: async () => ({
        app: Fastify({ forceCloseConnections: true }),
        startBackground: async () => {
          throw new Error("LISTEN unavailable");
        },
        closeResources,
      }),
    });

    await expect(server.listen()).rejects.toThrow(/LISTEN unavailable/);
    expect(closeResources).toHaveBeenCalledTimes(1);
  });

});

async function createDashboardDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "orch-production-dashboard-"));
  temporaryDirectories.push(directory);
  await writeFile(join(directory, "index.html"), "production-dashboard");
  await writeFile(join(directory, "build-info.json"), JSON.stringify({build_id:"a".repeat(40)}));
  return directory;
}

function centralRuntimeSql(initialCentral?: { value: unknown; version: number }) {
  const centralRow = initialCentral === undefined
    ? undefined
    : { value: structuredClone(initialCentral.value), version: initialCentral.version };
  const inserts: unknown[] = [];
  const sql = Object.assign(async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const statement = strings.join(" ");
    if (statement.includes("INSERT INTO system_settings") && args[0] === "central_runtime_config") {
      if (centralRow !== undefined) return [];
      inserts.push(structuredClone(args[1]));
      const row = { value: structuredClone(args[1]), version: 1 };
      return [structuredClone(row)];
    }
    if (statement.includes("FROM system_settings") && args[0] === "central_runtime_config") {
      return inserts.length > 0
        ? [{ value: structuredClone(inserts[0]), version: 1 }]
        : centralRow === undefined ? [] : [centralRow];
    }
    if (statement.includes("FROM system_settings") && args[0] === "model_catalog") {
      return [{ value: catalog.snapshot(), version: 1 }];
    }
    return [];
  }, {
    json: (value: unknown) => value,
    array: (values: readonly unknown[]) => values,
    begin: async <T>(callback: (transaction: LivePostgresSql) => Promise<T>) =>
      callback(sql as unknown as LivePostgresSql),
  });
  return { sql: sql as unknown as LivePostgresSql, inserts };
}

function minimalEnvironment(): Record<string, string> {
  return {
    HOST: "127.0.0.1",
    SOULSTREAM_PUBLIC_URL: "https://dashboard.example.test",
    DATABASE_URL: "postgres://unused@localhost/unused",
    LEGACY_SERVICE_ACCESS: "off",
    ENVIRONMENT: "production",
    DASHBOARD_DIR: fileURLToPath(new URL("./fixtures/dashboard-build", import.meta.url)),
    CORS_ALLOWED_ORIGINS: "http://127.0.0.1",
    AUTH_BEARER_TOKEN: "production-service-token",
    DASHBOARD_ADMIN_PASSWORD: "test-password",
    JWT_SECRET: "production-jwt-secret",
    CLAUDE_OAUTH_CLIENT_ID: "test-client",
    CLAUDE_OAUTH_CALLBACK_URL: "http://127.0.0.1/claude/callback",
  };
}
