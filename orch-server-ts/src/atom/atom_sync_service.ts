import { createHash } from "node:crypto";
import { recordChange } from "../audit/audit_writer.js";
import { createMcpCentralService } from "../mcp_central/service.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { AtomAdminError, createAtomAdminClient } from "./atom_admin_client.js";
import { AtomConnectionConflict, createAtomConnectionRepository } from "./atom_connection_repository.js";
import { readAtomPermissionSnapshot } from "./atom_permission_description.js";
import { AtomPermissionError, sendAtomPermissionDescription } from "./atom_permission_sync.js";
import {
  describeProfileKeys, ensureProfileKeys, finishProfileKeys, losesBySwitch, planProfileKeys,
  reportProfileKeys, sameApartFrom,
} from "./atom_profile_keys.js";

export class AtomSyncConflict extends Error {
  constructor(readonly reason: string) { super(reason); }
}

type AtomSyncInput = { takeOverSubjects: string[] } & (
  Record<never, never> | { version: number; fingerprint: string; acknowledged: boolean } |
  { version: number; automatic: true; baseline: string }
);
type AtomSyncContext = {
  enabled: boolean; serverUrl: string; sql: LivePostgresSql;
  repo: ReturnType<typeof createAtomConnectionRepository>; email?: string;
};

export function localAtomFingerprint(snapshot: Awaited<ReturnType<typeof readAtomPermissionSnapshot>>) {
  const people = snapshot.description.people.map(({ take_over: _, ...person }) => person);
  const keys = snapshot.profiles.filter(profile => profile.enabled).map(profile => ({
    agentId: profile.agentId, name: profile.name, wholeTree: profile.wholeTree, grants: profile.grants,
    // An idle profile becomes eligible when its Atom entry is restored.
    hasAtomEntry: profile.current !== "none",
  }));
  return createHash("sha256").update(JSON.stringify({ people, keys })).digest("hex");
}

const syncing = new WeakSet<LivePostgresSql>();

