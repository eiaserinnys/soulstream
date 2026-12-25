import { isRecord } from "@soulstream/wire-schema/json-record";

import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { conflict } from "./errors.js";
import type { McpCentralRepository } from "./repository.js";
import { collectSecretReferences } from "./secret_refs.js";
import { profileSnapshot, uniqueProfileId } from "./service_shared.js";
import type { McpServerDefinition, McpServerRecord } from "./types.js";

export const SHARED_ATOM_SERVER_ID = "atom";

export const atomKeySecretName = (keyId: string) => `atom-key-${keyId}`;

/** An entry reaches Atom with an x-api-key header, which only HTTP transports can carry. */
export function canCopyAtomEntry(shared: McpServerRecord) {
  return [shared, ...Object.values(shared.node_overrides)].every(definition => definition.type !== "stdio");
}

/** Copies one definition of the shared entry with another key. The sandbox switch starts off. */
function withOwnKey(definition: McpServerDefinition, keyId: string): McpServerDefinition {
  const { allow_in_sandbox: _sandbox, headers, ...config } = definition.config;
  const kept = Object.entries(isRecord(headers) ? headers : {})
    .filter(([name]) => !["x-api-key", "authorization"].includes(name.toLowerCase()));
  return {
    name: definition.name ?? SHARED_ATOM_SERVER_ID,
    type: definition.type,
    config: {
      ...config,
      headers: { ...Object.fromEntries(kept), "x-api-key": `{{secret:${atomKeySecretName(keyId)}}}` },
    },
  };
}

export function usesKey(server: McpServerRecord, keyId: string) {
  return JSON.stringify(server.config).includes(`{{secret:${atomKeySecretName(keyId)}}}`);
}

/**
 * Whether sandboxed sessions on any of its nodes can use a profile's own entry. The shared entry is
 * never available to them, and a new entry starts with the switch off.
 */
export function allowedInSandbox(server: McpServerRecord) {
  return server.node_scope.some(nodeId => {
    const definition = server.node_overrides[nodeId] ?? server;
    return definition.type !== "stdio" && definition.config.allow_in_sandbox === true;
  });
}

type KeyRow = { profile_id: string; enabled: boolean; atom_key_id: string | null; mcp_server_id: string | null };

/** Refuses to delete an entry that carries a profile's own key, and unlinks one that is turned off. */
export async function releaseAtomEntry(tx: LivePostgresSql, serverId: string) {
  const [holder] = await tx<{ profile_id: string }[]>`
    SELECT profile_id FROM atom_profile_keys WHERE mcp_server_id = ${serverId} AND enabled`;
  if (holder) {
    throw conflict("MCP_SERVER_ATOM_KEY_INUSE",
      `server holds the own Atom key of profile ${holder.profile_id}: turn off "Own Atom key" for it in Settings > Atom first`);
  }
  await tx`UPDATE atom_profile_keys SET mcp_server_id = NULL WHERE mcp_server_id = ${serverId}`;
}

async function removeEntry(repository: McpCentralRepository, tx: LivePostgresSql, serverId: string) {
  await repository.deleteIconsForServer(tx, serverId);
  await repository.deleteServerRow(tx, serverId);
  await repository.insertRevision(tx, "server", serverId, { deleted: true, id: serverId });
}

/** Deletes a profile with its own Atom entry and secret. The next sync turns the key off in Atom. */
export async function dropAtomEntryWithProfile(repository: McpCentralRepository, tx: LivePostgresSql, profileId: string) {
  const [row] = await tx<KeyRow[]>`
    SELECT profile_id, enabled, atom_key_id, mcp_server_id FROM atom_profile_keys WHERE profile_id = ${profileId}`;
  const serverId = row?.mcp_server_id;
  if (serverId) {
    const users = (await repository.listProfiles(tx))
      .filter(profile => profile.id !== profileId && profile.mcp_servers.includes(serverId));
    if (users.length) {
      throw conflict("MCP_PROFILE_ATOM_KEY_INUSE",
        `the own Atom key of profile ${profileId} is also used by profiles: ${users.map(profile => profile.id).join(", ")}`);
    }
  }
  await repository.deleteProfileRow(tx, profileId);
  if (serverId) await removeEntry(repository, tx, serverId);
  if (row?.atom_key_id) await repository.deleteSecretRow(tx, atomKeySecretName(row.atom_key_id));
}

