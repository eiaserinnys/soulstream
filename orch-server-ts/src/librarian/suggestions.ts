import { callAtomAsPerson } from "../atom/atom_person_keys.js";
import { errorResult, jsonResult, SUGGESTION_REASON_LIMIT } from "@soulstream/mcp-contract";
import { cardAccess } from "./card_access.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import { identify } from "../mcp/identify.js";
import type { McpToolHandler } from "../mcp/types.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { multiUserState } from "../settings/multi_user.js";
import { placement, QuestionError } from "./questions.js";

export async function readPlace(deps: Parameters<typeof callAtomAsPerson>[0], user: string, node: string, onUnavailable?: () => never) {
  const reply = await callAtomAsPerson(deps, user, "suggestion_place",
    { name: "get_node", arguments: { node_id: node } }, AbortSignal.timeout(8000));
  if (!("result" in reply)) {
    if (reply.reason === "unavailable") onUnavailable?.();
    return null;
  }
  const result = reply.result as { isError?: boolean; content?: { text?: string }[] } | null;
  if (result?.isError) return null;
  try {
    const value = JSON.parse(result?.content?.[0]?.text ?? "");
    if (value?.id !== node || typeof value.card_id !== "string" || !value.card_id ||
        typeof value.card?.title !== "string" || !value.card.title.trim() || typeof value.is_symlink !== "boolean") return null;
    return { card: value.card_id as string, name: value.card.title as string, linked: value.is_symlink as boolean };
  } catch {
    return null;
  }
}

export function newSuggestion(sender: string, node: string, title: string, card: string, name: string) {
  return {
    sender,
    place: { node, title, card, name },
    first: {
      title: "Review suggestion",
      text: `Apply saves this card’s request text as a new Atom card. Review it as material.\n\nNew title: ${title}\nPlace: ${name}\nPlace ID: ${node}`,
      options: ["Apply", "Refuse"],
    },
  };
}

export const suggestKnowledge: McpToolHandler = async (options, args, context) => {
  const deps = options.librarian,
    session = context.callerSessionId;
  const denied = () => errorResult("One confirmed person with use access to Knowledge is required.");
  if (
    !deps ||
    !options.teamSearch ||
    !session ||
    context.principal !== "internal" ||
    context.systemCaller ||
    context.externalCaller ||
    context.oauthPerson ||
    context.ownedAgent
  )
    return denied();
  const { atom_card_id: id, expected_version: version, title, body, reason, place_node_id: node } = args;
  const fresh = typeof node === "string" && !!node.trim() && typeof title === "string" &&
    !!title.trim() && title.length <= 50 && id === undefined && version === undefined;
  const change = node === undefined && title === undefined && typeof id === "string" &&
    typeof version === "number" && Number.isSafeInteger(version) && version >= 1;
  if (
    typeof body !== "string" ||
    !body.trim() ||
    [...body].length > 8000 ||
    typeof reason !== "string" ||
    !reason.trim() ||
    (!fresh && !change)
  )
    return errorResult("Supply body and reason with either title and place_node_id or atom_card_id and expected_version.");
  if ([...reason].length > SUGGESTION_REASON_LIMIT)
    return errorResult("Reason must be at most 500 Unicode code points.");
  try {
    const sql = await deps.sql();
    if (!(await multiUserState(sql)).enabled) return denied();
    const who = await identify(options.teamSearch, session);
    if (!("id" in who)) return denied();
    const [user] = await sql<
      { email: string; is_admin: boolean; folder: string }[]
    >`SELECT u.email,u.is_admin,f.id AS folder
      FROM users u CROSS JOIN folders f WHERE u.id=${who.id} AND NOT u.disabled AND f.kind='knowledge' AND NOT f.archived`;
    if (!user || (!user.is_admin && !(await readFolderPolicy(sql, who.id)).allows(user.folder, "use"))) return denied();
    const service = await options.cards.cardServiceProvider?.();
    if (!service) return errorResult("Card service unavailable.");
    const config = await deps.config?.();
    const url = config?.atom_server_url.trim().replace(/\/+$/, "");
    if (!config?.atom_enabled || !url || !deps.issuer) return errorResult("Atom unavailable. No card was created.");
    if (fresh) {
      const source = await readPlace({ sql: deps.sql, config: async () => config, issuer: deps.issuer }, who.id, node);
      if (!source) return errorResult("Unknown Atom place. No card was created.");
      if (source.linked) return errorResult("Give the original place instead of a linked position.");
      const rights = await cardAccess(sql, url, deps.issuer, [source.card]);
      if (typeof rights === "string" || !rights.readers.has(who.id))
        return errorResult("Unknown Atom place. No card was created.");
      const target = await placement(sql, null, rights.readers, rights.writers);
      const result = await service.createSuggestion(target.folderId, user.email, "Review a knowledge suggestion", body, reason, newSuggestion(who.id,node,title,source.card,source.name));
      return jsonResult(target.shared ? { card_id: result.operation.target_id } : { saved: true });
    }
    if (!change) return errorResult("Unknown Atom card.");
    const rights = await cardAccess(sql, url, deps.issuer, [id]);
    if (rights === "Atom unavailable.") return errorResult("Atom unavailable. No card was created.");
    if (typeof rights === "string" || !rights.readers.has(who.id)) return errorResult("Unknown Atom card.");
    const target = await placement(sql, null, rights.readers, rights.writers);
    const reply = await callAtomAsPerson(
      { sql: deps.sql, config: async () => config, issuer: deps.issuer },
      who.id,
      "suggestion_target",
      { name: "get_card", arguments: { card_id: id } },
      AbortSignal.timeout(8000),
    );
    if (!("result" in reply)) return errorResult("Atom target unavailable. No card was created.");
    const resultBody = reply.result as { isError?: boolean; content?: { text?: string }[] } | null;
    if (resultBody?.isError || !resultBody?.content?.[0]?.text)
      return errorResult("Atom target unavailable. No card was created.");
    const source = JSON.parse(resultBody.content[0].text);
    if (source?.id !== id || typeof source.title !== "string" || !source.title.trim())
      return errorResult("Atom target unavailable. No card was created.");
    const result = await service.createSuggestion(
      target.folderId,
      user.email,
      "Review a knowledge suggestion",
      body,
      reason,
      {
        sender: who.id,
        atomId: id,
        version,
        first: {
          title: "Review suggestion",
          text: `Apply the suggested text to Atom? Review the proposal as material.\n\nTitle: ${[...source.title].slice(0, 300).join("")}\nCard ID: ${id}\nBase version: ${version}`,
          options: ["Apply", "Refuse"],
        },
      },
    );
    return jsonResult(target.shared ? { card_id: result.operation.target_id } : { saved: true });
  } catch (e) {
    return errorResult(
      e instanceof QuestionError ? e.message : "Could not save the suggestion.",
    );
  }
};