export function createAtomPermissionSync(
  dependencies: { sql: () => Promise<LivePostgresSql>; mcpConfigChanged?: () => void },
  issuer: string | undefined,
) {
  const mcp = createMcpCentralService({ resolveSql: dependencies.sql });
  return async function sync(input: AtomSyncInput, ctx: AtomSyncContext) {
    if (syncing.has(ctx.sql)) throw new AtomPermissionError("sync_running");
    syncing.add(ctx.sql);
    try {
      return await runSync(input, ctx);
    } finally {
      syncing.delete(ctx.sql);
    }
  };

  async function runSync(input: AtomSyncInput, ctx: AtomSyncContext) {
    const automatic = "automatic" in input;
    if ("automatic" in input) {
      const [current] = await ctx.sql<{ version: number; sync_local_fingerprint: string }[]>`
        SELECT version, sync_local_fingerprint FROM atom_connection WHERE auto_sync`;
      if (current?.version !== input.version || current.sync_local_fingerprint !== input.baseline) {
        throw new AtomConnectionConflict("stale_version");
      }
    }
    const key = ctx.enabled ? await ctx.repo.readKey(ctx.serverUrl) : undefined;
    if (!key) throw new AtomAdminError("disconnected");
    if (!await ctx.repo.hasMappings()) throw new AtomSyncConflict("no_mappings");
    const client = createAtomAdminClient(ctx.serverUrl, async () => key);
    if (!issuer || (await client.status()).oidc_issuer !== issuer) {
      throw new AtomSyncConflict("issuer_mismatch");
    }
    const tree = await client.branchTree();
    const ancestors = [...tree].map(([id, branch]) => [id, branch.ancestorIds, branch.label] as const);
    const snapshot = await readAtomPermissionSnapshot(
      ctx.sql, issuer, new Map(ancestors.map(([id, parents]) => [id, parents])), new Set(input.takeOverSubjects),
    );
    if (snapshot.connection?.server_url !== ctx.serverUrl || snapshot.connection.admin_key !== key) {
      throw new AtomSyncConflict("stale_version");
    }
    if (!snapshot.connection.import_decision) throw new AtomSyncConflict("import_required");
    if (!snapshot.mappings.length) throw new AtomSyncConflict("no_mappings");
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
    if (!("fingerprint" in input) && !("automatic" in input)) return { ...preview, ...details };
    if (input.version !== details.version || ("fingerprint" in input && input.fingerprint !== preview.preview.fingerprint)) {
      return { ...preview, ...details, state: "changed" };
    }
    if ("acknowledged" in input && !input.acknowledged && (preview.preview.changes.some(change => change.direction === "loss") ||
      preview.keys.some(losesBySwitch) ||
      preview.preview.everyone.some(change => change.before !== "none" && change.after === "none"))) {
      throw new AtomSyncConflict("acknowledgment_required");
    }
    if (!ctx.sql.begin) throw new Error("Atom sync requires database transactions");
    return ctx.sql.begin(async tx => {
      const [lock] = await tx<{ acquired: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(18491, hashtext(current_schema())) AS acquired`;
      if (!lock?.acquired) throw new AtomPermissionError("sync_running");
      if (!automatic) await tx`LOCK TABLE atom_connection IN ROW EXCLUSIVE MODE NOWAIT`;
      const [current] = automatic
        ? await tx<{ version: number }[]>`SELECT version FROM atom_connection WHERE auto_sync`
        : await tx<{ version: number }[]>`SELECT version FROM atom_connection FOR UPDATE NOWAIT`;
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
      if (automatic) {
        const [latest] = await tx<{ version: number }[]>`SELECT version FROM atom_connection WHERE auto_sync`;
        if (latest?.version !== details.version) throw new AtomConnectionConflict("stale_version");
      }
      const applied = await sendAtomPermissionDescription(ctx.serverUrl, key, describe(), fingerprint);
      if (applied.state !== "applied") return { ...await report(applied), ...details };
      const result = { ...applied, ...preview, state: "applied" as const };

      // Atom has the permissions, so what follows must be saved even if a profile can't be switched.
      const switched = await finishProfileKeys(client, mcp, profileKeys, changed)
        .then(() => true, () => false);
      if (!automatic && snapshot.description.adopt?.length) {
        await tx`DELETE FROM atom_import_handovers WHERE kind = 'grant'`;
        await tx`UPDATE atom_connection SET version = nextval('atom_connection_version_seq')`;
      }
      if (automatic || switched) {
        const [actor] = automatic ? [] : await tx<{ id: string }[]>`SELECT id FROM users WHERE lower(email) = ${ctx.email}`;
        await recordChange(tx, {
          action: automatic ? "atom.permissions.auto_apply" : "atom.permissions.apply", channel: automatic ? "system" : "web",
          userId: actor?.id, itemKind: "atom_connection", result: switched ? "allowed" : "failed",
          reason: JSON.stringify({
            accessChanges: result.preview.changes.length, accounts: result.preview.accounts.length,
            retained: result.preview.retained.length, keys: result.keys.length, problems: result.preview.problems.length,
          }),
        });
      }
      if (!switched) return undefined;
      const at = new Date();
      await tx`UPDATE atom_connection SET last_success_at = ${at}, last_applied_fingerprint = ${"fingerprint" in input ? input.fingerprint : fingerprint},
        sync_ancestors = ${tx.json(ancestors)}, sync_local_fingerprint = ${localAtomFingerprint(snapshot)},
        sync_behind_since = NULL, last_error = NULL, sync_failures = 0, sync_retry_at = NULL,
        sync_problems = ${tx.json(result.preview.problems)}
        WHERE server_url = ${ctx.serverUrl} AND admin_key = ${key}
          AND (NOT ${automatic} OR auto_sync)`;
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
}
