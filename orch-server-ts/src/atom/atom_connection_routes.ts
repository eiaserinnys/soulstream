import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requireAdmin, type AdminAccessProvider } from "../admin/admin_access.js";
import { ATOM_ADMIN_ROUTE_ROOT as path } from "../contract/route_registry.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { AtomAdminError, createAtomAdminClient } from "./atom_admin_client.js";
import { AtomConnectionConflict, createAtomConnectionRepository } from "./atom_connection_repository.js";

export const atomConnectionRequirements = {
  [`GET ${path}`]: true,
  [`GET ${path}/branches`]: true,
  [`PUT ${path}/connection`]: true,
  [`DELETE ${path}/connection`]: true,
  [`PUT ${path}/mapping`]: true,
  [`DELETE ${path}/mapping`]: true,
} as const;

export type AtomConnectionDependencies = {
  sql: () => Promise<LivePostgresSql>;
  config: () => Promise<{ atom_enabled: boolean; atom_server_url: string }>;
};

const version = z.number().int().positive();
const nodeId = z.string().uuid();
const setup = z.object({
  version: version.nullable(),
  key: z.string().trim().min(1).max(1024).regex(/^[!-~]+$/),
});
const disconnect = z.object({ version });
const mapping = z.object({
  version, branchId: nodeId, ancestorIds: z.array(nodeId), folderId: z.string().min(1),
  previousBranchId: nodeId.optional(),
});
const unmap = z.object({ version, branchId: nodeId });

export function registerAtomConnectionRoutes(
  app: FastifyInstance,
  access: AdminAccessProvider,
  dependencies: AtomConnectionDependencies,
) {
  function route<T>(
    method: "GET" | "PUT" | "DELETE",
    url: string,
    schema: z.ZodType<T>,
    run: (input: T, ctx: Awaited<ReturnType<typeof context>>, reply: FastifyReply) => Promise<unknown>,
  ) {
    app.route({ method, url, handler: async (request, reply) => {
      const email = await requireAdmin(request, reply, access);
      if (!email) return reply;
      const input = schema.safeParse(method === "GET" ? request.query : request.body);
      if (!input.success) return reply.code(400).send({ code: "invalid_input" });
      try {
        return await run(input.data, await context(email), reply);
      } catch (error) {
        if (error instanceof AtomConnectionConflict) {
          return reply.code(409).send({ code: error.reason });
        }
        if (error instanceof AtomAdminError) {
          const status = error.reason === "refused" ? 422 : error.reason === "disconnected" ? 409 : 502;
          return reply.code(status).send({ code: error.reason });
        }
        // Never serialize upstream or database errors. They can contain the submitted key.
        request.log.error("Atom connection operation failed");
        return reply.code(500).send({ code: "operation_failed" });
      }
    } });
  }

  async function context(email: string) {
    const config = await dependencies.config();
    const serverUrl = config.atom_server_url.trim().replace(/\/+$/, "");
    const enabled = config.atom_enabled && Boolean(serverUrl);
    const repo = createAtomConnectionRepository(await dependencies.sql());
    return { email, enabled, serverUrl, repo, client: createAtomAdminClient(serverUrl, () => repo.readKey(serverUrl)) };
  }

  route("GET", path, z.object({}), async (_, { enabled, serverUrl, repo, client }) => {
    const current = await repo.connection();
    const base = { enabled, version: current?.version ?? null };
    if (!enabled || !current || current.server_url !== serverUrl) {
      return { ...base, state: current && enabled ? "server_changed" : "disconnected" };
    }
    const { folders, mappings, issuers } = await repo.catalog();
    const catalog = { ...base, folders, mappings };
    let status;
    try {
      status = await client.status();
    } catch (error) {
      if (!(error instanceof AtomAdminError)) throw error;
      return { ...catalog, state: "unavailable" };
    }
    return {
      ...catalog, state: "connected",
      issuer: status.oidc_issuer === null ? "none" :
        issuers.some(({ issuer }) => issuer === status.oidc_issuer) ? "same" : "different",
    };
  });

  route("GET", path + "/branches", z.object({ parent: nodeId.optional() }), async ({ parent }, ctx, reply) => {
    if (!ctx.enabled) return reply.code(409).send({ code: "disabled" });
    return ctx.client.branches(parent);
  });

  route("PUT", path + "/connection", setup, async ({ version, key }, ctx, reply) => {
    if (!ctx.enabled) return reply.code(409).send({ code: "disabled" });
    await ctx.client.status(key);
    await ctx.repo.save(version, ctx.email, ctx.serverUrl, key);
    return reply.code(204).send();
  });

  route("DELETE", path + "/connection", disconnect, async ({ version }, ctx, reply) => {
    await ctx.repo.disconnect(version, ctx.email);
    return reply.code(204).send();
  });

  route("PUT", path + "/mapping", mapping, async (input, ctx, reply) => {
    if (!ctx.enabled) return reply.code(409).send({ code: "disabled" });
    const branch = await ctx.client.resolveBranch(input.branchId, input.ancestorIds);
    if (!branch) return reply.code(409).send({ code: "branch_missing" });
    await ctx.repo.map(input.version, ctx.email, ctx.serverUrl, { id: branch.id, title: branch.label }, input.folderId, input.previousBranchId);
    return reply.code(204).send();
  });

  route("DELETE", path + "/mapping", unmap, async ({ version, branchId }, ctx, reply) => {
    await ctx.repo.unmap(version, ctx.email, branchId);
    return reply.code(204).send();
  });
}
