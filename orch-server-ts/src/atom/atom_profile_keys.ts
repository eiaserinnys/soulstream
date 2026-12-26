import { createHash } from "node:crypto";
import type { createMcpCentralService } from "../mcp_central/service.js";
import { allowedInSandbox, atomKeySecretName, canCopyAtomEntry, SHARED_ATOM_SERVER_ID, usesKey } from "../mcp_central/atom_profile_entries.js";
import { createServerStore } from "../mcp_central/server_store.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import type { AtomAgentKey, createAtomAdminClient } from "./atom_admin_client.js";
import type { AtomKeyDescription, readAtomPermissionSnapshotInTransaction } from "./atom_permission_description.js";
import { AtomPermissionError, type PermissionPreview } from "./atom_permission_sync.js";

type Follow = {
  kind: "nobody" | "user" | "group"; id: string | null; name: string | null;
  state: "ok" | "disabled" | "missing";
};
export type AtomProfile = {
  id: string; name: string; agents: string[]; enabled: boolean;
  /** Which Atom entry the profile has now. "other" is another profile's key, for example in a copy. */
  current: "shared" | "own" | "other" | "none";
  follow: Follow; agentId: string | null; keyId: string | null; serverId: string | null;
  /** The own entry carries the saved key. It doesn't when a sync stopped between the two steps. */
  keyInEntry: boolean;
  /** Sandboxed agents can use the own entry this profile has now, its own or another profile's. */
  sandboxed: boolean;
};

/** Profiles that reach Atom, and those with a choice about their own key. */
export async function readAtomProfiles(sql: LivePostgresSql): Promise<AtomProfile[]> {
  const rows = await sql<{
    id: string; name: string | null; mcp_servers: string[]; agents: { name: string; profile: string }[] | null;
    enabled: boolean | null; follow_kind: Follow["kind"] | null; user_id: string | null; group_id: string | null;
    disabled: boolean | null; follow_name: string | null;
    atom_agent_id: string | null; atom_key_id: string | null; mcp_server_id: string | null;
  }[]>`
    SELECT p.id, p.name, p.mcp_servers, k.enabled, k.follow_kind, k.user_id, k.group_id, u.disabled,
      COALESCE(u.display_name, u.email, g.name) AS follow_name,
      k.atom_agent_id, k.atom_key_id, k.mcp_server_id
    FROM mcp_profiles p LEFT JOIN atom_profile_keys k ON k.profile_id = p.id
      LEFT JOIN users u ON u.id = k.user_id LEFT JOIN groups g ON g.id = k.group_id
    ORDER BY COALESCE(p.name, p.id), p.id`;
  const bindings = await sql<{ profile_id: string; name: string }[]>`
    SELECT DISTINCT b.mcp_profile_id AS profile_id, COALESCE(a.name, b.agent_id) AS name
    FROM mcp_agent_bindings b LEFT JOIN agent_profiles a ON a.agent_id = b.agent_id ORDER BY name`;
  const ownServers = new Set(rows.flatMap(row => row.mcp_server_id ?? []));
  const entries = new Map(ownServers.size
    ? (await createServerStore().listServers(sql)).map(server => [server.id, server]) : []);

  return rows.flatMap((row): AtomProfile[] => {
    const has = (id: string | null) => id !== null && row.mcp_servers.includes(id);
    const current = has(row.mcp_server_id) ? "own" : has(SHARED_ATOM_SERVER_ID) ? "shared"
      : row.mcp_servers.some(id => ownServers.has(id)) ? "other" : "none";
    if (current === "none" && !row.enabled && !row.mcp_server_id) return [];
    // Agents of a copied profile use the same key, so they are named with it.
    const users = new Set(rows.filter(other => other.id === row.id ||
      (row.mcp_server_id !== null && other.mcp_servers.includes(row.mcp_server_id))).map(other => other.id));
    const used = current === "other" ? row.mcp_servers.find(id => ownServers.has(id))
      : rows.some(other => other.mcp_servers.includes(row.mcp_server_id ?? "")) ? row.mcp_server_id : null;
    const own = entries.get(row.mcp_server_id ?? "");
    const inUse = entries.get(used ?? "");
    const kind = row.follow_kind ?? "nobody";
    const id = row.user_id ?? row.group_id;
    return [{
      id: row.id, name: row.name || row.id, current, enabled: row.enabled ?? false,
      agents: [...new Set(bindings.filter(binding => users.has(binding.profile_id)).map(binding => binding.name))],
      follow: { kind, id, name: row.follow_name,
        state: kind !== "nobody" && !id ? "missing" : row.disabled ? "disabled" : "ok" },
      agentId: row.atom_agent_id, keyId: row.atom_key_id, serverId: row.mcp_server_id,
      keyInEntry: Boolean(own && row.atom_key_id && usesKey(own, row.atom_key_id)),
      sandboxed: Boolean(inUse && allowedInSandbox(inUse)),
    }];
  });
}

