import { recordChange } from "../audit/audit_writer.js";
import { resolveAtomApiKey } from "../mcp_central/atom_api_key.js";
import type { LivePostgresSql as Sql } from "../runtime/live_db_sql.js";
import type { LiveConfigProviderBoundary } from "../runtime/live_provider_dependencies.js";
import { AtomAdminError, createAtomAdminClient } from "./atom_admin_client.js";
import { ATOM_SKILL_BRANCH_LOCK } from "./atom_connection_repository.js";
import { ensureAtomSkillBranch } from "./atom_skill_branches.js";

type Config = LiveConfigProviderBoundary["getConfig"] | undefined;
type Choice = { item_id: string; revision: string; decision: "given" | "kept" | "deleted"; owner_user_id?: string };

async function settings(config: Config) {
  const c = await config?.();
  return {
    atom_server_url: String(c?.atom_server_url ?? "")
      .trim()
      .replace(/\/+$/, ""),
    atom_enabled: !!c?.atom_enabled,
    issuer: String(c?.soulstream_public_url ?? ""),
  };
}

async function snapshot(sql: Sql, config: Config, user: string) {
  const { atom_server_url: url, issuer } = await settings(config);
  async function connected() {
    const c = await settings(config);
    if (!url || !issuer || !c.atom_enabled || c.atom_server_url !== url || c.issuer !== issuer)
      throw new AtomAdminError("disconnected");
    const [row] = await sql<{ admin_key: string }[]>`SELECT admin_key FROM atom_connection WHERE server_url=${url}`;
    if (!row?.admin_key) throw new AtomAdminError("disconnected");
    return row.admin_key;
  }
  const client = createAtomAdminClient(url, connected);
  const tree = await client.branchTree(undefined, true);
  const people = await client.people();
  const grants = await client.grants();
  const groups = await client.groups();
  const keys = await client.keys();
  const person = (id: string) =>
    people.find((p) => p.identities.some((i) => i.confirmed && i.issuer === issuer && i.subject === id));
  const leaver = person(user)?.id;
  // Moving or deleting any of these nodes would affect every personal branch below it.
  const protectedIds = new Set<string>();
  const roots = await sql<{ atom_node_id: string }[]>`SELECT atom_node_id FROM atom_skill_branches WHERE user_id IS NULL`;
  for (const { atom_node_id } of roots) {
    protectedIds.add(atom_node_id);
    for (const ancestor of tree.get(atom_node_id)?.ancestorIds ?? []) protectedIds.add(ancestor);
  }
  const mappedIds = (await sql<{ atom_node_id: string }[]>`SELECT atom_node_id FROM atom_branch_mappings`).map(
    (r) => r.atom_node_id,
  );
  function mapped(id: string) {
    return mappedIds.some(
      (m) => m === id || tree.get(id)?.ancestorIds.includes(m) || tree.get(m)?.ancestorIds.includes(id),
    );
  }
  const linked = await sql<{ atom_key_id: string }[]>`SELECT atom_key_id FROM atom_profile_keys WHERE user_id=${user}`;
  const exempt = new Set(people.filter((p) => p.role === "admin" || p.access_scope === "all").map((p) => p.id));
  const byNode = new Map<string, typeof grants>();
  for (const g of grants) {
    const entries = byNode.get(g.node_id) ?? [];
    // At equal distance Atom gives a manual grant precedence over the API grant.
    if (g.source === "manual") entries.unshift(g);
    else entries.push(g);
    byNode.set(g.node_id, entries);
  }
  function sharedAt(id: string, alone: string | undefined) {
    const seen = new Set<string>();
    for (const node of [id, ...[...tree.get(id)!.ancestorIds].reverse()]) {
      for (const g of byNode.get(node) ?? []) {
        const subject = g.user_id
          ? "u" + g.user_id
          : g.group_id
            ? "g" + g.group_id
            : g.key_id
              ? "k" + g.key_id
              : "everyone";
        if (seen.has(subject)) continue;
        seen.add(subject);
        if (g.level === "none") continue;
        if (g.user_id && (g.user_id === alone || exempt.has(g.user_id))) continue;
        if (g.group_id) {
          const group = groups.find((group) => group.id === g.group_id);
          if (
            group &&
            !group.members.some(
              (member) => member !== alone && !exempt.has(member) && people.find((p) => p.id === member)?.is_active,
            )
          )
            continue;
        }
        if (g.key_id) {
          const key = keys.find((k) => k.id === g.key_id);
          if (
            key?.access_scope === "all" ||
            (alone && key?.owner_user_id === alone) ||
            (alone === leaver && linked.some((k) => k.atom_key_id === g.key_id))
          )
            continue;
        }
        return true;
      }
    }
    return false;
  }
  // Only nodes with their own grants can introduce new access below a private root.
  function shared(id: string, alone: string | undefined) {
    if (sharedAt(id, alone)) return true;
    for (const child of byNode.keys()) {
      if (tree.get(child)?.ancestorIds.includes(id) && sharedAt(child, alone)) return true;
    }
    return false;
  }
  const granted = new Set<string>();
  for (const [id, entries] of byNode) {
    const entry = entries.find(g => g.user_id === leaver);
    if (entry && entry.level !== "none") granted.add(id);
  }
  return { tree, grants, granted, protectedIds, leaver, person, shared, sharedAt, mapped, client, url, connected };
}

