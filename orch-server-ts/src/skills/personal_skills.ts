import { parse } from "yaml";
import { z } from "zod";
import { callAtomAsPerson } from "../atom/atom_person_keys.js";
import { ensureAtomSkillBranch } from "../atom/atom_skill_branches.js";
import { identify } from "../mcp/identify.js";
import type { McpCallContext, McpHostOptions } from "../mcp/types.js";
import { multiUserState } from "../settings/multi_user.js";
import { stripCompileHeader } from "./link_blocks.js";
import type { SkillCatalogEntry } from "./skill_catalog.js";

const messages: Record<string, string> = {
  shared_run: "Start a private run without outside input.",
  shared_folder: "Start a run in your home or a private folder.",
  disconnected: "Ask a Soulstream Admin to reconnect Atom.",
  person_off: "Ask a Soulstream Admin to enable your personal account.",
  retry: "Could not read your saved branch. Please retry, then ask an Atom Admin to check access.",
  unavailable: "Ask an Atom Admin to check Atom availability.",
  instruction_key_required: "Ask a Soulstream Admin to configure a separate instruction key.",
  no_account: "Ask an Atom Admin to link your account.",
  no_link: "Ask an Atom Admin to confirm your account link.",
  atom_write_required:
    "Your Atom account is read-only or an Admin limited to branches. Ask an Atom Admin to change its role or access.",
  parent_moved: "Ask an Atom Admin to restore the personal skills parent.",
  branch_moved: "Ask an Atom Admin to restore your skill branch.",
  parent_readable: "Ask an Atom Admin to restrict the personal skills parent.",
  privacy_unknown: "Ask an Atom Admin to verify branch privacy.",
  admin_off: "Ask a Soulstream Admin to restore your Atom key.",
  atom_person_off: "Ask an Atom Admin to enable your account.",
  server_changed: "Ask a Soulstream Admin to check the Atom connection.",
  duplicate: "Ask an Atom Admin to resolve the duplicate account link.",
};
const envelope = z.object({
  isError: z.literal(false).optional(),
  content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
});
const lower = (s: string) => s.trim().toLowerCase();
class Failure extends Error {}
export async function personalSkills(
  options: McpHostOptions,
  context: McpCallContext | undefined,
  request: { query: string } | { name: string },
) {
  const requested = "name" in request ? request.name : undefined;
  const input = "query" in request ? request.query : request.name;
  const deps = options.teamSearch;
  const atom = deps?.atom;
  if (!deps || !atom || !context?.callerSessionId || context.principal !== "internal" || context.systemCaller) return;
  let explicit = false;
  try {
    const sql = await atom.sql();
    if (!(await multiUserState(sql)).enabled) return;
    const person = await identify(deps, context.callerSessionId);
    if ("reason" in person) {
      if (!input.includes("/")) return;
      const [owner] = await sql<
        { email: string; display_name: string | null }[]
      >`SELECT u.email,u.display_name FROM users u JOIN sessions s ON s.created_by_user_id=u.id WHERE s.session_id=${context.callerSessionId}`;
      if (!owner || ![owner.email, owner.display_name].some((p) => p && lower(input).startsWith(lower(p) + "/")))
        return;
      return { explicit: true, error: messages[person.reason]! };
    }
    const id = person.id;
    const [user] = await sql<
      { email: string; display_name: string | null }[]
    >`SELECT email,display_name FROM users WHERE id=${id} AND NOT disabled`;
    if (!user) return;
    const prefixes = [user.display_name?.trim() || user.email, user.email];
    const prefix = prefixes.map(lower).find((p) => lower(input).startsWith(p + "/"));
    explicit = prefix !== undefined;
    if (requested?.includes("/") && !explicit) return;
    async function read(node_id: string, list = false) {
      const response = await callAtomAsPerson(
        atom!,
        id,
        "personal_skills",
        { name: "compile_subtree", arguments: { node_id, depth: list ? 1 : 0, include_ids: true, titles_only: list } },
        context?.signal,
      );
      if ("reason" in response) throw new Failure(response.reason);
      const parsed = envelope.safeParse(response.result);
      if (!parsed.success) throw new Failure("unavailable");
      const text = parsed.data.content[0].text;
      if (/<!--\s*truncated/i.test(text)) throw new Failure("unavailable");
      return text;
    }
    const saved = await sql<
      { atom_node_id: string }[]
    >`SELECT atom_node_id FROM atom_skill_branches WHERE user_id=${id} ORDER BY created_at DESC, atom_node_id DESC`;
    let listing: string | undefined;
    for (const row of saved) {
      try {
        listing = await read(row.atom_node_id, true);
        break;
      } catch (e) {
        if (!(e instanceof Failure) || e.message !== "unavailable" || context.signal?.aborted) throw e;
      }
    }
    if (listing === undefined) {
      if (!requested || !explicit) return { explicit };
      const branch = await ensureAtomSkillBranch(atom, id);
      if ("reason" in branch) {
        // Provisioning checks write access before it checks whether the saved branch still exists.
        throw new Failure(saved.length && branch.reason === "atom_write_required" ? "retry" : branch.reason);
      }
      listing = await read(branch.nodeId, true);
    }
    const names = new Map<string, SkillCatalogEntry | null>();
    for (const line of listing.split(/\r?\n/)) {
      const match = /^\s*├── (.+) <!-- node:(\S+) card:\S+ depth:1\b(.*) -->$/.exec(line);
      if (!match || !/\bchars:[1-9]/.test(match[3]!) || match[3]!.includes("symlink:true")) continue;
      const title = match[1]!.trim();
      if (!title) continue;
      const key = lower(title);
      names.set(key, names.has(key) ? null : { name: title, description: "", bodyNodeId: "personal:" + match[2] });
    }
    const entries: SkillCatalogEntry[] = [];
    const titles: string[] = [];
    for (const [key, entry] of names) {
      if (!entry) {
        if (requested && [key, ...prefixes.map((p) => lower(p) + "/" + key)].includes(lower(requested)))
          return { explicit, error: "Rename duplicate personal skills in Atom before loading." };
        continue;
      }
      titles.push(entry.name);
      // Slash titles require an own prefix so a foreign prefix cannot select them.
      if (!entry.name.includes("/")) entries.push(entry);
      entries.push(...prefixes.map((p) => ({ ...entry, name: p + "/" + entry.name })));
    }
    async function readBody(ref: string) {
      let nodeId = ref.slice("personal:".length);
      let markdown = stripCompileHeader(await read(nodeId)).trim();
      if (/^body_node_id:/m.test(markdown)) {
        let data;
        try {
          data = parse(markdown);
        } catch {
          /* Plain Markdown. */
        }
        if (typeof data?.description === "string" && typeof data.body_node_id === "string") {
          nodeId = data.body_node_id;
          markdown = stripCompileHeader(await read(nodeId)).trim();
        }
      }
      if (!markdown) throw new Failure("unavailable");
      return { nodeId, markdown, childCount: 0 };
    }
    function search(limit: number) {
      const needle = lower(input).slice(prefix ? prefix.length + 1 : 0);
      const exact = titles.filter((title) => lower(title) === needle);
      const matching = exact.length ? exact : titles.filter((title) => lower(title).includes(needle));
      return {
        exact: exact.length > 0,
        matches: matching.slice(0, limit).map((title) => prefixes[0] + "/" + title),
      };
    }
    return { entries, search, readBody, explicit };
  } catch (e) {
    return explicit ? { explicit, error: personalFailure(e) } : undefined;
  }
}
export function personalFailure(e: unknown) {
  return (e instanceof Failure && messages[e.message]) || messages.unavailable!;
}