type Snapshot = Awaited<ReturnType<typeof readAtomPermissionSnapshotInTransaction>>;
type Client = ReturnType<typeof createAtomAdminClient>;
type Row = Snapshot["profiles"][number] & { remote: AtomAgentKey | undefined; action: KeyAction };
/**
 * move: from the shared key to its own. renew: its entry has a key Atom no longer has. return: back to the shared key.
 * blocked: an Atom Admin took the key over. idle: the profile has no Atom entry. off: a deleted profile's key.
 */
type KeyAction = "stay" | "move" | "renew" | "return" | "blocked" | "idle" | "off";

export type KeyReport = {
  agentId: string; profile: string; agents: string[]; action: KeyAction;
  /** Its sandboxed sessions can use Atom now, and can't after the switch. */
  losesSandbox: boolean;
  follow?: Follow; wholeTree: boolean; grants: AtomKeyDescription["grants"];
};

const keyName = (profile: string) => `Soulstream: ${profile}`.slice(0, 100).trim();

export async function planProfileKeys(sql: LivePostgresSql, client: Client, profiles: Snapshot["profiles"]) {
  const remote = profiles.length ? await client.keys() : [];
  const rows = profiles.map((profile): Row => {
    const key = remote.find(key => key.id === profile.keyId) ?? remote.find(key => key.agent_id === profile.agentId);
    const action: KeyAction = !profile.enabled ? "return"
      : profile.current === "none" ? "idle"
      : profile.current === "own" && key && key.id === profile.keyId && profile.keyInEntry ? "stay"
      : key && !key.api_managed ? "blocked"
      : profile.current === "own" ? "renew" : "move";
    return { ...profile, remote: key, action };
  });
  const switching = rows.filter(row => ["move", "renew", "return"].includes(row.action));
  if (switching.length) {
    const shared = await createServerStore().getServer(sql, SHARED_ATOM_SERVER_ID);
    if (!shared) throw new AtomPermissionError("shared_entry_missing");
    if (!canCopyAtomEntry(shared) && switching.some(row => row.action !== "return")) {
      throw new AtomPermissionError("shared_entry_unsupported");
    }
  }
  return rows;
}

/** Only keys Atom already has. A returning key keeps its access until its profile is switched back. */
export function describeProfileKeys(rows: Row[]): AtomKeyDescription[] {
  return rows.flatMap(row => row.remote && row.follow.state === "ok" ? [{
    agent_id: row.remote.agent_id, name: keyName(row.name), scope: "write" as const,
    access_scope: row.wholeTree ? "all" as const : "branches" as const,
    grants: row.wholeTree ? [] : row.grants,
  }] : []);
}

