import { recordChange } from "../audit/audit_writer.js";
import { readFolderPolicy } from "../board/folder_policy.js";
import type { FolderActorParams, RepositorySql } from "../cards/control_plane/card_types.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export function isDirectPerson(actor: FolderActorParams | undefined) {
  return (
    actor?.actorKind === "user" &&
    !!actor.actorUserId &&
    !actor.actorSessionId &&
    !actor.oauthClient &&
    !actor.ownedAgent &&
    actor.auditChannel !== "mcp"
  );
}

export class QuestionError extends Error {}
export type Question = {
  first: { title: string; text: string; options: string[] };
  ids: string[];
};
type Open = { id: string; number: number; folder_id: string; knowledge: boolean; ids: string[] };

// An answered question is still pending until the Librarian settles its card.
export async function openQuestions(sql: LivePostgresSql) {
  return sql<Open[]>`
    SELECT c.id,c.number,c.folder_id,f.kind='knowledge' AS knowledge,
      ARRAY(SELECT ref->>'id' FROM jsonb_array_elements(c.external_refs) ref
        WHERE ref @> '{"system":"atom","kind":"question"}') AS ids
    FROM cards c JOIN folders f ON f.id=c.folder_id
    WHERE c.external_refs @> '[{"system":"atom","kind":"question"}]'
      AND NOT c.archived AND c.status NOT IN ('done','cancelled')
    ORDER BY c.number`;
}

export async function reserveQuestion(sql: RepositorySql, ids: string[]) {
  // Different cases may target different homes. Serialize the overlap and cap
  // checks across folders until the card and its question commit.
  await sql`SELECT pg_advisory_xact_lock(hashtext('librarian.questions'))`;
  const open = await openQuestions(sql);
  const duplicate = open.find((row) => row.ids.some((id) => ids.includes(id)));
  if (duplicate) throw new QuestionError("Already asked on card #" + duplicate.number);
  if (open.length >= 20) throw new QuestionError("Already at the limit of 20 open questions.");
}

async function writeAtomRefs(sql: RepositorySql, cardId: string, refs: { system: string; kind: string; id?: string; version?: number }[]) {
  await sql`UPDATE cards SET external_refs=${sql.json(refs)} WHERE id=${cardId}`;
}

export async function linkQuestion(sql: RepositorySql, cardId: string, ids: string[]) {
  const refs = ids.map((id) => ({ system: "atom", kind: "question", id }));
  await writeAtomRefs(sql, cardId, refs);
  await recordChange(sql, {
    action: "librarian.asked",
    channel: "system",
    itemKind: "card",
    itemId: cardId,
    reason: JSON.stringify(ids),
  });
}

export async function placement(sql: LivePostgresSql, session: string | null, readers: Set<string>, writers: Set<string>) {
  const [knowledge] = await sql<{ id: string }[]>`SELECT id FROM folders WHERE kind='knowledge' AND NOT archived`;
  if (!knowledge) throw new QuestionError("Knowledge is unavailable. No card was created.");
  const people = await sql<{ id: string; is_admin: boolean; home: string | null }[]>`
    SELECT u.id,u.is_admin,h.id AS home FROM users u
    LEFT JOIN folders h ON h.kind='home' AND h.home_user_id=u.id AND NOT h.archived
    WHERE NOT u.disabled ORDER BY u.is_admin,u.id`;
  const policies = new Map<string, Awaited<ReturnType<typeof readFolderPolicy>>>();
  for (const person of people) {
    if (!person.is_admin) policies.set(person.id, await readFolderPolicy(sql, person.id));
  }
  if (people.every((p) => readers.has(p.id) || (!p.is_admin && !policies.get(p.id)!.allows(knowledge.id, "view"))))
    return { folderId: knowledge.id, shared: true };

  const open = await openQuestions(sql);
  const count = (home: string | null) => open.filter((row) => row.folder_id === home).length;
  const editor = people
    .filter(
      (p) =>
        p.home &&
        writers.has(p.id) &&
        (p.is_admin || policies.get(p.id)!.allows(p.home, "use")) &&
        ![...policies].some(([id, policy]) => id !== p.id && policy.allows(p.home!, "view")),
    )
    .sort((a, b) => Number(a.is_admin) - Number(b.is_admin) || count(a.home) - count(b.home))[0];
  if (editor?.home) return { folderId: editor.home, shared: false };
  if (session === null) throw new QuestionError("A private source needs an editor home. No proposal was saved.");
  const [own] = await sql<{ folder_id: string }[]>`SELECT folder_id FROM sessions WHERE session_id=${session}`;
  if (!own?.folder_id || [...policies.values()].some((policy) => policy.allows(own.folder_id, "view")))
    throw new QuestionError("No private folder is available.");
  return { folderId: own.folder_id, shared: false };
}

