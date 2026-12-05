import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerModelCatalogRoutes } from "../src/admin/model_catalog_routes.js";
import { registerProductionAuthGuard } from "../src/index.js";
import { ModelCatalogSettings } from "../src/settings/model_catalog_settings.js";
import { sessionStatisticsSourceKey } from "../src/usage/session_statistics_aggregate.js";
import { buildOverview } from "../src/usage/session_statistics_service.js";
import { fact, read, usageRow } from "./fixtures/session_statistics_aggregation.fixtures.js";
import { modelCatalogSqlHarness, syntheticModelCatalog } from "./helpers/model_catalog.js";

describe("model catalog routes", () => {
  it("does not report an absent row when the initial settings query fails", async () => {
    const app = Fastify();
    const service = new ModelCatalogSettings(async () => { throw new Error("database unavailable"); }, { snapshot: syntheticModelCatalog }, () => {});
    await service.start();
    registerModelCatalogRoutes(app, { service, currentEmail: () => null, isAdminEmail: () => false });
    expect((await app.inject({ method: "GET", url: "/api/model-catalog/runtime" })).statusCode).toBe(500);
    service.close();
    await app.close();
  });
  it("serves only the stored catalog to a node credential", async () => {
    const app = Fastify();
    const sql = modelCatalogSqlHarness();
    const service = new ModelCatalogSettings(async () => sql as never, { snapshot: syntheticModelCatalog }, () => {});
    await service.start();
    registerProductionAuthGuard(app, {
      resolveTokenAccess: async () => ({ ok: true as const }),
      nodeCredentials: {
        resolve: (token) => token === "node-token" ? { credential_id: "credential-a", node_id: "node-a", company_pc: false } : null,
        onRevoked: () => () => {},
      },
    });
    registerModelCatalogRoutes(app, { service, currentEmail: () => null, isAdminEmail: () => false });
    const get = () => app.inject({ method: "GET", url: "/api/model-catalog/runtime", headers: { authorization: "Bearer node-token" } });
    const absent = await get();
    expect(absent.statusCode).toBe(200);
    expect(absent.json()).toEqual({ value: null, version: 0 });
    const saved = await service.put({ value: syntheticModelCatalog(), expectedVersion: 0, updatedBy: "tester@example.test" });
    const present = await get();
    expect(present.statusCode).toBe(200);
    expect(present.json()).toEqual({ value: saved.value, version: saved.version });
    service.close();
    await app.close();
  });
  it("round-trips a complete catalog from an empty service", async () => {
    const app = Fastify();
    const sql = modelCatalogSqlHarness();
    const service = new ModelCatalogSettings(async () => sql as never, undefined, () => {});
    await service.start();
    registerModelCatalogRoutes(app, { service, currentEmail: () => "tester@example.test", isAdminEmail: () => true });
    const path = "/api/admin/settings/model-catalog";
    expect((await app.inject({ method: "GET", url: path })).json()).toMatchObject({ value: null, version: 0 });
    const saved = await app.inject({ method: "PUT", url: path, payload: { value: syntheticModelCatalog(), expectedVersion: 0 } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().version).toBe(1);
    expect((await app.inject({ method: "GET", url: path })).json()).toEqual(saved.json());
    service.close();
    await app.close();
  });
  it("preserves stored statistics through a label edit and rejects competing writes", async () => {
    const app = Fastify();
    const sql = modelCatalogSqlHarness();
    const catalog = syntheticModelCatalog();
    const service = new ModelCatalogSettings(async () => sql as never, { snapshot: () => catalog }, () => {});
    await service.start();
    registerModelCatalogRoutes(app, { service, currentEmail: () => "tester@example.test", isAdminEmail: () => true });
    const stored = usageRow({ fact: fact({ provider: "claude", model: "model-a", input_total: 1_000_000,
      output_total: 0, total_tokens: 1_000_000, cache_read: 500_000, cache_write: 0, known_cost_usd: 1.5, pricing_version: "price-a" }) });
    const source = read([stored], {}, new Map([[sessionStatisticsSourceKey("session-1", 20, "usage:aggregate"), "1.5"]]));
    const before = buildOverview(source, service.snapshot()).totals.metrics;
    const edited = structuredClone(catalog);
    edited.presets[0]!.label = "Renamed";
    edited.models[0]!.display_name = "Renamed model";
    const request = (value: unknown) => app.inject({ method: "PUT", url: "/api/admin/settings/model-catalog", payload: { value, expectedVersion: 0 } });
    const first = await request(edited);
    expect(first.statusCode).toBe(200);
    const after = buildOverview(source, service.snapshot()).totals.metrics;
    expect(after.reference_cost_usd).toBe(before.reference_cost_usd);
    expect(after.reference_cost_breakdown).toEqual(before.reference_cost_breakdown);
    expect(after.reference_cost_breakdown.cache_read.known_cost_usd).not.toBeNull();
    expect((await request(catalog)).statusCode).toBe(409);
    expect((await app.inject({ method: "GET", url: "/api/admin/settings/model-catalog" })).json()).toEqual(first.json());
    expect((await app.inject({ method: "PUT", url: "/api/admin/settings/model-catalog", payload: { value: {}, expectedVersion: 1 } })).statusCode).toBe(422);
    service.close();
    await app.close();
  });
});
