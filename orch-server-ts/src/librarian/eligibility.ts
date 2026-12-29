import { branchMappings, scopedMatches, terms } from "./team_scope.js";
import { cardAccess } from "./card_access.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { readPersistentEnabled } from "@soulstream/wire-schema/persistent-session-settings";
import { AtomAdminError, createAtomAdminClient } from "../atom/atom_admin_client.js";
import { createAtomConnectionRepository } from "../atom/atom_connection_repository.js";
import type { AtomConnectionDependencies } from "../atom/atom_connection_routes.js";
import { readAtomProfiles } from "../atom/atom_profile_keys.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import { atomKeySecretName, SHARED_ATOM_SERVER_ID } from "../mcp_central/atom_profile_entries.js";
import { buildNodeSnapshot } from "../mcp_central/node_snapshot.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { isTerminalSessionStatus } from "../session/session_status.js";
import { multiUserState } from "../settings/multi_user.js";

export type Checks = {
  config: AtomConnectionDependencies["config"] | undefined;
  hostSecrets: () => string[];
};

async function checkKey(sql: LivePostgresSql, checks: Checks, node: string, agent: string) {
  let keyId: string;
  let snapshotRevision: number;
  let search: (url: string, query: string, root: string, deadline: number) => Promise<unknown>;
  let readCard: (url: string, id: string, deadline: number) => Promise<boolean>;
  try {
    const { display, runtime, revision } = await buildNodeSnapshot(sql, node, checks.hostSecrets());
    snapshotRevision = revision;
    const [ready] = await sql`SELECT 1 FROM mcp_managed_nodes WHERE node_id=${node}
      AND central_active AND applied_mode='central' AND applied_revision=${revision}`;
    if (!ready) return "worker_not_ready";
    const profileId = display.agent_bindings[agent];
    const profiles = await readAtomProfiles(sql);
    const own = profiles.find((p) => p.id === profileId);
    const profile = display.profiles.profiles.filter(isRecord).find((p) => p.id === profileId);
    const entries = profile?.mcp_servers;
    if (!Array.isArray(entries) || !own) return "missing_profile";
    if (entries.includes(SHARED_ATOM_SERVER_ID)) return "shared_key";
    if (!own.enabled) return "key_disabled";
    if (own.follow.kind === "user") return "personal_follow";
    if (own.follow.state !== "ok") return "invalid_follow";
    if (own.current !== "own" || !own.keyId || !own.serverId || !entries.includes(own.serverId))
      return "missing_own_key";
    if (profiles.some((p) => p.id !== profileId && p.serverId && entries.includes(p.serverId))) return "other_key";
    keyId = own.keyId;
    const server = display.registry.servers.filter(isRecord).find((s) => s.id === own.serverId);
    if (!server || server.type === "stdio" || !isRecord(server.headers)) return "wrong_key_link";
    const headers = Object.entries(server.headers);
    const keys = headers.filter(([name]) => name.toLowerCase() === "x-api-key");
    if (
      keys.length !== 1 ||
      keys[0]?.[1] !== "{{secret:" + atomKeySecretName(keyId) + "}}" ||
      headers.some(([name]) => name.toLowerCase() === "authorization")
    )
      return "wrong_key_link";
    const resolved = runtime.registry.servers.filter(isRecord).find((s) => s.id === own.serverId);
    if (resolved?.allow_in_sandbox !== true) return "sandbox_denied";
    const key = isRecord(resolved.headers) ? resolved.headers[keys[0]![0]] : null;
    if (typeof key !== "string" || !key) return "wrong_key_link";
    search = (url, query, root, deadline) =>
      call(url, key, deadline, "search_cards", { query, root_node_id: root, strategy: "strict", limit: 10 });
    readCard = (url, card, deadline) => canReadCard(url, key, card, deadline);
  } catch {
    // Snapshot exceptions may include resolved credentials. Only expose a fixed code.
    return "snapshot_failed";
  }
  try {
    const config = await checks.config?.();
    const url = config?.atom_server_url.trim().replace(/\/+$/, "");
    if (!config?.atom_enabled || !url) return "atom_disconnected";
    const repo = createAtomConnectionRepository(sql);
    const client = createAtomAdminClient(url, () => repo.readKey(url));
    const key = (await client.keys()).find((k) => k.id === keyId);
    if (!key?.is_active) return "inactive_key";
    if (key.owner_user_id) return "personal_key";
    if (key.access_scope !== "branches") return "key_scope";
    // Group-follow permissions are synced to Atom as grants on the profile key.
    const writes = (await client.grants()).filter((g) => g.key_id === keyId && g.level === "write");
    if (writes.length) {
      const allowed = await branchMappings(sql);
      if (writes.some((g) => !allowed.get(g.node_id))) return "write_outside_knowledge";
    }
    return {
      node,
      agent,
      snapshotRevision,
      async checkTeam(query: string, user: string, issuer: string, deadline: number) {
        const tree = await client.branchTree(AbortSignal.timeout(Math.max(1, deadline - Date.now())), true);
        const ids = await scopedMatches(sql, tree, (root) => search(url, query, root, deadline));
        let limited;
        for (const id of ids) {
          if (Date.now() >= deadline) throw Error();
          const access = await cardAccess(sql, url, issuer, [id]);
          if (typeof access === "string") throw Error();
          if (!access.readers.has(user)) limited ??= access;
        }
        return limited
          ? { result: "limited" as const, access: limited }
          : { result: ids.size ? ("found" as const) : ("not_found" as const) };
      },
      readCard: (card: string, deadline: number) => readCard(url, card, deadline),
    };
  } catch (error) {
    return error instanceof AtomAdminError && error.reason === "disconnected"
      ? "atom_disconnected"
      : "atom_unavailable";
  }
}

