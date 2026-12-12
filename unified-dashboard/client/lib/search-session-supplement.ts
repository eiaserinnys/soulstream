import { isRecord } from "../../../packages/wire-schema/src/json_record";

const MAX_SUPPLEMENT_SESSION_IDS = 200;

export async function fetchMissingSessions(
  sessionIds: readonly string[],
  knownSessionIds: ReadonlySet<string>,
  request: typeof fetch = fetch,
): Promise<Record<string, unknown>[]> {
  const missing = [...new Set(sessionIds)]
    .filter((sessionId) => !knownSessionIds.has(sessionId))
    .slice(0, MAX_SUPPLEMENT_SESSION_IDS);
  if (missing.length === 0) return [];

  const query = new URLSearchParams({ limit: String(missing.length) });
  for (const sessionId of missing) query.append("session_id", sessionId);

  const response = await request(`/api/sessions?${query.toString()}`);
  if (!response.ok) {
    throw new Error(`Session supplement failed: ${response.status}`);
  }
  const payload = await response.json() as { sessions?: unknown };
  return Array.isArray(payload.sessions)
    ? payload.sessions.filter(isRecord)
    : [];
}
