import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { requireAdmin, type AdminAccessProvider } from "../admin/admin_access.js";
import { ATOM_ADMIN_ROUTE_ROOT as path } from "../contract/route_registry.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { AtomAdminError, createAtomAdminClient } from "./atom_admin_client.js";
import { AtomConnectionConflict, createAtomConnectionRepository } from "./atom_connection_repository.js";
import { readAtomPermissionSnapshot, readAtomPermissionSnapshotInTransaction } from "./atom_permission_description.js";
import { AtomPermissionError, sendAtomPermissionDescription } from "./atom_permission_sync.js";
import { adoptionRecord, importPreview, readAtomImportPlan, saveAtomImport } from "./atom_permission_import.js";
import {
  describeProfileKeys, ensureProfileKeys, finishProfileKeys, losesBySwitch, planProfileKeys,
  readAtomProfiles, reportProfileKeys, sameApartFrom,
} from "./atom_profile_keys.js";
import { createMcpCentralService } from "../mcp_central/service.js";
import { recordChange } from "../audit/audit_writer.js";

export const atomConnectionRequirements = {
  [`GET ${path}`]: true,
  [`GET ${path}/branches`]: true,
  [`PUT ${path}/connection`]: true,
  [`DELETE ${path}/connection`]: true,
  [`PUT ${path}/mapping`]: true,
  [`DELETE ${path}/mapping`]: true,
  [`PUT ${path}/profile-key`]: true,
  [`POST ${path}/import/preview`]: true,
  [`POST ${path}/import/apply`]: true,
  [`POST ${path}/import/skip`]: true,
  [`POST ${path}/sync/preview`]: true,
  [`POST ${path}/sync/apply`]: true,
} as const;