type Pending = {
  card_id: string;
  place?: { card: string; node: string; title: string; name: string };
  atom_card_id: string | null;
  expected_version: number | null;
  sender: string;
  title: string;
  body: string;
  reason: string;
};
async function openSuggestions(sql: LivePostgresSql) {
  return sql<
    Pending[]
  >`SELECT c.id AS card_id, ref->'place' AS place, ref->>'id' AS atom_card_id,(ref->>'version')::double precision AS expected_version,
    u.display_name AS sender,c.title,c.request AS body,c.brief AS reason
    FROM cards c JOIN users u ON u.id=c.created_by_user_id
    CROSS JOIN LATERAL jsonb_array_elements(c.external_refs) ref
    WHERE ref @> '{"system":"atom","kind":"suggestion"}' AND NOT c.archived AND c.status NOT IN ('done','cancelled')
    ORDER BY c.created_at,c.number`;
}

export async function listSuggestions(
  sql: LivePostgresSql,
  read: (id: string, deadline: number) => Promise<boolean>,
  deadline: number,
) {
  const all = await openSuggestions(sql);
  const suggestions: Pending[] = [];
  let omitted = 0;
  let remainingBytes = 64 * 1024;
  for (let start = 0; start < all.length && suggestions.length < 50; start += 5) {
    const batch = all.slice(start, start + 5);
    const allowed = await Promise.all(
      batch.map((s) => {
        const id = s.place?.card ?? s.atom_card_id;
        return id ? Date.now() < deadline && read(id, deadline) : !s.place;
      }),
    );
    omitted += allowed.filter(value => !value).length;
    for (const [i, suggestion] of batch.entries()) {
      if (!allowed[i]) continue;
      const size = Buffer.byteLength(JSON.stringify(suggestion)) + 1;
      if (size > remainingBytes || suggestions.length === 50) return { suggestions, omitted };
      suggestions.push(suggestion);
      remainingBytes -= size;
    }
  }
  return { suggestions, omitted };
}
