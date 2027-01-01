import { randomUUID } from "node:crypto";
import { recordChange } from "../audit/audit_writer.js";
import type { AtomConnectionDependencies } from "./atom_connection_routes.js";
import { createAtomAdminClient, type AtomAgentKey } from "./atom_admin_client.js";
import { withAtomAccess } from "./atom_handover.js";

type Dependencies = AtomConnectionDependencies & { issuer: string };
type Row = {
  user_id: string; server_url: string; atom_person_id: string; atom_agent_id: string;
  secret: string | null; atom_key_id: string | null; turned_off_at: Date | null; admin_off_at: Date | null;
};
const tools = { suggestion_place: "get_node", apply_new_suggestion: "create_card", apply_suggestion: "update_card", suggestion_target: "get_card", page_links: "compile_subtree", team_search: "search_cards", reusable_knowledge: "create_card", personal_skills: "compile_subtree" };
type Call = { name: string; arguments: Record<string, unknown> };
type Output = { result: unknown } | { reason: string };
const unavailable = { reason: "unavailable" };
const checked = new Map<string, number>();

export function callAtomAsPerson(deps: Dependencies, id: string, use: keyof typeof tools, call: Call, signal?: AbortSignal): Promise<Output> {
  if (!Object.hasOwn(tools, use) || tools[use] !== call.name) return Promise.resolve({ reason: "forbidden" });
  return run(deps, id, { name: tools[use], arguments: call.arguments }, undefined, signal);
}

/** Summary reads use an existing owner key exclusively. They never provision or repair it. */
export async function readAtomPageLinkAsPerson(deps: Dependencies, id: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Output> {
  if (signal?.aborted) return unavailable;
  return withAtomAccess(id, async () => {
    const config = await deps.config();
    const url = config.atom_server_url.trim().replace(/\/+$/, "");
    if (!config.atom_enabled || !url) return unavailable;
    const [row] = await (await deps.sql())<{ secret: string }[]>`
      SELECT k.secret FROM atom_person_keys k
      JOIN users u ON u.id = k.user_id JOIN atom_connection c ON c.server_url = k.server_url
      WHERE k.user_id = ${id} AND NOT u.disabled AND c.server_url = ${url}
        AND k.admin_off_at IS NULL AND k.turned_off_at IS NULL AND k.secret IS NOT NULL
    `;
    return row && !signal?.aborted ? sendAtomCall(url, row.secret, { name: tools.page_links, arguments: args }, signal) : unavailable;
  });
}

async function sendAtomCall(url: string, secret: string, call: Call, signal?: AbortSignal): Promise<Output> {
  const response = await fetch(url + "/mcp", {
    method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
    headers: { "x-api-key": secret, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: call }),
  });
  if (!response.ok) return unavailable;
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? (await response.text()).split("\n").find(line => line.startsWith("data: "))?.slice(6)
    : await response.text();
  if (!data) return unavailable;
  const payload = JSON.parse(data) as { error?: unknown; result?: unknown };
  if (payload.error || payload.result === undefined || JSON.stringify(payload).includes(secret)) return unavailable;
  return { result: payload.result };
}

export function restorePersonKey(deps: Dependencies, id: string, actor: string) {
  return run(deps, id, undefined, actor);
}

// The remote create may have committed before the response was lost. During
// Admin recovery the stored ID can also still refer to the replaced key.
export type PersonKeyReference = Pick<Row, "atom_key_id" | "atom_agent_id" | "atom_person_id" | "admin_off_at" | "server_url">;
export function findPersonKey(keys: AtomAgentKey[], row: PersonKeyReference) {
  if (row.atom_key_id && !row.admin_off_at) {
    return keys.find(k => k.id === row.atom_key_id && k.owner_user_id === row.atom_person_id);
  }
  return keys.find(k => k.agent_id === row.atom_agent_id && k.owner_user_id === row.atom_person_id)
    ?? keys.find(k => k.id === row.atom_key_id && k.owner_user_id === row.atom_person_id);
}

