import type { FastifyInstance } from "fastify";

import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";
import {
  NodeResourceAlertSettingsError,
  type NodeResourceAlertSettings,
} from "../settings/node_resource_alert_settings.js";

export type NodeResourceAlertRoutes = AdminAccessProvider & {
  service: Pick<NodeResourceAlertSettings, "get" | "put">;
};

export const nodeResourceAlertRouteAuthRequirements = {
  "GET /api/admin/settings/node-resource-alerts": true,
  "PUT /api/admin/settings/node-resource-alerts": true,
} as const;

export function registerNodeResourceAlertRoutes(app: FastifyInstance, options: NodeResourceAlertRoutes): void {
  for (const method of ["GET", "PUT"] as const) {
    app.route({ method, url: "/api/admin/settings/node-resource-alerts", handler: async (request, reply) => {
      const email = await requireAdmin(request, reply, options);
      if (!email) return reply;
      try {
        if (method === "GET") return await options.service.get();
        const body = request.body as Record<string, unknown> | null;
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new NodeResourceAlertSettingsError(422, "NODE_RESOURCE_ALERTS_INVALID", "Request body must be an object");
        }
        return await options.service.put({
          value: body.value,
          expectedVersion: body.expectedVersion as number,
          updatedBy: email,
        });
      } catch (error) {
        if (!(error instanceof NodeResourceAlertSettingsError)) throw error;
        return reply.code(error.statusCode).send({ detail: { error: { code: error.code, message: error.message } } });
      }
    } });
  }
}
