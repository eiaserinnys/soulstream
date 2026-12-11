import type { FastifyInstance } from "fastify";
import { InstallationSettingsError, type InstallationSettings } from "../settings/installation_settings.js";
import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";

export type InstallationSettingsRoutes = AdminAccessProvider & { service: Pick<InstallationSettings, "get" | "put"> };
export const installationSettingsRouteAuthRequirements = {
  "GET /api/admin/settings/publish-origins": true,
  "PUT /api/admin/settings/publish-origins": true,
  "GET /api/admin/settings/skill-catalogs": true,
  "PUT /api/admin/settings/skill-catalogs": true,
  "GET /api/admin/settings/search-index-retention": true,
  "PUT /api/admin/settings/search-index-retention": true,
  "GET /api/admin/settings/system-timezone": true,
  "PUT /api/admin/settings/system-timezone": true,
} as const;
export function registerInstallationSettingsRoutes(app: FastifyInstance, options: InstallationSettingsRoutes): void {
  for (const [path, key] of [["publish-origins", "publish_origins"], ["skill-catalogs", "skill_catalogs"], ["system-timezone", "system_timezone"], ["search-index-retention", "search_index_retention"]] as const) {
    for (const method of ["GET", "PUT"] as const) app.route({ method, url: `/api/admin/settings/${path}`, handler: async (request, reply) => {
      const actor = key === "search_index_retention"
        ? (await options.agentActor?.(request)) ?? (await options.currentEmail(request))?.trim().toLowerCase()
        : await requireAdmin(request, reply, options);
      if (!actor) return reply.sent ? reply : reply.code(401).send({ detail: "Authentication required" });
      try {
        if (method === "GET") return await options.service.get(key);
        const body = request.body as Record<string, unknown> | null;
        return await options.service.put(key, { value: body?.value, expectedVersion: body?.expectedVersion as number, updatedBy: actor });
      } catch (error) {
        if (!(error instanceof InstallationSettingsError)) throw error;
        return reply.code(key === "search_index_retention" && error.statusCode === 422 ? 400 : error.statusCode).send({ detail: { error: { code: error.code, message: error.message, issues: error.issues } } });
      }
    } });
  }
}