export async function collectBranches(sql: Sql, config: Config, handover: string, user: string) {
  const { tree, granted, protectedIds, leaver, shared, mapped } = await snapshot(sql, config, user);
  const rows = await sql<
    { atom_node_id: string }[]
  >`SELECT atom_node_id FROM atom_skill_branches WHERE user_id=${user}`;
  const personal = new Set(rows.map((r) => r.atom_node_id));
  const old = await sql<{ item_id: string; decision: string | null }[]>`SELECT item_id,decision FROM handover_items
    WHERE handover_id=${handover} AND kind='atom_branch'`;
  const candidates = new Set(old.map((r) => r.item_id));
  for (const id of granted) candidates.add(id);
  const listed = new Set<string>();
  // branchTree visits parents before children. Retain prior candidates across permission sync.
  for (const node of tree.values()) {
    if (node.ancestorIds.some((id) => listed.has(id)) || mapped(node.id)) continue;
    if (!personal.has(node.id) && !candidates.has(node.id)) continue;
    if (protectedIds.has(node.id) || shared(node.id, leaver)) continue;
    listed.add(node.id);
    const parent = node.ancestorIds.at(-1);
    await sql`INSERT INTO handover_items(handover_id,kind,item_id,title,place)
      VALUES (${handover},'atom_branch',${node.id},${node.title},${parent ? tree.get(parent)!.label : ""})
      ON CONFLICT (handover_id,kind,item_id) DO UPDATE SET title=excluded.title,place=excluded.place
      WHERE handover_items.decision IS NULL`;
  }
  for (const item of old)
    if (!item.decision && !listed.has(item.item_id))
      await sql`DELETE FROM handover_items WHERE handover_id=${handover} AND kind='atom_branch'
      AND item_id=${item.item_id} AND decision IS NULL`;
}

function refuse(reason: string) {
  const status = ["person_off", "no_account", "atom_write_required", "recipient_branch_shared"].includes(reason)
    ? 422
    : ["unavailable", "disconnected"].includes(reason)
      ? 503
      : 409;
  return { status, reason };
}

