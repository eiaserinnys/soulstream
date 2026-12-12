import type { FastifyInstance, FastifyReply } from "fastify";

import type { ArchiveRunResult } from "../archive/archive_run.js";
import { ArchiveRunSettingsError, type ArchiveRunSettingsView } from "../archive/run_settings.js";
import type { ArchiveRunStatusView } from "../archive/run_service.js";
import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";

export type ArchiveRunProvider = AdminAccessProvider & {
  getSettings(): Promise<ArchiveRunSettingsView>;
  updateSettings(value: unknown, expectedVersion: number, actor: string): Promise<ArchiveRunSettingsView>;
  runNow(input: { dryRun?: unknown; maxSessions?: unknown }): Promise<{ status: "completed" | "started"; result?: ArchiveRunResult }>;
  verifyNow(input: { sample?: unknown }): Promise<{ status: "started" }>;
  getStatus(): Promise<ArchiveRunStatusView>;
};

export const archiveRunRouteAuthRequirements = {
  "GET /api/admin/settings/archive-run": true,
  "PUT /api/admin/settings/archive-run": true,
  "POST /api/admin/archive/runs": true,
  "POST /api/admin/archive/verify": true,
  "GET /api/admin/archive/status": true,
};

export function registerArchiveRunRoutes(app: FastifyInstance, provider: ArchiveRunProvider): void {
  const settingsUrl = "/api/admin/settings/archive-run";
  app.get(settingsUrl, async (request, reply) => {
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
    try { return await provider.getSettings(); } catch (error) { return safeError(reply, error); }
  });
  app.put(settingsUrl, async (request, reply) => {
    const actor = await requireAdmin(request, reply, provider); if (actor === undefined) return reply;
    const body = request.body as { value?: unknown; expectedVersion?: number } | null;
    try { return await provider.updateSettings(body?.value, body?.expectedVersion as number, actor); }
    catch (error) { return safeError(reply, error); }
  });
  app.post("/api/admin/archive/runs", async (request, reply) => {
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
    const body = request.body as { dryRun?: unknown; maxSessions?: unknown } | null;
    try {
      const outcome = await provider.runNow({ dryRun: body?.dryRun, maxSessions: body?.maxSessions });
      if (outcome.status === "started") return reply.code(202).send(outcome);
      return reply.code(200).send(outcome.result ?? outcome);
    } catch (error) { return safeError(reply, error); }
  });
  app.post("/api/admin/archive/verify", async (request, reply) => {
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
    const body = request.body as { sample?: unknown } | null;
    try { return reply.code(202).send(await provider.verifyNow({ sample: body?.sample })); }
    catch (error) { return safeError(reply, error); }
  });
  app.get("/api/admin/archive/status", async (request, reply) => {
    if (await requireAdmin(request, reply, provider) === undefined) return reply;
    try { return await provider.getStatus(); } catch (error) { return safeError(reply, error); }
  });
}

function safeError(reply: FastifyReply, error: unknown) {
  const known = error instanceof ArchiveRunSettingsError ? error
    : new ArchiveRunSettingsError(503, "archive_run_unavailable", "Archive runs are unavailable");
  return reply.code(known.statusCode).send({ detail: { error: { code: known.code, message: known.message } } });
}