export function createAtomProfileEntryService(repository: McpCentralRepository) {
  return {
    /** Keeps the key and its secret together, so a retry finds either both or neither. */
    async saveAtomProfileKey(profileId: string, keyId: string, secret: string) {
      await repository.writeConfig({}, async tx => {
        const saved = await tx`UPDATE atom_profile_keys SET atom_key_id = ${keyId}
          WHERE profile_id = ${profileId} RETURNING profile_id`;
        if (saved.length) await repository.upsertSecret(tx, atomKeySecretName(keyId), secret);
      });
    },

    /**
     * Puts `ready` profiles on their own key and profiles whose own key is turned off back on
     * the shared entry. Everything changes together, so no profile is left without an entry.
     */
    async switchAtomProfileEntries(ready: ReadonlySet<string>) {
      await repository.writeConfig({}, async tx => {
        const rows = await tx<KeyRow[]>`
          SELECT profile_id, enabled, atom_key_id, mcp_server_id FROM atom_profile_keys
          ORDER BY profile_id FOR UPDATE`;
        const shared = await repository.getServer(tx, SHARED_ATOM_SERVER_ID);
        const serverIds = (await repository.listServers(tx)).map(server => server.id);
        const atomIds = new Set([SHARED_ATOM_SERVER_ID, ...rows.flatMap(row => row.mcp_server_id ?? [])]);

        async function replace(profileId: string, targets: ReadonlySet<string>, replacement: string) {
          const profile = await repository.getProfile(tx, profileId);
          const position = profile?.mcp_servers.findIndex(id => targets.has(id)) ?? -1;
          if (!profile || position < 0) return;
          const mcp_servers = profile.mcp_servers.flatMap((id, index) =>
            index === position ? [replacement] : targets.has(id) || id === replacement ? [] : [id]);
          if (JSON.stringify(mcp_servers) === JSON.stringify(profile.mcp_servers)) return;
          const { node_scope: _scope, ...write } = profile;
          const saved = await repository.upsertProfile(tx, { ...write, mcp_servers });
          await repository.insertRevision(tx, "profile", profileId, profileSnapshot(saved));
        }

        for (const row of rows) {
          if (!row.enabled || !row.atom_key_id || !ready.has(row.profile_id)) continue;
          const current = row.mcp_server_id ? await repository.getServer(tx, row.mcp_server_id) : null;
          let serverId = current?.id;
          if (!current || !usesKey(current, row.atom_key_id)) {
            if (!shared || !canCopyAtomEntry(shared)) throw new Error("The shared Atom entry cannot be copied");
            serverId ??= uniqueProfileId(`${SHARED_ATOM_SERVER_ID}-${row.profile_id}`, serverIds);
            serverIds.push(serverId);
            const copy = withOwnKey({ ...shared, name: shared.name ?? undefined }, row.atom_key_id);
            const saved = await repository.upsertServer(tx, {
              id: serverId, name: copy.name ?? null, type: copy.type, config: { ...copy.config },
              node_scope: shared.node_scope,
              node_overrides: Object.fromEntries(Object.entries(shared.node_overrides)
                .map(([nodeId, override]) => [nodeId, withOwnKey(override, row.atom_key_id!)])),
              // An uploaded icon belongs to one entry.
              icon: shared.icon?.kind === "upload" ? null : shared.icon,
            });
            await repository.insertRevision(tx, "server", serverId, { ...saved });
            await tx`UPDATE atom_profile_keys SET mcp_server_id = ${serverId} WHERE profile_id = ${row.profile_id}`;
            for (const name of collectSecretReferences(current?.config ?? {})) {
              if (name.startsWith(atomKeySecretName(""))) await repository.deleteSecretRow(tx, name);
            }
          }
          await replace(row.profile_id, atomIds, serverId!);
        }

        for (const row of rows) {
          if (row.enabled || !row.mcp_server_id) continue;
          if (!shared) throw new Error("The shared Atom entry is missing");
          for (const profile of await repository.listProfiles(tx)) {
            await replace(profile.id, new Set([row.mcp_server_id]), SHARED_ATOM_SERVER_ID);
          }
          await tx`UPDATE atom_profile_keys SET mcp_server_id = NULL WHERE profile_id = ${row.profile_id}`;
          await removeEntry(repository, tx, row.mcp_server_id);
          if (row.atom_key_id) await repository.deleteSecretRow(tx, atomKeySecretName(row.atom_key_id));
        }
      });
    },
  };
}
