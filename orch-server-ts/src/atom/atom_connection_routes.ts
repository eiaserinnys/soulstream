import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requireAdmin, type AdminAccessProvider } from "../admin/admin_access.js";
import { ATOM_ADMIN_ROUTE_ROOT as path } from "../contract/route_registry.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { AtomAdminError, createAtomAdminClient } from "./atom_admin_client.js";
import { AtomConnectionConflict, createAtomConnectionRepository } from "./atom_connection_repository.js";
import { readAtomPermissionSnapshot } from "./atom_permission_description.js";
import { AtomPermissionError, sendAtomPermissionDescription } from "./atom_permission_sync.js";
import { recordChange } from "../audit/audit_writer.js";

export const atomConnectionRequirements = {
  [`GET ${path}`]: true,
  [`GET ${path}/branches`]: true,
  [`PUT ${path}/connection`]: true,
  [`DELETE ${path}/connection`]: true,
  [`PUT ${path}/mapping`]: true,
  [`DELETE ${path}/mapping`]: true,
  [`POST ${path}/sync/preview`]: true,
  [`POST ${path}/sync/apply`]: true,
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
const syncInput = z.object({ takeOverSubjects: z.array(nodeId).default([]) });
const applyInput = syncInput.extend({
  version, fingerprint: z.string().regex(/^[a-f0-9]{64}$/), acknowledged: z.boolean(),
});

export function registerAtomConnectionRoutes(
  app: FastifyInstance,
  access: AdminAccessProvider,
  dependencies: AtomConnectionDependencies,
  issuer?: string,
) {
  function route<T>(
    method: "GET" | "PUT" | "DELETE" | "POST",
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
        if (error instanceof AtomPermissionError) {
          return reply.code(error.reason === "apply_uncertain" ? 502 : 409).send({ code: error.reason });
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
    const sql = await dependencies.sql();
    const repo = createAtomConnectionRepository(sql);
    return { email, enabled, serverUrl, sql, repo, client: createAtomAdminClient(serverUrl, () => repo.readKey(serverUrl)) };
  }

  route("GET", path, z.object({}), async (_, { enabled, serverUrl, repo, client }) => {
    const current = await repo.connection();
    const base = { enabled, version: current?.version ?? null };
    if (!enabled || !current || current.server_url !== serverUrl) {
      return { ...base, state: current && enabled ? "server_changed" : "disconnected" };
    }
    const { folders, mappings, issuers } = await repo.catalog();
    const catalog = { ...base, folders, mappings, lastSyncAt: current.last_success_at ?? null };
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
        (issuer ? status.oidc_issuer === issuer : issuers.some(row => row.issuer === status.oidc_issuer)) ? "same" : "different",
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

  async function prepareSync(ctx: Awaited<ReturnType<typeof context>>, subjects: string[]) {
    const key = ctx.enabled ? await ctx.repo.readKey(ctx.serverUrl) : undefined;
    if (!key) throw new AtomAdminError("disconnected");
    const client = createAtomAdminClient(ctx.serverUrl, async () => key);
    const tree = await client.branchTree();
    const snapshot = await readAtomPermissionSnapshot(
      ctx.sql, issuer ?? "", new Map([...tree].map(([id, branch]) => [id, branch.ancestorIds])), new Set(subjects),
    );
    return { ...snapshot, tree, key, client };
  }

  async function sync(input: z.infer<typeof syncInput> | z.infer<typeof applyInput>, ctx: Awaited<ReturnType<typeof context>>, reply: FastifyReply) {
    const snapshot = await prepareSync(ctx, input.takeOverSubjects);
    if (snapshot.connection?.server_url !== ctx.serverUrl || snapshot.connection.admin_key !== snapshot.key) {
      return reply.code(409).send({ code: "stale_version" });
    }
    if (!snapshot.mappings.length) return reply.code(409).send({ code: "no_mappings" });
    if (!issuer || (await snapshot.client.status()).oidc_issuer !== issuer) {
      return reply.code(409).send({ code: "issuer_mismatch" });
    }
    const preview = await sendAtomPermissionDescription(ctx.serverUrl, snapshot.key, snapshot.description);
    const folders = new Map(snapshot.mappings.map(mapping => [mapping.branchId, mapping.folderName]));
    const details = {
      version: snapshot.connection.version,
      branches: [...snapshot.tree.values()].map(({ id, label }) => ({
        id, label, folder: folders.get(id),
      })),
    };
    if (!("fingerprint" in input)) return { ...preview, ...details };
    if (input.version !== details.version || input.fingerprint !== preview.preview.fingerprint) {
      return { ...preview, ...details, state: "changed" };
    }
    if (!input.acknowledged && (preview.preview.changes.some(change => change.direction === "loss") ||
      preview.preview.everyone.some(change => change.before !== "none" && change.after === "none"))) {
      return reply.code(409).send({ code: "acknowledgment_required" });
    }
    if (!ctx.sql.begin) throw new Error("Atom sync requires database transactions");
    return ctx.sql.begin(async tx => {
      const [current] = await tx<{ version: number }[]>`
        SELECT version FROM atom_connection FOR UPDATE NOWAIT`;
      if (current?.version !== details.version) throw new AtomConnectionConflict("stale_version");
      const result = await sendAtomPermissionDescription(ctx.serverUrl, snapshot.key, snapshot.description, input.fingerprint);
      if (result.state !== "applied") return { ...result, ...details };
      const at = new Date();
      await tx`UPDATE atom_connection SET last_success_at = ${at}, last_applied_fingerprint = ${input.fingerprint}`;
      const [actor] = await tx<{ id: string }[]>`SELECT id FROM users WHERE lower(email) = ${ctx.email}`;
      await recordChange(tx, {
        action: "atom.permissions.apply", channel: "web", userId: actor?.id, itemKind: "atom_connection",
        reason: JSON.stringify({
          accessChanges: result.preview.changes.length, accounts: result.preview.accounts.length,
          retained: result.preview.retained.length, problems: result.preview.problems.length,
        }),
      });
      return { ...result, ...details, at };
    }).catch((error: unknown) => {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "55P03") {
        throw new AtomPermissionError("sync_running");
      }
      if (error instanceof AtomPermissionError || error instanceof AtomAdminError || error instanceof AtomConnectionConflict) throw error;
      throw new AtomPermissionError("apply_uncertain");
    });
  }

  route("POST", path + "/sync/preview", syncInput, sync);
  route("POST", path + "/sync/apply", applyInput, sync);
}
