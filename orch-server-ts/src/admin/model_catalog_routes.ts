import type { FastifyInstance } from "fastify";
import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";
import { ModelCatalogSettingsError, type ModelCatalogSettings } from "../settings/model_catalog_settings.js";
import type { NodeConnectionSnapshot } from "../node/registry_types.js";
import { discoveredModels } from "./model_catalog_discovered.js";

export type ModelCatalogRoutes = AdminAccessProvider & {
  service: Pick<ModelCatalogSettings, "get" | "put" | "runtime" | "snapshot">;
  nodes?: () => readonly NodeConnectionSnapshot[];
  onSaved?: () => void;
};
export const modelCatalogRouteAuthRequirements = {
  "GET /api/model-catalog/runtime": true,
  "GET /api/admin/settings/model-catalog": true,
  "GET /api/admin/settings/model-catalog/discovered": true,
  "PUT /api/admin/settings/model-catalog": true,
} as const;
export function registerModelCatalogRoutes(app: FastifyInstance, options: ModelCatalogRoutes): void {
  app.get("/api/model-catalog/runtime", async () => options.service.runtime());
  app.get("/api/admin/settings/model-catalog/discovered", async (request, reply) => {
    const actor = await requireAdmin(request, reply, options);
    if (!actor) return reply;
    return { models: discoveredModels(options.service.snapshot(), options.nodes?.() ?? []) };
  });
  for (const method of ["GET", "PUT"] as const) {
    app.route({ method, url: "/api/admin/settings/model-catalog", handler: async (request, reply) => {
      const actor = await requireAdmin(request, reply, options);
      if (!actor) return reply;
      try {
        if (method === "GET") return await options.service.get();
        const body = request.body as Record<string, unknown> | null;
        if (!body || typeof body !== "object" || Array.isArray(body))
          throw new ModelCatalogSettingsError(422, "MODEL_CATALOG_INVALID", "Request body must be an object", [{ path: [], message: "Expected an object" }]);
        const saved = await options.service.put({ value: body.value, expectedVersion: body.expectedVersion as number, updatedBy: actor });
        options.onSaved?.();
        return saved;
      } catch (error) {
        if (!(error instanceof ModelCatalogSettingsError)) throw error;
        return reply.code(error.statusCode).send({ detail: { error: { code: error.code, message: error.message, issues: error.issues } } });
      }
    } });
  }
}
