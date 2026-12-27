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
  exclude?: string,
) {
  const params = {
    q,
    top_k: exclude ? 11 : 10,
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
    if (id !== exclude && !hits.has(id) && ids.includes(folder) && hits.size < 10)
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
    const sessions = found.session_results ?? [];
    if (!sessions.length) return;
    const eligible = await withSearchDeadline(sql, deadlineAt, (tx) => tx<{ session_id: string }[]>`
      SELECT session_id FROM sessions
      WHERE session_id=ANY(${sql.array(sessions.map((session) => String(session.session_id)))}::text[])
        AND folder_id=ANY(${sql.array(ids)}::text[]) AND coalesce(session_type,'')<>'llm'
    `);
    const eligibleIds = new Set(eligible.map(({ session_id }) => session_id));
    for (const s of sessions) {
      if (typeof s.folder_id === "string" && typeof s.session_id === "string" && eligibleIds.has(s.session_id))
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

  // Expanded mode caps a global index before checking folders. Event mode
  // ranks by global term counts, so even inaccessible messages change order.
  // Reuse Cogito's match functions with explicit visible session IDs and no
  // score-based cutoff. Pick excerpts and rank using only visible data.
  await part(async () => {
    const types = sql.array(resolveEventTypes(params));
    const folders = sql.array(ids);
    const lexicalIds = sql.array([...hits.keys()]);
    const rows = await withSearchDeadline(
      sql,
      deadlineAt,
      (tx) => tx<(Session & { matched: string | null })[]>`
      WITH query AS (
        SELECT lower(${q}) AS phrase, session_search_compact(${q}) AS compact,
          ARRAY(SELECT DISTINCT unnest(event_search_tokenize(${q}))) AS terms
      ), visible AS MATERIALIZED (
        SELECT session_id,folder_id,display_name,updated_at,left(prompt,2000) AS prompt,
          display_name_search_key,prompt_search_key
        FROM sessions WHERE folder_id=ANY(${folders}::text[]) AND coalesce(session_type,'')<>'llm'
          AND session_id IS DISTINCT FROM ${exclude ?? null}::text
      ), metadata AS MATERIALIZED (
        SELECT s.session_id,m.priority,m.matched,
          coalesce(strpos(lower(m.matched),q.phrase)>0 OR
            (q.compact<>'' AND starts_with(m.compact,q.compact)),false) AS phrase_match,
          ARRAY(SELECT unnest(q.terms) INTERSECT SELECT unnest(event_search_tokenize(m.matched))) AS terms
        FROM visible s LEFT JOIN session_digests d USING(session_id)
        CROSS JOIN query q
        CROSS JOIN LATERAL (VALUES (1,s.display_name,s.display_name_search_key),
          (2,s.prompt,s.prompt_search_key),(3,d.highlight,NULL),(4,d.narrative,NULL)) m(priority,matched,compact)
        WHERE m.matched IS NOT NULL
      ), transcript AS MATERIALIZED (
        SELECT session_id,id FROM event_search(
          ${q},ARRAY(SELECT session_id FROM visible),NULL,${types}::text[],${folders}::text[])
      ), term_postings AS (
        SELECT v.session_id,p.event_id,array_agg(d.term) AS terms
        FROM query q JOIN event_search_dictionary d ON d.term=ANY(q.terms)
        CROSS JOIN visible v JOIN event_search_session_keys k USING(session_id)
        CROSS JOIN LATERAL (
          SELECT event_id FROM event_search_postings
          WHERE term_id=d.term_id AND session_key=k.session_key OFFSET 0
        ) p JOIN transcript t ON t.session_id=v.session_id AND t.id=p.event_id
        GROUP BY v.session_id,p.event_id
      ), matches AS MATERIALIZED (
        SELECT m.session_id,m.priority,m.matched,NULL::integer AS event_id,m.phrase_match,m.terms
        FROM metadata m CROSS JOIN query q
        WHERE m.phrase_match OR (m.priority<=2 AND cardinality(m.terms)>0 AND
          cardinality(m.terms)=cardinality(q.terms))
          OR (m.priority=1 AND m.session_id=ANY(${lexicalIds}::text[]))
        UNION ALL
        SELECT v.session_id,1,NULL,NULL,false,ARRAY[]::text[]
        FROM visible v WHERE v.display_name IS NULL AND v.session_id=ANY(${lexicalIds}::text[])
        UNION ALL
        SELECT s.session_id,5,s.session_id,NULL,true,ARRAY[]::text[]
        FROM session_id_search(${q},${types}::text[],NULL,${folders}::text[]) s
        JOIN visible v USING(session_id) CROSS JOIN query q
        WHERE strpos(lower(s.session_id),q.phrase)>0
        UNION ALL
        SELECT t.session_id,6,NULL,t.id,
          coalesce(p.terms=ARRAY[q.phrase],false) OR EXISTS (
            SELECT 1 FROM events e WHERE e.session_id=t.session_id AND e.id=t.id
              AND strpos(lower(e.searchable_text),q.phrase)>0
          ), coalesce(p.terms,ARRAY[]::text[])
        FROM transcript t LEFT JOIN term_postings p ON p.session_id=t.session_id AND p.event_id=t.id
        CROSS JOIN query q
      ), coverage AS (
        SELECT session_id,count(DISTINCT term) AS term_count
        FROM matches LEFT JOIN LATERAL unnest(terms) AS words(term) ON true
        GROUP BY session_id
      ), best AS (
        SELECT DISTINCT ON(session_id) * FROM matches
        ORDER BY session_id,phrase_match DESC,cardinality(terms) DESC,priority,event_id DESC
      ), winners AS (
        SELECT v.session_id,v.folder_id,v.display_name,v.updated_at,b.matched,b.event_id,
          row_number() OVER (ORDER BY b.phrase_match DESC,c.term_count DESC,cardinality(b.terms) DESC,
            b.priority,v.updated_at DESC NULLS LAST,v.session_id) AS rank
        FROM best b JOIN visible v USING(session_id) JOIN coverage c USING(session_id)
        ORDER BY rank LIMIT 10
      )
      SELECT w.session_id,w.folder_id,w.display_name,w.updated_at,coalesce(w.matched,e.searchable_text) AS matched
      FROM winners w LEFT JOIN events e ON e.session_id=w.session_id AND e.id=w.event_id
      ORDER BY w.rank`,
    );
    const fallback = new Map(hits);
    hits.clear();
    for (const s of rows) {
      const excerpt = s.matched ? buildSearchPreview(s.matched, q) : fallback.get(s.session_id)?.excerpt ?? "";
      add(s.session_id, s.folder_id, s.display_name, excerpt, s.updated_at);
    }
  });
  return batch();
}
