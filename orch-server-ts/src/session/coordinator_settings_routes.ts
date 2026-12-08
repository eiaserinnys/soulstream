import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin, type AdminAccessProvider } from "../admin/admin_access.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";

const path = "/api/settings/coordinator";
const updateSchema = z.object({
  session_id: z.string().trim().min(1).nullable(),
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

export type CoordinatorSettingsRouteOptions = Omit<AdminAccessProvider, "agentActor"> & {
  resolveSql: () => Promise<SqlClient>;
};

export const coordinatorSettingsRouteAuthRequirements = {
  [`GET ${path}`]: true,
  [`PUT ${path}`]: true,
} as const;

export function registerCoordinatorSettingsRoutes(app: FastifyInstance, options: CoordinatorSettingsRouteOptions): void {
  const admin = { currentEmail: options.currentEmail, isAdminEmail: options.isAdminEmail };
  app.get(path, async (request, reply) => {
    if (!await requireAdmin(request, reply, admin)) return reply;
    const sql = await options.resolveSql();
    const [row] = await sql`
      SELECT value->>'session_id' AS session_id, version, updated_at, updated_by
      FROM system_settings WHERE setting_key = 'coordinator'
    `;
    return { settings: {
      key: "coordinator",
      session_id: row?.session_id ?? null,
      version: Number(row?.version ?? 0),
      updatedAt: row?.updated_at ?? null,
      updatedBy: row?.updated_by ?? null,
    } };
  });
  app.put(path, async (request, reply) => {
    const email = await requireAdmin(request, reply, admin);
    if (!email) return reply;
    const input = updateSchema.safeParse(request.body);
    if (!input.success) {
      return reply.code(422).send({ detail: "Expected session_id or null and a nonnegative expectedVersion" });
    }

    const sql = await options.resolveSql();
    const { session_id, expectedVersion } = input.data;
    if (session_id !== null) {
      const [session] = await sql`
        SELECT 1 FROM sessions WHERE session_id = ${session_id}
          AND metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb
      `;
      if (!session) return reply.code(422).send({ detail: "The session must exist with persistent mode enabled" });
    }

    // Keep the version on clear so a stale writer cannot recreate the setting.
    const value = sql.json(session_id === null ? {} : { session_id });
    const [row] = expectedVersion === 0
      ? await sql`
        INSERT INTO system_settings (setting_key, value, updated_by)
        VALUES ('coordinator', ${value}, ${email})
        ON CONFLICT (setting_key) DO NOTHING RETURNING version, updated_at, updated_by
      `
      : await sql`
        UPDATE system_settings SET value = ${value}, version = version + 1,
          updated_at = NOW(), updated_by = ${email}
        WHERE setting_key = 'coordinator' AND version = ${expectedVersion}
        RETURNING version, updated_at, updated_by
      `;
    if (!row) return reply.code(409).send({ detail: "The coordinator setting changed. Reload before saving." });
    return { settings: {
      key: "coordinator", session_id, version: Number(row.version),
      updatedAt: row.updated_at, updatedBy: row.updated_by,
    } };
  });
}
