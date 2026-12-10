import { assertSingleCardAssignee } from "../card_assignee.js";
import { CARD_CONTENT_COLUMNS, type CardContentColumn } from "../state/card_columns.js";
import type { DecodedCardWrite } from "../state/card_decision_decoder.js";
import type { CardRow, FolderActorParams, RepositorySql } from "./card_types.js";

type PatchedCard = Pick<CardRow, "id" | "status" | "outcome" | "assignee_session_id" | "archived">;
export type CardContentWrite = { [K in CardContentColumn]?: unknown };
const JSON_COLUMNS = ["now", "items", "verification_condition"] as const;

/** Content writes: columns outside the decision. A state column here is a caller bug. */
export async function patchCardContentTx(sql: RepositorySql, card: PatchedCard, fields: CardContentWrite, actor: FolderActorParams, eventId: number | null) {
  const allowed: readonly string[] = CARD_CONTENT_COLUMNS;
  for (const key of Object.keys(fields)) if (!allowed.includes(key)) throw new Error(`Card content write cannot set ${key}`);
  await applyCardWrite(sql, card, fields, actor, eventId);
}

/** Decision writes: only what decodeCardDecision produced. The outcome rides along with a status change. */
export async function patchDecidedCardTx(sql: RepositorySql, card: PatchedCard, write: DecodedCardWrite, actor: FolderActorParams, eventId: number | null, outcome?: string) {
  if (write.kind !== "card") throw new Error(`Decision write ${write.kind} is not a card write`);
  const fields: Record<string, unknown> = { ...write.fields };
  if (outcome !== undefined && fields.status !== undefined && fields.status !== card.status) fields.outcome = outcome;
  for (const key of JSON_COLUMNS) if (fields[key] !== undefined && fields[key] !== null) fields[key] = sql.json(fields[key] as never);
  await applyCardWrite(sql, card, fields, actor, eventId);
}

/** Apply final column writes. Assignment uniqueness remains a SQL fence. */
async function applyCardWrite(sql: RepositorySql, card: PatchedCard, fields: Record<string, unknown>, actor: FolderActorParams, eventId: number | null) {
  const next = { ...card, ...fields };
  if (typeof next.assignee_session_id === "string" && (Object.hasOwn(fields, "assignee_session_id") || fields.archived === false) && !next.archived)
    await assertSingleCardAssignee(sql, next.assignee_session_id, card.id);
  const writes = { ...fields };
  if (card.outcome != null && writes.status !== undefined && writes.status !== card.status
    && !(card.status === "review" && writes.status === "done")
    && !(card.status === "supervisor_review" && (writes.status === "review" || writes.status === "done"))) writes.outcome ??= null;
  await sql`UPDATE cards SET ${sql(writes)},
    number=CASE WHEN ${writes.archived===false} THEN COALESCE(number,nextval('cards_number_seq')) ELSE number END,
    status_changed_at=CASE WHEN ${writes.status!==undefined && writes.status!==card.status} THEN NOW() ELSE status_changed_at END,
    version=version+1,updated_at=NOW(),updated_session_id=${actor.actorSessionId},updated_event_id=${eventId} WHERE id=${card.id}`;
}
