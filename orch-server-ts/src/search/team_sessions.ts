import { resolveEventTypes } from "../runtime/live_cogito_search_helpers.js";
import { buildSearchPreview } from "@soulstream/search-contract";
import type { CogitoSearchProvider } from "../cogito/cogito_routes.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { withSearchDeadline } from "./team_deadline.js";

type Session = {
  session_id: string;
  folder_id: string;
  display_name: string | null;
  updated_at: Date | null;
};

export async function searchSessions(
  sql: SqlClient,
  provider: CogitoSearchProvider,
  q: string,
  ids: string[],
  signal: AbortSignal,
  deadlineAt: number,
) {
  const params = {
    q,
    top_k: 10,
    allowedFolderIds: ids,
    signal,
    deadlineAt,
    search_session_id: true,
    include_turn_summaries: true,
    include_highlight: true,
    include_story: true,
  };
  const hits = new Map<
    string,
    { kind: "session"; id: string; folder_id: string; title: string; excerpt: string; updated_at: unknown }
  >();
  function add(id: string, folder: string, title: string | null, excerpt: string, updated_at: unknown) {
    if (!hits.has(id) && ids.includes(folder) && hits.size < 10)
      hits.set(id, { kind: "session", id, folder_id: folder, title: title || id, excerpt, updated_at });
  }
  let reason: string | undefined;
  async function part(run: () => Promise<void>) {
    try {
      await run();
    } catch {
      reason ??= signal.aborted ? "timeout" : "source_failed";
    }
  }

  await part(async () => {
    const found = await provider.search({
      ...params,
      include_session_results: true,
      session_search_mode: "lexical",
    });
    const incomplete =
      found.search_status?.search ??
      Object.values(found.search_status?.session_sources ?? {}).find((s) => s.status === "partial");
    if (incomplete) reason = incomplete.reason ?? "incomplete";
    for (const s of found.session_results ?? []) {
      if (typeof s.folder_id === "string" && typeof s.session_id === "string")
        add(
          s.session_id,
          s.folder_id,
          String(s.title ?? s.session_id),
          String(s.excerpt ?? "").slice(0, 240),
          s.updated_at,
        );
    }
  });

  const batch = () => ({ results: [...hits.values()], partial: !!reason, ...(reason ? { reason } : {}) });
  if (hits.size === 10) return batch();

  // Expanded mode caps a global index before checking folders. Event mode
  // ranks by global term counts, so even inaccessible messages change order.
  // Reuse Cogito's match functions with explicit visible session IDs and no
  // score-based cutoff. Pick excerpts and rank using only visible data.
  await part(async () => {
    const types = sql.array(resolveEventTypes(params));
    const folders = sql.array(ids);
    const rows = await withSearchDeadline(
      sql,
      deadlineAt,
      (tx) => tx<(Session & { matched: string })[]>`
      WITH visible AS MATERIALIZED (
        SELECT session_id,folder_id,display_name,updated_at,left(prompt,2000) AS prompt
        FROM sessions WHERE folder_id=ANY(${folders}::text[]) AND coalesce(session_type,'')<>'llm'
      ), query_terms AS (
        SELECT DISTINCT term FROM unnest(event_search_tokenize(${q})) AS terms(term)
      ), matches AS (
        SELECT s.session_id,m.priority,m.matched,NULL::integer AS event_id
        FROM visible s LEFT JOIN session_digests d USING(session_id)
        CROSS JOIN LATERAL (VALUES (1,s.display_name),(2,s.prompt),(3,d.highlight),(4,d.narrative)) m(priority,matched)
        WHERE strpos(lower(m.matched),lower(${q}))>0
           OR (m.priority=2 AND EXISTS (SELECT 1 FROM query_terms) AND NOT EXISTS (
             SELECT term FROM query_terms
             EXCEPT SELECT unnest(event_search_tokenize(m.matched))
           ))
        UNION ALL
        SELECT session_id,5,session_id,id FROM session_id_search(${q},${types}::text[],NULL,${folders}::text[])
        WHERE strpos(lower(session_id),lower(${q}))>0
        UNION ALL
        SELECT session_id,6,searchable_text,id FROM event_search(
          ${q},ARRAY(SELECT session_id FROM visible),NULL,${types}::text[],${folders}::text[])
      ), ranked AS (
        SELECT *, strpos(lower(matched),lower(${q}))>0 AS phrase_match,
          (SELECT count(*) FROM query_terms WHERE term=ANY(event_search_tokenize(matched))) AS term_count
        FROM matches
      ), best AS (
        SELECT DISTINCT ON(session_id) session_id,priority,matched,phrase_match,term_count FROM ranked
        ORDER BY session_id,priority,phrase_match DESC,term_count DESC,event_id DESC
      )
      SELECT s.session_id,s.folder_id,s.display_name,s.updated_at,b.matched
      FROM best b JOIN visible s USING(session_id)
      ORDER BY b.priority,b.phrase_match DESC,b.term_count DESC,s.updated_at DESC NULLS LAST,s.session_id LIMIT 10`,
    );
    for (const s of rows)
      add(s.session_id, s.folder_id, s.display_name, buildSearchPreview(s.matched, q), s.updated_at);
  });
  return batch();
}