export async function checkLibrarian(sql: LivePostgresSql, checks: Checks, id: string, running: boolean) {
  if (!(await multiUserState(sql)).enabled) return "multi_user_off";
  const [s] = await sql<
    {
      pas_kind: string;
      metadata: unknown;
      status: string;
      folder_id: string;
      node_id: string;
      agent_id: string;
      archived: boolean;
      admin: boolean;
    }[]
  >`
    SELECT s.pas_kind,s.metadata,s.status,s.folder_id,s.node_id,p.agent_id,
      (f.archived OR s.status='archived' OR EXISTS (SELECT 1 FROM session_event_archives a
        WHERE a.session_id=s.session_id AND a.state IN ('committed','thawed'))) AS archived,
      EXISTS (SELECT 1 FROM role_assignments a JOIN roles r ON r.id=a.role_id
        WHERE a.principal_kind='agent_profile' AND a.principal_id=p.principal_id AND r.system_key='admin') AS admin
    FROM sessions s JOIN agent_profiles p ON p.agent_id=s.agent_id
    LEFT JOIN folders f ON f.id=s.folder_id WHERE s.session_id=${id}`;
  if (!s || s.pas_kind !== "team") return "not_team";
  if (!readPersistentEnabled(s.metadata)) return "not_persistent";
  if (s.archived) return "archived";
  if (s.admin) return "admin_profile";
  if (!s.folder_id) return "missing_folder";
  for (const user of await sql<{ id: string }[]>`SELECT id FROM users WHERE NOT disabled AND NOT is_admin`) {
    if ((await readFolderPolicy(sql, user.id)).allows(s.folder_id, "view")) return "shared_folder";
  }
  if (running && !isTerminalSessionStatus(s.status)) return "busy";
  if (!s.node_id) return "missing_node";
  return checkKey(sql, checks, s.node_id, s.agent_id);
}

// Return a capability, never a resolved header or Atom content.
async function canReadCard(url: string, key: string, id: string, deadline: number) {
  try {
    return (await call(url, key, deadline, "get_card", { card_id: id })).id === id;
  } catch {
    return false;
  }
}

async function call(url: string, key: string, deadline: number, name: string, args: Record<string, unknown>) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw Error();
  const response = await fetch(new URL(url + "/mcp"), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(Math.min(3000, remaining)),
    headers: { "x-api-key": key, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  if (!response.ok) throw Error();
  const body = await response.text();
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? body
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice(6)
    : body;
  if (!data) throw Error();
  const reply = JSON.parse(data);
  if (reply.error || reply.result.isError) throw Error();
  return JSON.parse(reply.result.content[0].text);
}

export async function checkTeam(sql: LivePostgresSql, checks: Checks, issuer: string, user: string, question: string) {
  const unavailable = { result: "unavailable" as const };
  const query = terms(question);
  if (!query) return unavailable;
  const deadline = Date.now() + 4500;
  async function run() {
    const [setting] = await sql<
      { id: string }[]
    >`SELECT value->>'session_id' AS id FROM system_settings WHERE setting_key='librarian'`;
    if (!setting?.id) return unavailable;
    const checked = await checkLibrarian(sql, checks, setting.id, false);
    if (typeof checked === "string" || Date.now() >= deadline) return unavailable;
    return checked.checkTeam(query!, user, issuer, deadline);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(),
      new Promise<typeof unavailable>((resolve) => {
        timer = setTimeout(() => resolve(unavailable), 4500);
      }),
    ]);
  } catch {
    return unavailable;
  } finally {
    clearTimeout(timer);
  }
}