/** Atom's preview without what Soulstream reports itself, and the keys with their agents. */
export async function reportProfileKeys(client: Client, rows: Row[], preview: PermissionPreview) {
  const actions = new Map(rows.map(row => [row.remote?.agent_id ?? row.agentId, row.action]));
  const actionOf = (entry: { agent_id?: string }) => entry.agent_id === undefined ? undefined : actions.get(entry.agent_id);
  const keys: KeyReport[] = rows.map(row => ({
    agentId: row.remote?.agent_id ?? row.agentId!, profile: row.name, agents: row.agents, action: row.action,
    losesSandbox: row.sandboxed && (row.action === "move" ? row.current === "other" : ["renew", "return"].includes(row.action)),
    follow: row.follow, wholeTree: row.wholeTree, grants: row.grants,
  }));
  const turnedOff = preview.accounts.filter(account => account.subject === "key" && account.is_active === false);
  if (turnedOff.length) {
    const remote = await client.keys();
    for (const { agent_id: agentId } of turnedOff) {
      if (!agentId || actions.has(agentId)) continue;
      const name = remote.find(key => key.agent_id === agentId)?.name ?? agentId;
      keys.push({ agentId, profile: name, agents: [], action: "off", losesSandbox: false, wholeTree: false, grants: [] });
    }
  }
  const shown = {
    ...preview,
    changes: preview.changes.filter(entry => !["move", "renew", "return"].includes(actionOf(entry) ?? "")),
    retained: preview.retained.filter(entry => actionOf(entry) !== "return"),
    shortfalls: preview.shortfalls.filter(entry => actionOf(entry) !== "return"),
  };
  if (keys.length) {
    shown.fingerprint = createHash("sha256").update(JSON.stringify([preview.fingerprint, keys])).digest("hex");
  }
  return { preview: shown, keys };
}

/** Switching an entry can take away access that Atom's preview cannot see. */
export const losesBySwitch = (key: KeyReport) => key.losesSandbox || (key.action === "move" && !key.wholeTree);

/** The same preview, apart from the keys that were just made. */
export function sameApartFrom(created: ReadonlySet<string>, before: PermissionPreview, after: PermissionPreview) {
  const others = ({ fingerprint: _fingerprint, ...preview }: PermissionPreview) =>
    JSON.stringify(Object.values(preview).map(entries =>
      (entries as { agent_id?: string }[]).filter(entry => !entry.agent_id || !created.has(entry.agent_id))));
  return others(before) === others(after);
}

type Mcp = Pick<ReturnType<typeof createMcpCentralService>, "saveAtomProfileKey" | "switchAtomProfileEntries">;

/** Makes missing keys and replaces lost secrets. Each key is saved before the next step starts. */
export async function ensureProfileKeys(sql: LivePostgresSql, client: Client, mcp: Mcp, rows: Row[], changed: () => void) {
  const created = new Set<string>();
  for (const row of rows) {
    if (!["stay", "move", "renew"].includes(row.action) || row.remote?.api_managed === false) continue;
    if (row.remote) {
      const [secret] = await sql`SELECT 1 FROM mcp_secrets WHERE name = ${atomKeySecretName(row.remote.id)}`;
      if (secret && row.keyId === row.remote.id) continue;
    } else {
      created.add(row.agentId!);
    }
    const { secret, ...key } = row.remote
      ? await client.reissueKey(row.remote.id) : await client.createKey(row.agentId!, keyName(row.name));
    await mcp.saveAtomProfileKey(row.id, key.id, secret);
    row.remote = key;
    if (row.action === "stay") changed();
  }
  return created;
}

/** Runs after Atom has the permissions. Keys go off only once their agents have the shared one back. */
export async function finishProfileKeys(client: Client, mcp: Mcp, rows: Row[], changed: () => void) {
  const ready = rows.filter(row => row.action === "move" || row.action === "renew");
  const returning = rows.filter(row => row.action === "return");
  if (!ready.length && !returning.length) return;
  await mcp.switchAtomProfileEntries(new Set(ready.map(row => row.id)));
  changed();
  for (const { remote } of returning) {
    if (remote?.api_managed && remote.is_active) await client.turnOffKey(remote.id);
  }
}
