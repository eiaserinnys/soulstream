import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { ModelCatalogConfig } from "@soulstream/model-catalog";
import { registerModelCatalogRoutes } from "../src/admin/model_catalog_routes.js";
import { ModelCatalogSettings } from "../src/settings/model_catalog_settings.js";
import { sessionStatisticsSourceKey } from "../src/usage/session_statistics_aggregate.js";
import { buildOverview } from "../src/usage/session_statistics_service.js";
import { fact, read, usageRow } from "./fixtures/session_statistics_aggregation.fixtures.js";
import { providerIdCatalog } from "./fixtures/provider_id_catalog.fixtures.js";
import { modelCatalogSqlHarness } from "./helpers/model_catalog.js";

const path = "/api/admin/settings/model-catalog";

async function setup() {
  const app = Fastify();
  const sql = modelCatalogSqlHarness();
  const service = new ModelCatalogSettings(async () => sql as never, undefined, () => {});
  await service.start();
  registerModelCatalogRoutes(app, { service, currentEmail: () => "tester@example.test", isAdminEmail: () => true });
  const put = (value: unknown, expectedVersion = 0) =>
    app.inject({ method: "PUT", url: path, payload: { value, expectedVersion } });
  const close = async () => { service.close(); await app.close(); };
  return { app, service, put, close };
}

describe("open model provider ids", () => {
  it("stores a new provider id in every catalogue position and returns it unchanged", async () => {
    const harness = await setup();
    const document = providerIdCatalog();
    const saved = await harness.put(document);
    expect(saved.statusCode).toBe(200);
    const value = (await harness.app.inject({ method: "GET", url: path })).json().value;
    expect(value.presets).toEqual(document.presets);
    expect(value.models).toEqual(document.models);
    expect(value.providers).toEqual(document.providers);
    expect(value.provider_model_prefixes).toEqual(document.provider_model_prefixes);
    expect(value.task_defaults.persistent_handoff_summary).toEqual({ "provider-a": "preset-p" });
    await harness.close();
  });

  it.each(["Provider-A", "provider a", "unknown"])("rejects provider id %j with 422", async (id) => {
    const harness = await setup();
    const positions: Array<(value: ReturnType<typeof providerIdCatalog>) => unknown> = [
      value => ({ ...value, presets: [value.presets[0], { ...value.presets[1], provider: id }] }),
      value => ({ ...value, models: [...value.models, { ...value.models[1], model: "model-c", provider: id }] }),
      value => ({ ...value, providers: [{ id, label: "Label" }] }),
      value => ({ ...value, provider_model_prefixes: [{ prefix: "model-a-", provider: id }] }),
      value => ({ ...value, task_defaults: { ...value.task_defaults, persistent_handoff_summary: { [id]: "preset-p" } } }),
    ];
    for (const position of positions) {
      expect((await harness.put(position(providerIdCatalog()))).statusCode).toBe(422);
    }
    await harness.close();
  });

  it("starts a new price version on a billing change and keeps the older cache split", async () => {
    const harness = await setup();
    const first = (await harness.put(providerIdCatalog())).json().value as ModelCatalogConfig;
    const stored = usageRow({ fact: fact({ provider: "provider-a", model: "model-a", input_total: 1_000_000,
      output_total: 0, total_tokens: 1_000_000, cache_read: 500_000, cache_write: 0, known_cost_usd: 1.5,
      pricing_version: first.price_snapshot.price_version }) });
    const source = read([stored], {}, new Map([[sessionStatisticsSourceKey("session-1", 20, "usage:aggregate"), "1.5"]]));
    const before = buildOverview(source, harness.service.snapshot()).totals.metrics.reference_cost_breakdown;

    const relabelled = structuredClone(first);
    relabelled.providers = [{ id: "provider-a", label: "Renamed" }];
    const second = (await harness.put(relabelled, 1)).json().value as ModelCatalogConfig;
    expect(second.price_snapshot.price_version).toBe(first.price_snapshot.price_version);

    const billed = structuredClone(second);
    billed.models[1]!.cache_write_billing = "input";
    const third = (await harness.put(billed, 2)).json().value as ModelCatalogConfig;
    expect(third.price_snapshot.price_version).not.toBe(first.price_snapshot.price_version);
    expect(third.price_snapshot.rate_compatible_price_versions).toContain(first.price_snapshot.price_version);
    const after = buildOverview(source, harness.service.snapshot()).totals.metrics.reference_cost_breakdown;
    expect(after).toEqual(before);
    expect(after.cache_read.known_cost_usd).toBe(0.5);
    await harness.close();
  });
});
