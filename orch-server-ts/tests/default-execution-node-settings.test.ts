import { fileURLToPath } from "node:url";

import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerDefaultExecutionNodeRoutes } from "../src/admin/default_execution_node_routes.js";
import { createLiveProductionApplication, loadOrchServerEnvironment } from "../src/index.js";
import type { LiveDbSqlResolver, LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { DefaultExecutionNodeSettings } from "../src/settings/default_execution_node_settings.js";
import { defaultExecutionNodeDb, type SettingRow } from "./helpers/default_execution_node_db.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

const services: DefaultExecutionNodeSettings[] = [];
afterEach(() => { for (const service of services.splice(0)) service.close(); });

async function setup(installNodeId: string | null = null, row?: SettingRow) {
  const db = defaultExecutionNodeDb(row);
  const service = new DefaultExecutionNodeSettings(async () => db.sql, vi.fn(), installNodeId);
  services.push(service);
  await service.start();
  const app = Fastify();
  registerDefaultExecutionNodeRoutes(app, {
    service,
    currentEmail: () => "admin@example.com",
    isAdminEmail: () => true,
  });
  const url = "/api/admin/settings/default-execution-node";
  const get = async () => (await app.inject({ url })).json();
  const put = (value: unknown, expectedVersion: number) =>
    app.inject({ method: "PUT", url, payload: { value, expectedVersion } });
  return { service, get, put };
}

async function composeCentral(env: Record<string, string>) {
  const seeded: unknown[] = [];
  const query = vi.fn(async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const statement = strings.join("?");
    if (statement.includes("FROM system_settings") && statement.includes("model_catalog")) return [{ value: sampleModelCatalogStore().snapshot(), version: 1 }];
    if (statement.includes("FROM schema_migrations")) {
      return [{ migration_id: "088_test_schema", checksum: "test-schema-checksum", ordinal: 88 }];
    }
    if (statement.includes("INSERT INTO system_settings") && args[0] === "default_execution_node") {
      seeded.push(args[1]);
    }
    return [];
  });
  const sql = Object.assign(query, {
    json: (value: unknown) => value,
    array: (values: readonly unknown[]) => values,
    begin: async <T>(callback: (transaction: LivePostgresSql) => Promise<T>) => await callback(sql),
  }) as unknown as LivePostgresSql;
  const sqlResolver: LiveDbSqlResolver = { resolveSql: async () => sql, close: async () => undefined };
  const config = loadOrchServerEnvironment({
    HOST: "127.0.0.1",
    SOULSTREAM_PUBLIC_URL: "https://dashboard.example.test",
    DATABASE_URL: "postgres://unused@localhost/unused",
    LEGACY_SERVICE_TOKEN_ACCESS: "off",
    ENVIRONMENT: "test",
    DASHBOARD_DIR: fileURLToPath(new URL("./fixtures/dashboard-build", import.meta.url)),
    AUTH_BEARER_TOKEN: "service-token",
    ...env,
  });
  const application = await createLiveProductionApplication(
    config, { warn: vi.fn() }, { sqlResolver },
  );
  const registered = application.app.hasRoute({
    method: "PUT", url: "/api/admin/settings/default-execution-node",
  });
  await application.app.close();
  await application.closeResources();
  return { registered, seeded };
}

describe("central default execution node setting", () => {
  it("stays unset without a row or an install input, and central still composes its route", async () => {
    const f = await setup();

    expect(await f.get()).toEqual({ value: null, version: 0, source: "default" });
    expect(f.service.current()).toBeNull();
    expect(await composeCentral({})).toEqual({ registered: true, seeded: [] });
  });

  it("creates the row once from the install input and ignores the input afterwards", async () => {
    const fresh = await setup("node-a");
    const existing = await setup("node-b", { value: { nodeId: "node-a" }, version: 1 });

    expect(await fresh.get()).toEqual({ value: { nodeId: "node-a" }, version: 1, source: "settings" });
    expect(await existing.get()).toEqual({ value: { nodeId: "node-a" }, version: 1, source: "settings" });
    expect((await composeCentral({ DEFAULT_EXECUTION_NODE_ID: "node-a" })).seeded)
      .toEqual([{ nodeId: "node-a" }]);
  });

  it("saves with the current version and refuses a stale version or an empty node", async () => {
    const f = await setup("node-a");

    const saved = await f.put({ nodeId: "node-b" }, 1);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ value: { nodeId: "node-b" }, version: 2, source: "settings" });
    expect(f.service.current()).toBe("node-b");

    const stale = await f.put({ nodeId: "node-a" }, 1);
    expect(stale.statusCode).toBe(409);
    const empty = await f.put({ nodeId: "  " }, 2);
    expect(empty.statusCode).toBe(422);
    expect(f.service.current()).toBe("node-b");
  });
});
