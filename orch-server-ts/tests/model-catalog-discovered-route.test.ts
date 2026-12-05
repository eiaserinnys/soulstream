import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerModelCatalogRoutes } from "../src/admin/model_catalog_routes.js";
import { InMemoryNodeRegistry } from "../src/node/registry.js";
import { ModelCatalogSettings } from "../src/settings/model_catalog_settings.js";
import { modelCatalogSqlHarness, syntheticModelCatalog } from "./helpers/model_catalog.js";

it("returns connected nodes' discovered models absent from the stored document and requires admin access", async () => {
  const registry = new InMemoryNodeRegistry();
  const preset = (id: string, model?: string) => ({ id, label: id, backend: "codex", available: true, usage_provider: "codex", ...(model ? { model } : {}) });
  const b = { ...preset("auto-b", "model-b"), supported_efforts: ["low", "high"], default_effort: "high" };
  registry.registerNode({ type: "node_register", node_id: "node-a", model_presets: [preset("preset-a", "model-a"), b, preset("auto-x")] });
  registry.registerNode({ type: "node_register", node_id: "node-b", model_presets: [b, preset("auto-c", "model-c")] });
  const sql = modelCatalogSqlHarness();
  const service = new ModelCatalogSettings(async () => sql as never, { snapshot: syntheticModelCatalog }, () => {}, () => registry.listAdvertisedModelPresets());
  await service.start();
  await service.put({ value: syntheticModelCatalog(), expectedVersion: 0, updatedBy: "tester@example.test" });
  const app = Fastify();
  let authenticated = true;
  registerModelCatalogRoutes(app, { service, currentEmail: () => authenticated ? "tester@example.test" : null, isAdminEmail: () => true, nodes: () => registry.listConnectedNodesAdvertised() });
  const path = "/api/admin/settings/model-catalog";
  const result = await app.inject({ method: "GET", url: `${path}/discovered` });
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({ models: [
    { id: "auto-b", label: "auto-b", backend: "codex", model: "model-b", supported_efforts: ["low", "high"], default_effort: "high", nodes: ["node-a", "node-b"] },
    { id: "auto-c", label: "auto-c", backend: "codex", model: "model-c", nodes: ["node-b"] },
  ] });
  authenticated = false;
  expect((await app.inject({ method: "GET", url: `${path}/discovered` })).statusCode).toBe((await app.inject({ method: "GET", url: path })).statusCode);
  service.close();
  await app.close();
});