async function mutateBranch(url: string, key: string, id: string, target?: string) {
  const params = target
    ? { name: "move_node", arguments: { node_id: id, parent_node_id: target } }
    : { name: "delete_node", arguments: { node_id: id } };
  const response = await fetch(url + "/mcp", {
    method: "POST",
    headers: { "x-api-key": key, "content-type": "application/json", accept: "application/json, text/event-stream" },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new AtomAdminError(response.status >= 500 ? "unavailable" : "refused");
  }
  const body = await response.text();
  const data = response.headers.get("content-type")?.includes("text/event-stream")
    ? body.split("\n").find(line => line.startsWith("data:"))?.slice(5)
    : body;
  const reply = JSON.parse(data ?? "");
  if (reply.error || reply.result?.isError) throw new AtomAdminError("refused");
  if (reply.id !== 1 || reply.jsonrpc !== "2.0") throw new AtomAdminError("unavailable");
  const result = JSON.parse(reply.result.content[0].text);
  if (target ? result.id !== id || result.parent_node_id !== target : result.deleted !== true)
    throw new AtomAdminError("refused");
}

export async function decideBranch(sql: Sql, config: Config, email: string, input: Choice) {
  const [candidate] = await sql`SELECT i.decision,i.xmin::text AS revision,h.ended_at,u.disabled,
    EXISTS(SELECT 1 FROM users WHERE email=${email} AND NOT disabled) AS active_actor
    FROM handover_items i JOIN handovers h ON h.id=i.handover_id JOIN users u ON u.id=h.user_id
    WHERE i.id=${input.item_id} AND i.kind='atom_branch'`;
  if (!candidate) return;
  if (!candidate.active_actor) return { status: 403 };
  if (candidate.ended_at || !candidate.disabled || candidate.decision || candidate.revision !== input.revision)
    return refuse("item_changed");
  const owner = input.decision === "given" ? input.owner_user_id : null;
  try {
    let target: string | undefined;
    if (input.decision === "given") {
      if (!owner) return refuse("person_off");
      const c = await settings(config);
      const result = await ensureAtomSkillBranch(
        { sql: async () => sql, config: () => settings(config), issuer: c.issuer },
        owner,
      );
      if ("reason" in result) return refuse(result.reason);
      target = result.nodeId;
    }
    return await sql.begin!(async (tx) => {
      const [actor] = await tx<{ id: string }[]>`SELECT id FROM users WHERE email=${email} AND NOT disabled`;
      if (!actor) return { status: 403 };
      const [item] = await tx<{ item_id: string; user_id: string }[]>`SELECT i.item_id,h.user_id FROM handover_items i
        JOIN handovers h ON h.id=i.handover_id JOIN users u ON u.id=h.user_id
        WHERE i.id=${input.item_id} AND i.xmin::text=${input.revision} AND i.decision IS NULL AND u.disabled
        AND h.ended_at IS NULL FOR UPDATE OF i,h,u`;
      if (!item) return refuse("item_changed");
      const id = item.item_id;
      if (input.decision !== "kept") {
        await tx`SELECT pg_advisory_xact_lock(${ATOM_SKILL_BRANCH_LOCK}::int,hashtext(current_schema()))`;
        const s = await snapshot(tx, config, item.user_id);
        const branch = s.tree.get(id);
        if (s.protectedIds.has(id)) return refuse("item_changed");
        if (s.mapped(id)) return refuse("branch_mapped");
        if (owner && target) {
          const [recipient] = await tx`SELECT id,is_admin FROM users WHERE id=${owner} AND NOT disabled FOR SHARE`;
          if (!recipient) return refuse("person_off");
          const person = s.person(owner);
          if (!person?.is_active) return refuse("no_account");
          if (
            person.role === "viewer" ||
            (recipient.is_admin && person.role !== "admin" && person.access_scope !== "all")
          )
            return refuse("atom_write_required");
          if (!branch || id === target) return refuse("item_changed");
          const destination = s.tree.get(target);
          if (
            !destination ||
            destination.ancestorIds.length !== 1 ||
            !(await tx`SELECT 1 FROM atom_skill_branches WHERE user_id=${owner} AND atom_node_id=${target}`).length ||
            !(
              await tx`SELECT 1 FROM atom_skill_branches WHERE user_id IS NULL AND atom_node_id=${destination.ancestorIds[0]}`
            ).length
          )
            return refuse("branch_moved");
          if (s.mapped(target)) return refuse("branch_mapped");
          if (s.sharedAt(target, person.id)) return refuse("recipient_branch_shared");
          if (!branch.ancestorIds.includes(target)) {
            if (s.shared(id, s.leaver)) return refuse("item_changed");
          }
        } else if (branch && s.shared(id, s.leaver)) return refuse("item_changed");
        if (branch && (!target || !branch.ancestorIds.includes(target))) {
          const key = (await resolveAtomApiKey(tx)).trim();
          if (!key) return refuse("unavailable");
          await s.connected();
          await mutateBranch(s.url, key, id, target);
        }
        // A retry after a lost move reply still needs to remove the inactive user's grant.
        if (target) {
          const entry = s.grants.find(g => g.node_id === id && g.user_id === s.leaver && g.source === "api");
          if (entry) {
            await s.client.removeGrant(entry.id);
            await s.connected();
          }
        }
        await tx`DELETE FROM atom_skill_branches WHERE atom_node_id=${id} AND user_id=${item.user_id}`;
      }
      await tx`UPDATE handover_items SET decision=${input.decision},given_to_user_id=${owner},decided_by=${actor.id},
        decided_at=now() WHERE id=${input.item_id}`;
      await recordChange(tx, {
        channel: "web",
        userId: actor.id,
        subjectUserId: item.user_id,
        itemKind: "atom_branch",
        itemId: id,
        action: "handover." + input.decision,
        agentOwnerUserId: owner ?? undefined,
      });
      return { status: 204 };
    });
  } catch (error) {
    return refuse(
      error instanceof AtomAdminError ? (error.reason === "refused" ? "atom_refused" : error.reason) : "unavailable",
    );
  }
}