export type AtomConnectionDependencies = {
  sql: () => Promise<LivePostgresSql>;
  config: () => Promise<{ atom_enabled: boolean; atom_server_url: string }>;
  /** Sends changed MCP profiles to the nodes. */
  mcpConfigChanged?: () => void;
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
const profileKey = z.object({ version: version.nullable(), profileId: z.string().min(1) }).and(z.union([
  z.object({ enabled: z.literal(false) }),
  z.object({ enabled: z.literal(true), follow: z.union([
    z.object({ kind: z.literal("nobody") }),
    z.object({ kind: z.enum(["user", "group"]), id: nodeId }),
  ]) }),
]));
const importInput = z.object({
  excluded: z.array(z.object({ userId: nodeId, folderId: z.string().min(1) })).default([]),
});
const importApply = importInput.extend({ version, fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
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
  const mcp = createMcpCentralService({ resolveSql: dependencies.sql });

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
          return reply.code(error.reason === "apply_uncertain" || error.reason === "key_switch_failed" ? 502 : 409).send({ code: error.reason });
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

  route("GET", path, z.object({}), async (_, { enabled, serverUrl, sql, repo, client }) => {
    const current = await repo.connection();
    const profiles = await readAtomProfiles(sql);
    const base = { enabled, version: current?.version ?? null, profiles };
    if (!enabled || !current || current.server_url !== serverUrl) {
      // Without a connection a profile can only be turned off.
      return { ...base, profiles: profiles.filter(profile => profile.enabled || profile.serverId), state: current && enabled ? "server_changed" : "disconnected" };
    }
    const { folders, mappings, issuers, people, groups } = await repo.catalog();
    const catalog = { ...base, folders, people, groups, mappings, importDecision: current.import_decision, handoverPending: current.handover_pending, lastSyncAt: current.last_success_at ?? null };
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

  route("PUT", path + "/profile-key", profileKey, async ({ version, profileId, ...choice }, ctx, reply) => {
    if (choice.enabled && !ctx.enabled) return reply.code(409).send({ code: "disabled" });
    await ctx.repo.setProfileKey(version, ctx.email, profileId, choice);
    return reply.code(204).send();
  });

  async function prepareImport(
    input: z.infer<typeof importInput> | z.infer<typeof importApply>,
    ctx: Awaited<ReturnType<typeof context>>, reply: FastifyReply,
  ) {
    const key = ctx.enabled ? await ctx.repo.readKey(ctx.serverUrl) : undefined;
    if (!key) throw new AtomAdminError("disconnected");
    const current = await ctx.repo.connection();
    if (!current || current.server_url !== ctx.serverUrl) throw new AtomConnectionConflict("stale_version");
    if (current.import_decision) return reply.code(409).send({ code: "import_decided" });
    if (!await ctx.repo.hasMappings()) return reply.code(409).send({ code: "no_mappings" });
    const client = createAtomAdminClient(ctx.serverUrl, async () => key);
    if (!issuer || (await client.status()).oidc_issuer !== issuer) {
      return reply.code(409).send({ code: "issuer_mismatch" });
    }
    const [people, grants, tree] = await Promise.all([client.people(), client.grants(), client.branchTree()]);
    const ancestors = new Map([...tree].map(([id, branch]) => [id, branch.ancestorIds]));
    const excluded = new Map<string, Set<string>>();
    for (const item of input.excluded) {
      const folders = excluded.get(item.userId) ?? new Set<string>();
      folders.add(item.folderId);
      excluded.set(item.userId, folders);
    }
    return ctx.sql.begin!(async tx => {
      await tx`SET TRANSACTION ISOLATION LEVEL SERIALIZABLE`;
      const [connection] = await tx<{ version: number; import_decision: string | null; admin_key: string }[]>`
        SELECT version, import_decision, admin_key FROM atom_connection
        WHERE server_url = ${ctx.serverUrl} FOR UPDATE`;
      if (!connection || connection.admin_key !== key || connection.version !== current.version) {
        throw new AtomConnectionConflict("stale_version");
      }
      if (connection.import_decision) return reply.code(409).send({ code: "import_decided" });
      const plan = await readAtomImportPlan(tx, issuer, people, grants, ancestors, excluded);
      const adopt = plan.people.flatMap(person => person.handovers.map(adoptionRecord));
      const closures: { userId: string; folderId: string; branch: string }[] = [];
      if (excluded.size && adopt.length) {
        const imports = new Map(plan.people.map(person => [person.userId, person]));
        const prospective = await readAtomPermissionSnapshotInTransaction(tx, issuer, ancestors, new Set(),
          (userId, grants) => {
            const person = imports.get(userId);
            if (!person?.entries.size) return grants;
            const roleId = person.roleId ?? "atom-import";
            return [
              ...grants.filter(grant => grant.role_id !== roleId || grant.resource_id === null ||
                !person.entries.has(grant.resource_id)),
              ...Array.from(person.entries, ([resource_id, level]) => ({ role_id: roleId, resource_id, level })),
            ];
          });
        const effects = await sendAtomPermissionDescription(ctx.serverUrl, key, { ...prospective.description, adopt });
        const mappings = new Map(prospective.mappings.map(mapping => [mapping.branchId, mapping]));
        for (const change of effects.preview.changes) {
          if (change.subject !== "user" || change.before === "none" || change.after !== "none") continue;
          const userId = change.identity_subject ?? people.find(person => person.id === change.id)?.identities
            .find(link => link.confirmed && link.issuer === issuer)?.subject;
          const mapping = mappings.get(change.node_id);
          if (userId && mapping && excluded.get(userId)?.has(mapping.folderId)) {
            closures.push({ userId, folderId: mapping.folderId, branch: mapping.branchTitle });
          }
        }
      }
      const calculated = importPreview(connection.version, plan, [people, grants, [...ancestors], closures]);
      const emails = new Map(people.map(person => [person.id, person.email]));
      const retained = calculated.retained.map(row => ({
        ...row, branch: tree.get(row.grant.node_id)?.label,
        principal: row.grant.user_id ? emails.get(row.grant.user_id) : row.grant.group_id ?? row.grant.key_id,
      }));
      const autoComplete = calculated.empty && retained.length === 0 && closures.length === 0 &&
        calculated.people.every(person => person.closed.length === 0);
      const preview = { ...calculated, closures, retained, autoComplete };
      if (!("fingerprint" in input)) return { state: "preview", ...preview };
      if (input.version !== preview.version || input.fingerprint !== preview.fingerprint) {
        return { state: "changed", ...preview };
      }
      const [actor] = await tx<{ id: string }[]>`SELECT id FROM users WHERE lower(email) = ${ctx.email}`;
      if (!actor) return reply.code(403).send({ code: "forbidden" });
      await saveAtomImport(tx, actor.id, plan);
      await tx`UPDATE atom_connection SET import_decision = 'imported',
        import_decided_at = now(), import_decided_by = ${actor.id},
        version = nextval('atom_connection_version_seq')`;
      await recordChange(tx, { action: "atom.permissions.import", channel: "web",
        userId: actor.id, itemKind: "atom_connection" });
      return { state: "imported", ...preview };
    });
  }

  route("POST", path + "/import/preview", importInput, prepareImport);
  route("POST", path + "/import/apply", importApply, prepareImport);
  route("POST", path + "/import/skip", disconnect, async ({ version }, ctx, reply) => {
    if (!ctx.enabled) throw new AtomAdminError("disconnected");
    return ctx.sql.begin!(async tx => {
      const [actor] = await tx<{ id: string }[]>`SELECT id FROM users WHERE lower(email) = ${ctx.email}`;
      if (!actor) return reply.code(403).send({ code: "forbidden" });
      const rows = await tx`UPDATE atom_connection SET import_decision = 'skipped',
        import_decided_at = now(), import_decided_by = ${actor.id},
        version = nextval('atom_connection_version_seq')
        WHERE version = ${version} AND server_url = ${ctx.serverUrl} AND import_decision IS NULL RETURNING version`;
      if (!rows.length) throw new AtomConnectionConflict("stale_version");
      await recordChange(tx, { action: "atom.permissions.import_skip", channel: "web",
        userId: actor.id, itemKind: "atom_connection" });
      return { state: "skipped", version: rows[0]!.version };
    });
  });

  async function sync(input: z.infer<typeof syncInput> | z.infer<typeof applyInput>, ctx: Awaited<ReturnType<typeof context>>, reply: FastifyReply) {
    const key = ctx.enabled ? await ctx.repo.readKey(ctx.serverUrl) : undefined;
    if (!key) throw new AtomAdminError("disconnected");
    if (!await ctx.repo.hasMappings()) return reply.code(409).send({ code: "no_mappings" });
    const client = createAtomAdminClient(ctx.serverUrl, async () => key);
    if (!issuer || (await client.status()).oidc_issuer !== issuer) {
      return reply.code(409).send({ code: "issuer_mismatch" });
    }
    const tree = await client.branchTree();
    const snapshot = await readAtomPermissionSnapshot(
      ctx.sql, issuer, new Map([...tree].map(([id, branch]) => [id, branch.ancestorIds])), new Set(input.takeOverSubjects),
    );
    if (snapshot.connection?.server_url !== ctx.serverUrl || snapshot.connection.admin_key !== key) {
      return reply.code(409).send({ code: "stale_version" });
    }
    if (!snapshot.connection.import_decision) return reply.code(409).send({ code: "import_required" });
    if (!snapshot.mappings.length) return reply.code(409).send({ code: "no_mappings" });
    const profileKeys = await planProfileKeys(ctx.sql, client, snapshot.profiles);
    const describe = () => ({ ...snapshot.description, keys: describeProfileKeys(profileKeys) });
    const report = async <T extends Awaited<ReturnType<typeof sendAtomPermissionDescription>>>(response: T) =>
      ({ ...response, ...await reportProfileKeys(client, profileKeys, response.preview) });
    const atom = await sendAtomPermissionDescription(ctx.serverUrl, key, describe());
    const preview = await report(atom);
    const folders = new Map(snapshot.mappings.map(mapping => [mapping.branchId, mapping.folderName]));
    const details = {
      version: snapshot.connection.version,
      branches: [...tree.values()].map(({ id, label }) => ({
        id, label, folder: folders.get(id),
      })),
    };
    if (!("fingerprint" in input)) return { ...preview, ...details };
    if (input.version !== details.version || input.fingerprint !== preview.preview.fingerprint) {
      return { ...preview, ...details, state: "changed" };
    }
    if (!input.acknowledged && (preview.preview.changes.some(change => change.direction === "loss") ||
      preview.keys.some(losesBySwitch) ||
      preview.preview.everyone.some(change => change.before !== "none" && change.after === "none"))) {
      return reply.code(409).send({ code: "acknowledgment_required" });
    }
    if (!ctx.sql.begin) throw new Error("Atom sync requires database transactions");
    return ctx.sql.begin(async tx => {
      // Holds back edits on this page and other syncs until this one is done.
      await tx`LOCK TABLE atom_connection IN ROW EXCLUSIVE MODE NOWAIT`;
      const [current] = await tx<{ version: number }[]>`
        SELECT version FROM atom_connection FOR UPDATE NOWAIT`;
      if (current?.version !== details.version) throw new AtomConnectionConflict("stale_version");

      let { fingerprint } = atom.preview;
      const changed = () => dependencies.mcpConfigChanged?.();
      const created = await ensureProfileKeys(ctx.sql, client, mcp, profileKeys, changed);
      if (created.size) {
        // Atom's state now has the new keys. Everything else must still be what the Admin confirmed.
        const fresh = await sendAtomPermissionDescription(ctx.serverUrl, key, describe());
        if (!sameApartFrom(created, atom.preview, fresh.preview)) {
          return { ...await report(fresh), ...details, state: "changed" };
        }
        fingerprint = fresh.preview.fingerprint;
      }
      const applied = await sendAtomPermissionDescription(ctx.serverUrl, key, describe(), fingerprint);
      if (applied.state !== "applied") return { ...await report(applied), ...details };
      const result = { ...applied, ...preview, state: "applied" as const };

      // Atom has the permissions, so what follows must be saved even if a profile can't be switched.
      const switched = await finishProfileKeys(client, mcp, profileKeys, changed)
        .then(() => true, () => false);
      if (snapshot.description.adopt?.length) {
        await tx`DELETE FROM atom_import_handovers WHERE kind = 'grant'`;
        await tx`UPDATE atom_connection SET version = nextval('atom_connection_version_seq')`;
      }
      if (!switched) return undefined;
      const at = new Date();
      await tx`UPDATE atom_connection SET last_success_at = ${at}, last_applied_fingerprint = ${input.fingerprint}`;
      const [actor] = await tx<{ id: string }[]>`SELECT id FROM users WHERE lower(email) = ${ctx.email}`;
      await recordChange(tx, {
        action: "atom.permissions.apply", channel: "web", userId: actor?.id, itemKind: "atom_connection",
        reason: JSON.stringify({
          accessChanges: result.preview.changes.length, accounts: result.preview.accounts.length,
          retained: result.preview.retained.length, keys: result.keys.length, problems: result.preview.problems.length,
        }),
      });
      return { ...result, ...details, at };
    }).catch((error: unknown) => {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "55P03") {
        throw new AtomPermissionError("sync_running");
      }
      if (error instanceof AtomPermissionError || error instanceof AtomAdminError || error instanceof AtomConnectionConflict) throw error;
      throw new AtomPermissionError("apply_uncertain");
    }).then(result => {
      if (!result) throw new AtomPermissionError("key_switch_failed");
      return result;
    });
  }

  route("POST", path + "/sync/preview", syncInput, sync);
  route("POST", path + "/sync/apply", applyInput, sync);
}
