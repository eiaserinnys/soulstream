import type { FastifyInstance, FastifyReply } from "fastify";
import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";
import { ArchiveSettingsError, type createArchiveStorageSettings } from "../archive/settings.js";

export type ArchiveStorageProvider = AdminAccessProvider & Pick<ReturnType<typeof createArchiveStorageSettings>, "getSettings" | "updateSettings" | "check">;
export const archiveStorageRouteAuthRequirements = {
  "GET /api/admin/settings/archive-storage": true,
  "PUT /api/admin/settings/archive-storage": true,
  "POST /api/admin/settings/archive-storage/check": true,
};
export function registerArchiveStorageRoutes(app: FastifyInstance, provider: ArchiveStorageProvider): void {
  const url = "/api/admin/settings/archive-storage";
  app.get(url, async (request, reply) => {
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
    try { return await provider.getSettings(); } catch (error) { return safeError(reply, error); }
  });
  app.put(url, async (request, reply) => {
    const actor = await requireAdmin(request, reply, provider); if (actor === undefined) return reply;
    const body = request.body as { value?: unknown; expectedVersion?: number } | null;
    try { return await provider.updateSettings(body?.value, body?.expectedVersion as number, actor); }
    catch (error) { return safeError(reply, error); }
  });
  app.post(`${url}/check`, async (request, reply) => {
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
    const body = request.body as { value?: unknown } | null;
    try { return await provider.check(body?.value); } catch (error) { return safeError(reply, error); }
  });
}
function safeError(reply: FastifyReply, error: unknown) {
  const known = error instanceof ArchiveSettingsError ? error : new ArchiveSettingsError(503, "archive_storage_unavailable", "Archive storage settings are unavailable");
  return reply.code(known.statusCode).send({ detail: { error: { code: known.code, message: known.message }, ...(known.result ?? {}) } });
}
