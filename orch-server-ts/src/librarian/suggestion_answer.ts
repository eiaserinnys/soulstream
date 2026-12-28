import { readPlace } from "./suggestions.js";
import { cardAccess } from "./card_access.js";
import { callAtomAsPerson } from "../atom/atom_person_keys.js";
import { recordChange } from "../audit/audit_writer.js";
import type { CardRow, FolderActorParams, RepositorySql } from "../cards/control_plane/card_types.js";
import { multiUserState } from "../settings/multi_user.js";
import { isDirectPerson } from "./questions.js";

type Atom = Parameters<typeof callAtomAsPerson>[0];
export type SuggestionAtom = () => Atom | undefined;

function reject(message: string, statusCode = 409): never {
  throw Object.assign(new Error(message), { statusCode });
}

async function mayEdit(deps: Atom, id: string, user: string) {
  const sql = await deps.sql();
  if (!(await multiUserState(sql)).enabled) return false;
  const config = await deps.config();
  const url = config.atom_server_url.trim().replace(/\/+$/, "");
  if (!config.atom_enabled || !url || !deps.issuer) return null;
  const rights = await cardAccess(sql, url, deps.issuer, [id]);
  if (rights === "Atom unavailable.") return null;
  return typeof rights !== "string" && rights.writers.has(user);
}

async function apply(deps: Atom, user: string, card: CardRow, id: string, version: number) {
  const reply = await callAtomAsPerson(
    deps,
    user,
    "apply_suggestion",
    {
      name: "update_card",
      arguments: { card_id: id, content: card.request, expected_version: version, edit_reason: card.brief },
    },
    AbortSignal.timeout(8000),
  );
  if ("result" in reply) {
    const result = reply.result as { isError?: boolean; content?: { text?: string }[] } | null;
    const text = result?.content?.[0]?.text;
    if (typeof text === "string") {
      if (result?.isError && text.includes("VersionConflict"))
        reject("The Atom card changed since this suggestion was made. Review the latest version.");
      if (!result?.isError) {
        const updated = parseConfirmation(text);
        if (updated?.id === id && updated.version === version + 1) return;
      }
    }
  }
  reject("Atom did not confirm the change. The suggestion is still open.");
}

async function createKnowledge(deps: Atom, user: string, node: string, title: string, content: string) {
  const reply = await callAtomAsPerson(deps, user, "apply_new_suggestion", {
    name: "create_card", arguments: { parent_node_id: node, card_type: "knowledge", title, content },
  }, AbortSignal.timeout(8000)).catch(() => null);
  if (reply && "result" in reply) {
    const result = reply.result as { isError?: boolean; content?: { text?: string }[] } | null;
    const created = parseConfirmation(result?.content?.[0]?.text ?? "");
    if (!result?.isError && created?.id && created.node_id && created.title === title && created.content === content)
      return created.id;
  }
  reject("Atom did not confirm creation. The card may already be saved. Check the place before pressing Apply again.");
}

function parseConfirmation(text: string) {
  try {
    return JSON.parse(text) as { id?: string; node_id?: string; title?: string; content?: string; version?: number } | null;
  } catch {
    return null;
  }
}

export async function suggestionQuestion(sql: RepositorySql, card: CardRow, question: string) {
  const ref = card.external_refs?.find((r) => r.system === "atom" && r.kind === "suggestion");
  if (!ref?.id && !ref?.place) return null;
  const [original] = await sql`SELECT revised_at FROM folder_operations op JOIN card_questions q ON q.id=${question} AND q.card_id=${card.id} AND q.answer IS NULL AND q.withdrawn_at IS NULL
    WHERE target_kind='card' AND target_id=${card.id} AND operation_type='ask_card_question'
      AND actor_kind='system' AND payload_json->>'question_id'=${question}
      AND op.idempotency_key=${"ask-preview:" + question}`;
  return original ? { ref, edited: !!original.revised_at } : null;
}

// Runs under the card lock, after the state machine accepts the answer.
export async function answerSuggestion(
  sql: RepositorySql,
  card: CardRow,
  actor: FolderActorParams,
  approval: Awaited<ReturnType<typeof suggestionQuestion>>,
  choice: string | null,
  getAtom?: SuggestionAtom,
) {
  if (!approval) return false;
  const { ref, edited } = approval;
  const place = ref.place;
  const source = place?.card ?? ref.id;
  if (!source) reject("Missing Atom target.");
  if (!isDirectPerson(actor)) reject("Only a signed-in person may answer this suggestion.", 403);
  if (card.archived || card.status === "done" || card.status === "cancelled") reject("This suggestion is closed.");
  if (edited && choice !== "Refuse")
    reject("The question was edited. Nothing was saved. Refuse it and ask for a new suggestion.");
  if (choice !== "Apply" && choice !== "Refuse") reject("Choose Apply or Refuse.", 422);
  const [person] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email=${actor.actorUserId!} AND NOT disabled`;
  const deps = getAtom?.();
  if (!person || !deps) reject("Cannot verify Atom access. The suggestion is still open.");
  const allowed = await mayEdit(deps, source, person.id).catch(() => null);
  if (allowed == null) reject("Atom is unavailable. The suggestion is still open.");
  const gone = "The place is gone or you cannot edit there.";
  if (!allowed && place) reject(gone, 403);
  if (!allowed) reject("Only someone who can edit this Atom card may answer.", 403);
  let reason = place?.node ?? source;
  if (choice === "Apply") {
    const [unchanged] = await sql`SELECT 1 FROM folder_operations
      WHERE target_kind='card' AND target_id=${card.id} AND operation_type='create_card' AND actor_kind='system'
      AND (payload_json->'place') IS NOT DISTINCT FROM ${place ? sql.json(place) : null}::jsonb
      AND (payload_json->'place' IS NULL OR payload_json->>'title'=${card.title})
      AND payload_json->>'request'=${card.request} AND payload_json->>'brief'=${card.brief}`;
    if (!unchanged) reject("This suggestion was edited. Ask for a new suggestion.");
    if (place) {
      const current = await readPlace(deps, person.id, place.node);
      if (!current || current.linked || current.card !== place.card) reject(gone, 403);
      if (current.name !== place.name) reject("The place was renamed. Refuse this and ask for a new suggestion.");
      const created = await createKnowledge(deps, person.id, place.node, place.title, card.request);
      reason = place.node + " " + created;
    } else {
      if (!ref.version || !Number.isSafeInteger(ref.version)) reject("Missing Atom version.");
      await apply(deps, person.id, card, source, ref.version);
    }
  }
  await recordChange(sql, {
    action: choice === "Apply" ? "suggestion.applied" : "suggestion.refused",
    channel: actor.auditChannel ?? "web",
    userId: person.id,
    itemKind: "card",
    itemId: card.id,
    reason,
  });
  return true;
}
