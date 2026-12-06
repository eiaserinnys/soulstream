import type { FastifyInstance } from "fastify";
import { InstallationSettingsError, type InstallationSettings } from "../settings/installation_settings.js";
import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";

export type InstallationSettingsRoutes = AdminAccessProvider & { service: Pick<InstallationSettings, "get" | "put" | "runtimeAtomInstances"> };
export const installationSettingsRouteAuthRequirements = {
  "GET /api/atom-instances/runtime": true,
  "GET /api/admin/settings/atom-instances": true,
  "PUT /api/admin/settings/atom-instances": true,
  "GET /api/admin/settings/publish-origins": true,
  "PUT /api/admin/settings/publish-origins": true,
  "GET /api/admin/settings/skill-catalogs": true,
  "PUT /api/admin/settings/skill-catalogs": true,
  "GET /api/admin/settings/system-timezone": true,
  "PUT /api/admin/settings/system-timezone": true,
} as const;
export function registerInstallationSettingsRoutes(app: FastifyInstance, options: InstallationSettingsRoutes): void {
  app.get("/api/atom-instances/runtime", async (request, reply) => {
    if (!request.nodeCredentialPrincipal) return reply.code(403).send({ detail: "Node credential required" });
    return options.service.runtimeAtomInstances();
  });
  for (const [path, key] of [["atom-instances", "atom_instances"], ["publish-origins", "publish_origins"], ["skill-catalogs", "skill_catalogs"], ["system-timezone", "system_timezone"]] as const) {
    for (const method of ["GET", "PUT"] as const) app.route({ method, url: `/api/admin/settings/${path}`, handler: async (request, reply) => {
      const actor = key === "atom_instances"
        ? await options.agentActor?.(request) ?? await options.currentEmail(request)
        : await requireAdmin(request, reply, options);
      if (!actor && key === "atom_instances") return reply.code(401).send({ detail: "Authentication required" });
      if (!actor) return reply;
      try {
        if (method === "GET") return await options.service.get(key);
        const body = request.body as Record<string, unknown> | null;
        return await options.service.put(key, { value: body?.value, expectedVersion: body?.expectedVersion as number, updatedBy: actor });
      } catch (error) {
        if (!(error instanceof InstallationSettingsError)) throw error;
        return reply.code(error.statusCode).send({ detail: { error: { code: error.code, message: error.message, issues: error.issues } } });
      }
    } });
  }
}
