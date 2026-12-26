import type { FastifyInstance } from "fastify";

import { SessionIsolationSettingsError, type SessionIsolationSettings } from "../settings/session_isolation_settings.js";
import { requireSettingsPage, type AdminAccessProvider } from "./admin_access.js";

export type SessionIsolationRoutes = AdminAccessProvider & {
  service: Pick<SessionIsolationSettings, "get" | "put" | "runtime">;
};

export const sessionIsolationRouteAuthRequirements = {
  "GET /api/session-isolation/runtime": true,
  "GET /api/admin/settings/session-isolation": true,
  "PUT /api/admin/settings/session-isolation": true,
} as const;

export function registerSessionIsolationRoutes(app: FastifyInstance, options: SessionIsolationRoutes): void {
  app.get("/api/session-isolation/runtime", async (request, reply) => {
    const headerNodeId = request.headers["x-soulstream-node-id"];
    const nodeId = request.nodeCredentialPrincipal?.node_id
      ?? (typeof headerNodeId === "string" ? headerNodeId.trim() || undefined : undefined);
    if (!nodeId) return reply.code(400).send({ detail: "Node identity is required" });
    return options.service.runtime(nodeId);
  });
  for (const method of ["GET", "PUT"] as const) {
    app.route({ method, url: "/api/admin/settings/session-isolation", handler: async (request, reply) => {
      const actor = await requireSettingsPage(request, reply, options, "node_placement");
      if (!actor) return reply;
      try {
        if (method === "GET") return await options.service.get();
        const body = request.body as Record<string, unknown> | null;
        return await options.service.put({
          value: body?.value, expectedVersion: body?.expectedVersion as number, updatedBy: actor,
        });
      } catch (error) {
        if (!(error instanceof SessionIsolationSettingsError)) throw error;
        return reply.code(error.statusCode).send({ detail: { error: { code: error.code, message: error.message, issues: error.issues } } });
      }
    } });
  }
}
