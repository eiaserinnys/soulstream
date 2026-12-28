type Query = <T extends Record<string, unknown>[]>(
  strings: TemplateStringsArray,
  ...args: unknown[]
) => PromiseLike<T>;

export async function detached(sql: Query, cardId: string, sessionId?: string | null) {
  return (
    !!sessionId &&
    !!(
      await sql<{ session_id: string }[]>`SELECT session_id FROM card_detached_sessions
    WHERE card_id=${cardId} AND session_id=${sessionId}`
    )[0]
  );
}

export async function requireAttached(sql: Query, cardId: string, sessionId?: string | null) {
  if (await detached(sql, cardId, sessionId))
    throw Object.assign(new Error("Session detached from this card"), {
      statusCode: 403,
      code: "CARD_SESSION_DETACHED",
    });
}

export async function guardRegistration(
  sql: Query,
  input: { cardId?: string | null; sessionId: string; callerSessionId?: string | null },
) {
  if (!input.cardId) return;
  await sql`SELECT session_id FROM sessions WHERE session_id IN (${input.sessionId},${input.callerSessionId ?? null}) ORDER BY session_id FOR NO KEY UPDATE`;
  await sql`SELECT id FROM cards WHERE id=${input.cardId} FOR UPDATE`;
  await requireAttached(sql, input.cardId, input.sessionId);
  await requireAttached(sql, input.cardId, input.callerSessionId);
}
