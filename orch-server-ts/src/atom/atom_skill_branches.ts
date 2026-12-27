import { z } from "zod";
import { recordChange } from "../audit/audit_writer.js";
import { resolveAtomApiKey, resolveAtomInstructionCredential } from "../mcp_central/atom_api_key.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { createAtomAdminClient } from "./atom_admin_client.js";
import { ATOM_SKILL_BRANCH_LOCK } from "./atom_connection_repository.js";
import type { AtomConnectionDependencies } from "./atom_connection_routes.js";

type Result = { nodeId: string } | { reason: string };
type Row = { atom_node_id: string; user_id: string | null };
const unavailable = { reason: "unavailable" };

export async function ensureAtomSkillBranch(
  deps: AtomConnectionDependencies & { issuer: string },
  id: string,
): Promise<Result> {
  try {
    const sql = await deps.sql();
    const config = await deps.config();
    const url = config.atom_server_url.trim().replace(/\/+$/, "");
    if (!url || !config.atom_enabled) return { reason: "disconnected" };

    async function check(tx: LivePostgresSql, locked: boolean): Promise<Result | undefined> {
      const [user] = await tx<{ email: string; display_name: string | null; is_admin: boolean }[]>`
        SELECT email, display_name, is_admin FROM users WHERE id=${id} AND NOT disabled AND lower(email)<>'owner@local'`;
      if (!user) return { reason: "person_off" };
      const connected = async () =>
        (
          await tx<{ admin_key: string }[]>`
        SELECT admin_key FROM atom_connection WHERE server_url=${url}`
        )[0]?.admin_key;
      if (!(await connected())) return { reason: "disconnected" };
      const shared = (await resolveAtomApiKey(tx)).trim();
      const instruction = await resolveAtomInstructionCredential(async () => tx);
      if (!shared) return unavailable;
      if (!instruction.dedicated || instruction.key === shared) return { reason: "instruction_key_required" };
      const client = createAtomAdminClient(url, connected);
      const person = (await client.people()).find(
        (p) => p.is_active && p.identities.some((i) => i.confirmed && i.issuer === deps.issuer && i.subject === id),
      );
      if (!person) return { reason: "no_account" };

      // Permission sync emits no branch grants for Soulstream admins.
      const wholeTree = person.role === "admin" || person.access_scope === "all";
      if (person.role === "viewer" || (user.is_admin && !wholeTree)) return { reason: "atom_write_required" };

      const rows = await tx<Row[]>`SELECT atom_node_id,user_id FROM atom_skill_branches
        WHERE user_id IS NULL OR user_id=${id} ORDER BY created_at DESC, atom_node_id DESC`;
      const tree = await client.branchTree();
      const current = rows.filter((row) => tree.has(row.atom_node_id));
      const parents = current.filter((row) => !row.user_id).map((row) => row.atom_node_id);
      const branch = current.find((row) => row.user_id === id)?.atom_node_id;
      if (parents.some((parent) => tree.get(parent)!.ancestorIds.length)) return { reason: "parent_moved" };
      const path = branch && tree.get(branch)!.ancestorIds;
      if (path && (path.length !== 1 || !parents.includes(path[0]!))) return { reason: "branch_moved" };
      if (!locked && !branch) return undefined;

      async function create(title: string, parent: string | null) {
        if (!(await connected())) throw Error("disconnected");
        const response = await fetch(url + "/api/cards", {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(5000),
          headers: { "x-api-key": shared, "content-type": "application/json" },
          body: JSON.stringify({ title, card_type: "structure", parent_node_id: parent }),
        });
        if (!response.ok) throw Error("create failed");
        const node = z.object({ node_id: z.string().uuid() }).parse(await response.json()).node_id;
        await tx`INSERT INTO atom_skill_branches(atom_node_id,user_id) VALUES (${node},${parent ? id : null})`;
        await recordChange(tx, {
          action: "atom.skill_branch.create",
          channel: "system",
          subjectUserId: id,
          itemKind: "atom_skill_branch",
          itemId: node,
        });
        return node;
      }

      const parent = path ? path[0]! : (parents[0] ?? (await create("Personal skills", null)));
      const probe = await fetch(url + "/api/tree/" + parent + "/children", {
        headers: { "x-api-key": instruction.key },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      await probe.body?.cancel();
      if (probe.ok) return { reason: "parent_readable" };
      if (probe.status !== 403 && probe.status !== 404) return { reason: "privacy_unknown" };
      const title = (user.display_name?.trim() || user.email).slice(0, 50).replace(/[\uD800-\uDBFF]$/, "");
      const nodeId = branch ?? (await create(title, parent));
      if (!wholeTree) {
        const hasWrite = branch && (await client.grants()).some(
          (g) => g.node_id === nodeId && g.user_id === person.id && g.source === "api" && g.level === "write",
        );
        if (!hasWrite) await client.grantWrite(nodeId, person.id);
      }
      return (await connected()) ? { nodeId } : { reason: "disconnected" };
    }

    const existing = await check(sql, false);
    if (existing) return existing;
    if (!sql.begin) return unavailable;
    return await sql.begin(async (tx) => {
      await tx`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;
      await tx`SET LOCAL lock_timeout = '5s'`;
      await tx`SELECT pg_advisory_xact_lock(${ATOM_SKILL_BRANCH_LOCK}::int, hashtext(current_schema()))`;
      // Re-read both stores after waiting. Commit known IDs even if Atom then fails.
      return (await check(tx, true).catch(() => unavailable)) ?? unavailable;
    });
  } catch {
    return unavailable;
  }
}
