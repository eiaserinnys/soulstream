import { coercedNumberOrNull, nonEmptyStringOrNull } from "../http/input_helpers.js";
import type { LivePostgresSql } from "./live_db_sql.js";
import { LINKED_CARD_LATERAL_SQL } from "./live_session_link_sql.js";

export type SessionLinkedCard = {
  readonly cardNumber: number | null;
  readonly cardTitle: string | null;
};

type RawQuerySql = LivePostgresSql & {
  readonly unsafe: (
    query: string,
    parameters?: readonly unknown[],
  ) => PromiseLike<readonly Record<string, unknown>[]>;
};

const LINKED_CARDS_SQL = `SELECT
      session.session_id,
      linked_card.number AS card_number,
      linked_card.title AS card_title
    FROM sessions session
${LINKED_CARD_LATERAL_SQL}
    WHERE session.session_id = ANY($1::text[])`;

export async function loadSessionLinkedCards(
  sql: LivePostgresSql,
  sessionRows: readonly Record<string, unknown>[],
): Promise<Map<string, SessionLinkedCard>> {
  const sessionIds = sessionRows.flatMap((row) =>
    typeof row.session_id === "string" && row.session_id.length > 0
      ? [row.session_id]
      : [],
  );
  if (sessionIds.length === 0) return new Map();
  const rows = await (sql as RawQuerySql).unsafe(LINKED_CARDS_SQL, [sessionIds]);
  return new Map(rows.flatMap((row) => {
    if (typeof row.session_id !== "string") return [];
    return [[row.session_id, {
      cardNumber: coercedNumberOrNull(row.card_number),
      cardTitle: nonEmptyStringOrNull(row.card_title),
    }]];
  }));
}
