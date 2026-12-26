import type { FastifyInstance } from "fastify";

import {
  DefaultExecutionNodeSettingsError,
  type DefaultExecutionNodeSettings,
} from "../settings/default_execution_node_settings.js";
import { requireSettingsPage, type AdminAccessProvider } from "./admin_access.js";

export type DefaultExecutionNodeRoutes = AdminAccessProvider & {
  service: Pick<DefaultExecutionNodeSettings, "get" | "put">;
};

export const defaultExecutionNodeRouteAuthRequirements = {
  "GET /api/admin/settings/default-execution-node": true,
  "PUT /api/admin/settings/default-execution-node": true,
} as const;

export function registerDefaultExecutionNodeRoutes(app: FastifyInstance, options: DefaultExecutionNodeRoutes): void {
  for (const method of ["GET", "PUT"] as const) {
    app.route({ method, url: "/api/admin/settings/default-execution-node", handler: async (request, reply) => {
      const actor = await requireSettingsPage(request, reply, options, "node_placement");
      if (!actor) return reply;
      try {
        if (method === "GET") return await options.service.get();
        const body = request.body as Record<string, unknown> | null;
        return await options.service.put({
          value: body?.value, expectedVersion: body?.expectedVersion as number, updatedBy: actor,
        });
      } catch (error) {
        if (!(error instanceof DefaultExecutionNodeSettingsError)) throw error;
        return reply.code(error.statusCode).send({ detail: { error: { code: error.code, message: error.message, issues: error.issues } } });
      }
    } });
  }
}