type Reply = {
  card_id: string;
  person: string;
  answer: string | null;
  selected_option: string | null;
  body: string | null;
};
export async function replies(sql: LivePostgresSql, ids: string[], since: string | null = null) {
  if (!ids.length) return [];
  return sql<Reply[]>`
    SELECT r.card_id,u.id AS person,r.answer,r.selected_option,r.body FROM (
      SELECT card_id,answered_by AS author,answer,selected_option,NULL::text AS body,answered_at AS at
      FROM card_questions WHERE card_id=ANY(${ids}::text[]) AND session_id IS NULL AND answer IS NOT NULL
        AND EXISTS (SELECT 1 FROM folder_operations op WHERE op.target_id=card_questions.card_id
          AND op.target_kind='card' AND op.operation_type='answer_card_question'
          AND op.payload_json->>'question_id'=card_questions.id AND op.payload_json @> '{"direct_person":true}')
      UNION ALL
      SELECT card_id,author_id,NULL,NULL,body,created_at FROM card_comments
      WHERE card_id=ANY(${ids}::text[]) AND session_id IS NULL AND author_kind='user' AND kind='comment'
        AND EXISTS (SELECT 1 FROM folder_operations op WHERE op.target_id=card_comments.card_id
          AND op.target_kind='card' AND op.operation_type='add_card_comment'
          AND op.payload_json->>'comment_id'=card_comments.id AND op.payload_json @> '{"direct_person":true}')
    ) r JOIN users u ON (u.id::text=r.author OR u.email=r.author) AND NOT u.disabled
    WHERE (${since}::timestamptz IS NULL OR r.at>${since}) ORDER BY r.at`;
}

export type Suggestion = {
  sender: string;
  place?: { node: string; card: string; name: string; title: string };
  atomId?: string;
  version?: number;
  first?: Question["first"];
};

export async function linkSuggestion(sql: RepositorySql, card: string, suggestion: Suggestion) {
  const { sender, atomId, version, place } = suggestion;
  const key = place ? { place: { node: place.node, title: place.title } } : { id: atomId ?? "" };
  await sql`SELECT pg_advisory_xact_lock(hashtext('knowledge.suggestions'))`;
  const [row] = await sql`SELECT count(*) FILTER (WHERE created_by_user_id=${sender}) AS total,
    bool_or(external_refs @> ${sql.json([{ system: "atom", kind: "suggestion", ...key }])}) AS duplicate
    FROM cards WHERE external_refs @> '[{"system":"atom","kind":"suggestion"}]'
    AND NOT archived AND status NOT IN ('done','cancelled')`;
  if (row?.duplicate) throw new QuestionError("An open suggestion already exists for this card.");
  if (Number(row?.total) >= 20) throw new QuestionError("You already have 20 open suggestions.");
  const ref = { system: "atom", kind: "suggestion", ...(place ? { place } : atomId ? { id: atomId, version: version! } : {}) };
  await writeAtomRefs(sql, card, [ref]);
  await recordChange(sql, {
    action: "suggestion.sent",
    channel: "mcp",
    userId: sender,
    itemKind: "card",
    itemId: card,
    reason: place?.node ?? atomId,
  });
}