export async function checkPersonKeys(deps: Dependencies) {
  const sql = await deps.sql();
  const rows = await sql<{user_id:string}[]>`SELECT user_id FROM atom_person_keys
    WHERE atom_key_id IS NOT NULL OR turned_off_at IS NULL`;
  for (const row of rows) await run(deps, row.user_id);
}

function run(deps: Dependencies, id: string, call?: Call, actor?: string, signal?: AbortSignal): Promise<Output> {
  return withAtomAccess(id, async (): Promise<Output> => {
    if (signal?.aborted) return unavailable;
    const sql = await deps.sql();
    const [user] = await sql`SELECT disabled,email FROM users WHERE id=${id}`;
    const maintenance = !call && !actor;
    if (!user || (user.disabled && !maintenance) || user.email === "owner@local") return { reason: "person_off" };
    const [old] = await sql<Row[]>`SELECT * FROM atom_person_keys WHERE user_id=${id}`;
    if (old?.admin_off_at && call) return { reason: "admin_off" };
    if (maintenance && !old) return unavailable;
    if (actor && !old?.admin_off_at) return { reason: "not_admin_off" };
    const config = await deps.config();
    const url = config.atom_server_url.trim().replace(/\/+$/, "");
    const [connection] = await sql`SELECT server_url FROM atom_connection`;
    if (!config.atom_enabled || !url || connection?.server_url !== url) return { reason: "disconnected" };
    const same = old?.server_url === url;
    if (old && !same && (old.secret || maintenance)) return { reason: "server_changed" };
    const client = createAtomAdminClient(url, async () => {
      const [row] = await sql`SELECT admin_key FROM atom_connection WHERE server_url=${url}`;
      return row?.admin_key as string | undefined;
    });
    async function audit(action: string) {
      const [admin] = actor ? await sql`SELECT id FROM users WHERE email=${actor}` : [];
      await recordChange(sql, { action: "atom.person_key." + action, subjectUserId: id,
        channel: actor ? "web" : "system", userId: admin?.id as string | undefined });
    }
    async function send(): Promise<Output> {
      if (!call) return { result: true };
      const [row] = await sql<{secret:string}[]>`SELECT k.secret FROM atom_person_keys k
        JOIN users u ON u.id=k.user_id JOIN atom_connection c ON c.server_url=k.server_url
        WHERE k.user_id=${id} AND NOT u.disabled AND c.server_url=${url}
        AND k.admin_off_at IS NULL AND k.turned_off_at IS NULL AND k.secret IS NOT NULL`;
      if (!row || signal?.aborted) return unavailable;
      return sendAtomCall(url, row.secret, call, signal);
    }
    const cache = old?.atom_key_id;
    if (call && cache && old.secret && !old.turned_off_at && Date.now() - (checked.get(cache) ?? 0) < 60000) return send();
    if (cache) checked.delete(cache);
    const people = await client.people();
    const person = people.find(p => p.identities.some(i => i.confirmed && i.issuer === deps.issuer && i.subject === id));
    const keys = await client.keys();
    const previous = same && old ? findPersonKey(keys, old) : undefined;
    const linked = same && old?.atom_person_id === person?.id;
    // A hold blocks access, but must never prevent retiring a stale link.
    const revoked = same && old && !old.admin_off_at && (
      (!previous && !!old.atom_key_id) || (previous && !previous.is_active && !old.turned_off_at)
    );
    if (revoked) {
      await sql`UPDATE atom_person_keys SET secret=NULL, atom_key_id=${previous?.id ?? old.atom_key_id},
        admin_off_at=now(), updated_at=now() WHERE user_id=${id}`;
      await audit("admin_off");
    }
    if (same && old && !linked) {
      if (!old.turned_off_at) {
        await sql`UPDATE atom_person_keys SET turned_off_at=now(), updated_at=now(),
          atom_key_id=${previous?.id ?? old.atom_key_id} WHERE user_id=${id}`;
        await audit("off");
      }
      if (previous?.is_active) await client.turnOffKey(previous.id);
    }
    if (revoked || (old?.admin_off_at && !actor)) return { reason: "admin_off" };
    if (user.disabled) return { reason: "person_off" };
    if (!person || !deps.issuer) return { reason: "no_link" };
    if (!person.is_active) return { reason: "atom_person_off" };
    if (linked && old?.secret && !old.turned_off_at && previous?.is_active && !actor) {
      checked.set(previous.id, Date.now());
      return send();
    }
    if (maintenance && (!linked || !old?.secret)) return { result: true };

    // Commit the name before creating a remote key. A retry can locate it even after a lost response.
    const name = linked && old && (previous || !old.atom_key_id || keys.some(k =>
      k.agent_id === old.atom_agent_id && k.owner_user_id === person.id)) ?
      old.atom_agent_id : "soulstream-person-" + randomUUID();
    const reserved = await sql.begin!(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${url + ":" + person.id},0))`;
      const [other] = await tx`SELECT 1 FROM atom_person_keys WHERE server_url=${url}
        AND atom_person_id=${person.id} AND user_id<>${id} AND turned_off_at IS NULL`;
      const [row] = await tx`INSERT INTO atom_person_keys(user_id,server_url,atom_person_id,atom_agent_id,turned_off_at)
        VALUES(${id},${url},${person.id},${name},CASE WHEN ${!!other} THEN now() END)
        ON CONFLICT(user_id) DO UPDATE SET server_url=excluded.server_url,atom_person_id=excluded.atom_person_id,
          atom_agent_id=excluded.atom_agent_id,turned_off_at=excluded.turned_off_at,
          atom_key_id=CASE WHEN ${!!actor || (!!linked && !other)} THEN atom_person_keys.atom_key_id END,
          secret=CASE WHEN ${!!linked && !other} THEN atom_person_keys.secret END,
          updated_at=now() RETURNING user_id`;
      return !!row && !other;
    });
    if (!reserved) return { reason: "duplicate" };
    const existing = keys.find(k => k.agent_id === name && k.owner_user_id === person.id);
    // The reservation temporarily clears the local stop. Restore it on
    // any failure so our own inactive key is never mistaken for a revocation.
    let ready = false;
    try {
      let key = existing;
      if (!existing || !old?.secret || actor || !linked) {
        const issued = existing ? await client.reissueKey(existing.id) : await client.createPersonKey(name, person.id);
        if (issued.owner_user_id !== person.id || issued.agent_id !== name) return unavailable;
        const [saved] = await sql`UPDATE atom_person_keys SET atom_key_id=${issued.id},secret=${issued.secret},updated_at=now()
          WHERE user_id=${id} AND server_url=${url} AND EXISTS(SELECT 1 FROM atom_connection WHERE server_url=${url}) RETURNING user_id`;
        if (!saved) return unavailable;
        key = issued;
        if (!actor) await audit("made");
      }
      if (!key) return unavailable;
      if (!key.is_active || actor) {
        if (!(await client.enablePersonKey(key.id)).is_active) return unavailable;
      }
      ready = true;
      checked.set(key.id, Date.now());
    } finally {
      if (!ready && linked && old?.turned_off_at && !actor) {
        await sql`UPDATE atom_person_keys SET turned_off_at=${old.turned_off_at},updated_at=now() WHERE user_id=${id}`;
      }
    }
    if (actor) {
      await sql`UPDATE atom_person_keys SET admin_off_at=NULL,updated_at=now() WHERE user_id=${id}`;
      await audit("admin_reissue");
    } else if (old?.turned_off_at && linked) await audit("on");
    return send();
  }).catch(() => unavailable);
}
