import { createPersistentContextService } from "../src/persistent-context/persistent_context_service.js";
import { SessionStoryReadRepository } from "../src/control_plane/repositories/session_story_read_repository.js";
import { isPersistentJevCandidatesDebugEvent } from "@soulstream/wire-schema/persistent-jev-candidates";
import { recallWords } from "../src/persistent-context/recall_words.js";
import { resolveEventTypes } from "../src/runtime/live_cogito_search_helpers.js";
import { buildSearchPreview } from "@soulstream/search-contract";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { createLiveCogitoSearchProvider } from "../src/runtime/live_cogito_search_provider.js";
import { createLiveSearchDbConnectionFactory, type LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";
import { registerTeamSearch, type TeamSearchOptions } from "../src/cogito/team_search_routes.js";
import { searchText, textQuery } from "../src/search/team_text.js";
import { searchSessions } from "../src/search/team_sessions.js";
import { collect, merge, teamSearch } from "../src/search/team_search.js";

let db: IsolatedPostgres;
const app = Fastify({ forceCloseConnections: true });
beforeAll(async () => {
  db = await openIsolatedPostgres({ max: 4 });
  const { sql, url } = db;
  const reader = new CardMcpReadService(createFolderContentSqlAdapter(sql as unknown as LivePostgresSql));
  registerTeamSearch(app, {
    sql,
    cards: async () => reader,
    sessions: createLiveCogitoSearchProvider({
      searchDbConnectionFactory: createLiveSearchDbConnectionFactory({ databaseUrl: url }),
    }),
    person: async (r) => (r.headers.person ? { id: String(r.headers.person), isAdmin: r.headers.person === "admin" } : null),
    access: (r) => {
      if (r.headers.person === "slow") throw Object.assign(new Error("statement timeout"), { code: "57014" });
      return {
        restricted: r.headers.person !== "admin",
        allowedFolderIds: [String(r.headers.person)],
      };
    },
  });
  await sql`INSERT INTO folders(id,name) VALUES ('a','A'),('b','B'),('texts','Texts')`;
}, 60000);
afterAll(async () => {
  await app.close();
  await db?.cleanup();
}, 30000);

async function seed(id: string) {
  const { sql } = db;
  await sql`INSERT INTO markdown_documents(id,folder_id,title) VALUES (${id},${id},'needle')`;
  await sql`INSERT INTO pages(id,folder_id,title) VALUES (${id},${id},${id})`;
  await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES (${id},${id},'x','needle')`;
  await sql`INSERT INTO cards(id,folder_id,title,position_key,status) VALUES (${id},${id},'needle','x','todo')`;
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,status,session_type) VALUES (${id},${id},'needle','idle','claude')`;
}
it("scopes all four providers before ranking and rejects anonymous and agent requests", async () => {
  const url = "/api/team-search?q=needle";
  expect((await app.inject({ url })).statusCode).toBe(401);
  expect(
    (await app.inject({ url, headers: { person: "admin", "x-soulstream-agent-session-id": "a" } }))
      .statusCode,
  ).toBe(403);
  const get = async (person: string) => (await app.inject({ url, headers: { person } })).json();
  await seed("a");
  const before = await get("a");
  await seed("b");
  await db.sql`INSERT INTO pages(id,title) VALUES ('root','needle')`;
  expect(await get("a")).toEqual(before);
  for (const person of ["a", "b", "admin"]) {
    const data = await get(person);
    expect(data.sources.filter((s: { kind: string }) => s.kind !== "atom")).toEqual(Array(4).fill(expect.objectContaining({ status: "complete" })));
    expect(data.results.map((r: { kind: string; id: string }) => r.kind + r.id).sort()).toEqual(
      (person === "admin" ? ["a", "b"] : [person])
        .flatMap((id) => ["document", "page", "card", "session"].map((k) => k + id))
        .concat(person === "admin" ? ["pageroot"] : [])
        .sort(),
    );
  }
}, 30000);

it("uses both GIN indexes with the exact service SQL for both scopes", async () => {
  await db.sql`INSERT INTO pages(id,folder_id,title) VALUES ('plan','a','plan')`;
  await db.sql`INSERT INTO markdown_documents(id,folder_id,title) SELECT n::text,'a','unrelated' FROM generate_series(1,2000) n`;
  await db.sql`INSERT INTO blocks(id,page_id,position_key,text_plain) SELECT n::text,'plan',n::text,'unrelated' FROM generate_series(1,2000) n`;
  await db.sql`VACUUM ANALYZE markdown_documents`;
  await db.sql`VACUUM ANALYZE blocks`;
  await db.sql.begin(async (sql) => {
    await sql`SET LOCAL enable_seqscan=off`;
    for (const admin of [false, true])
      for (const kind of ["document", "page"] as const) {
        const plan = await sql.unsafe("EXPLAIN " + textQuery(kind), [
          "needle",
          sql.array(admin ? ["a", "b", "texts"] : ["a"]),
          ...(kind === "page" ? [admin] : []),
        ]);
        expect(JSON.stringify(plan)).toContain(
          kind === "page" ? "blocks_terms_idx" : "markdown_documents_terms_idx",
        );
      }
  });
});
it("rechecks full runs, including omitted keys, for each block and document", async () => {
  const { sql } = db;
  const huge = "x".repeat(1025);
  for (const [id, content] of Object.entries({
    single: "장 中 a 가나다 normal " + huge,
    embedded: "시장 中國 cat 가나 나다 normal",
    digits: "제3장 3中 3a",
  })) {
    await sql`INSERT INTO markdown_documents(id,folder_id,title,body) VALUES (${id},'texts','doc',${content})`;
    await sql`INSERT INTO pages(id,folder_id,title) VALUES (${id},'texts',${id})`;
    await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES (${id},${id},'x',${content})`;
  }
  await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES ('split','digits','y','normal')`;
  expect((await searchText(sql, "page", "normal 제3장", ["texts"], false)).results).toEqual([]);
  for (const kind of ["document", "page"] as const) {
    const find = (q: string) => searchText(sql, kind, q, ["texts"], false);
    for (const q of ["", "  ", "!!!", huge])
      expect(await find(q)).toEqual({ results: [], reason: "no_searchable_terms" });
    for (const q of ["가나다", "normal " + huge, "Ａ", "장", "中"]) {
      expect((await find(q)).results.map((r) => r.id).sort()).toEqual(
        ["장", "中"].includes(q) ? ["digits", "single"] : ["single"],
      );
    }
  }
});

it("weights ranks, reserves space and keeps results on failure or timeout", async () => {
  const hit = {
    kind: "document" as const,
    id: "x",
    folder_id: "a",
    title: "x",
    excerpt: "x",
    updated_at: null,
  };
  const many = Array(16).fill(hit);
  const session = { ...hit, kind: "session" as const };
  for (const limit of [3, 5]) {
    const hits = merge([many, [{ ...hit, kind: "card" }], Array(10).fill(session)], limit);
    expect(hits.filter((r) => r.kind === "document")).toHaveLength(Math.floor(limit / 2));
  }
  expect(merge([many, [session], [{ ...hit, kind: "card" }]], 4).map((r) => r.kind)).toEqual([
    "document",
    "card",
    "document",
    "session",
  ]);
  expect(merge([many], 50)).toHaveLength(10);
  const answer = await collect(
    {
      atom: async () => ({ results: [] }),
      document: async () => ({ results: [hit] }),
      page: async () => {
        throw Error();
      },
      card: async () => ({ results: [] }),
      session: () => new Promise(() => {}),
    },
    20,
    AbortSignal.timeout(10),
  );
  expect(answer.results).toEqual([hit]);
  expect(answer.sources.map((s) => s.status)).toEqual(["complete", "complete", "partial", "complete", "partial"]);
});

it("finds interior titles, prompts and transcript-only sessions before hidden hits can compete", async () => {
  const { sql } = db;
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,prompt,status,session_type) VALUES
 ('title-hit','a','Discuss kiwi harvest',null,'idle','claude'),
 ('prompt-hit','a','Planning','Discuss kiwi harvest','idle','claude'),
 ('separated-prompt','a','Planning','Discuss kiwi then harvest','idle','claude'),
 ('second-event','a','Transcript',null,'idle','claude'),('event-hit','a','Meeting',null,'idle','claude')`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text) VALUES ('second-event',1,'assistant_message','harvest harvest kiwi'),('event-hit',1,'user_message','Discuss kiwi harvest kiwi')`;
  await sql`SELECT process_event_search_outbox_batch(500)`;
  const search = async (q = "kiwi") =>
    (
      await app.inject({ url: "/api/team-search?q=" + encodeURIComponent(q), headers: { person: "a" } })
    ).json();
  const before = await search();
  const twoWords = await search("kiwi harvest");
  expect(twoWords.results).toHaveLength(5);
  expect(twoWords.results).toContainEqual(expect.objectContaining({ id: "separated-prompt" }));
  expect(before.results.map((r: { id: string }) => r.id).sort()).toEqual([
    "event-hit",
    "prompt-hit",
    "second-event",
    "separated-prompt",
    "title-hit",
  ]);
  expect(before.sources).toContainEqual(expect.objectContaining({ kind: "session", status: "complete" }));
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,prompt,status,session_type)
 SELECT 'hidden-'||n,'b','kiwi','kiwi','idle','claude' FROM generate_series(1,310)n`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text)
 SELECT 'hidden-'||n,1,'user_message','kiwi' FROM generate_series(1,310)n`;
  await sql`SELECT process_event_search_outbox_batch(500)`;
  expect(await search()).toEqual(before);
  expect(await search("kiwi harvest")).toEqual(twoWords);
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text) SELECT 'hidden-1',n,'user_message','harvest' FROM generate_series(2,800)n`;
  await sql`SELECT process_event_search_outbox_batch(1000)`;
  expect(await search("kiwi harvest")).toEqual(twoWords);
}, 30000);

it("cuts excerpts at the match in normalized text", async () => {
  const body = ("한".repeat(260) + " 발견").normalize("NFD");
  await db.sql`INSERT INTO markdown_documents(id,folder_id,title,body) VALUES ('nfd','texts','nfd',${body})`;
  expect((await searchText(db.sql, "document", "발견", ["texts"], false)).results[0]?.excerpt).toContain(
    "발견",
  );
});

it.each([["hand", "handover"], ["장", "시장"]])("shows the verified %s match in document and page excerpts", async (word, embedded) => {
  const { sql } = db;
  const id = "excerpt-" + word;
  const body = embedded + " ".repeat(300) + word + " verified";
  await sql`INSERT INTO markdown_documents(id,folder_id,title,body) VALUES (${id},'texts','doc',${body})`;
  await sql`INSERT INTO pages(id,folder_id,title) VALUES (${id},'texts',${"Excerpt " + embedded})`;
  await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES (${id},${id},'x',${body})`;
  for (const kind of ["document", "page"] as const) {
    const { results } = await searchText(sql, kind, word, ["texts"], false);
    expect(results.find((result) => result.id === id)?.excerpt).toContain(word + " verified");
  }
});

it("returns 504 when the team search access query times out", async () => {
  const response = await app.inject({ url: "/api/team-search?q=needle", headers: { person: "slow" } });
  expect(response.statusCode).toBe(504);
});

it("excludes LLM sessions when supplemental session search fails", async () => {
  const { sql } = db;
  await sql`INSERT INTO sessions(session_id,folder_id,status,session_type) VALUES
    ('fallback-person','a','idle','claude'),('fallback-llm','a','idle','llm')`;
  let transactions = 0;
  const failingSql = new Proxy(sql, {
    get(target, key, receiver) {
      if (key === "begin" && ++transactions === 2) {
        return async () => { throw new Error("Supplemental search unavailable"); };
      }
      return Reflect.get(target, key, receiver);
    },
  });
  const response = await searchSessions(failingSql, {
    search: () => ({
      results: [],
      navigation_results: [],
      session_results: ["fallback-person", "fallback-llm"].map((session_id) => ({ session_id, folder_id: "a" })),
    }),
  }, "fallback", ["a"], AbortSignal.timeout(5000), Date.now() + 5000);
  expect(response).toMatchObject({ partial: true, reason: "source_failed" });
  expect(response.results.map(({ id }) => id)).toEqual(["fallback-person"]);
});

it("stops blocked text queries at the database deadline", async () => {
  await db.sql.begin(async (tx) => {
    await tx`LOCK TABLE markdown_documents IN ACCESS EXCLUSIVE MODE`;
    await expect(
      searchText(db.sql, "document", "needle", ["a"], false, Date.now() + 500),
    ).rejects.toMatchObject({ code: "57014" });
  });
});

it("keeps an older full transcript match ahead of more than ten newer partial matches", async () => {
  const { sql } = db;
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,status,session_type,updated_at)
    VALUES ('billing-best','a','Archived meeting','idle','claude',now()-interval '30 days')`;
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,status,session_type,updated_at)
    SELECT 'new-meeting-'||n,'a','Meeting','idle','claude',now() FROM generate_series(1,12)n`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text)
    VALUES ('billing-best',1,'user_message','The billing plan is here'),
           ('billing-best',2,'user_message','A later lunch plan')`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text)
    SELECT 'new-meeting-'||n,1,'user_message','Lunch plan for Friday' FROM generate_series(1,12)n`;
  await sql`SELECT process_event_search_outbox_batch(500)`;
  const response = await app.inject({ url: "/api/team-search?q=billing%20plan", headers: { person: "a" } });
  expect(response.statusCode).toBe(200);
  const answer = response.json();
  expect(answer.results).toHaveLength(10);
  expect(answer.results[0]).toMatchObject({ id: "billing-best", excerpt: expect.stringContaining("billing plan") });
  expect(answer.sources).toContainEqual(expect.objectContaining({ kind: "session", status: "complete" }));
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,status,session_type,updated_at)
    VALUES ('split-terms','a','Meeting','idle','claude',now()-interval '3 days'),
           ('compact-title','a','PR-3140 follow-up','idle','claude',now())`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text)
    VALUES ('split-terms',1,'user_message','About billing'),
           ('split-terms',2,'user_message','About a plan'),
           ('split-terms',3,'user_message','회의정책안')`;
  await sql`SELECT process_event_search_outbox_batch(500)`;
  const search = async (q: string) => (
    await app.inject({ url: "/api/team-search?q=" + encodeURIComponent(q), headers: { person: "a" } })
  ).json();
  expect((await search("billing plan")).results.slice(0,2).map((r: { id: string }) => r.id)).toEqual([
    "billing-best", "split-terms",
  ]);
  expect((await search("pr3140")).results).toContainEqual(expect.objectContaining({ id: "compact-title" }));
  expect((await search("회의정책")).results).toContainEqual(expect.objectContaining({ id: "split-terms" }));
}, 30000);

it("ranks exact prompts and transcripts ahead of ten newer partial titles", async () => {
  const { sql } = db;
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,prompt,status,session_type,updated_at)
    VALUES ('policy-transcript','a','Meeting',null,'idle','claude',now()-interval '3 days'),
           ('policy-prompt','a','Planning','Write down the PR review policy','idle','claude',now()-interval '3 days')`;
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,status,session_type,updated_at)
    SELECT 'review-title-'||n,'a','Review PR keyboard focus '||n,'idle','claude',now()
    FROM generate_series(1,10)n`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text)
    VALUES ('policy-transcript',1,'user_message','We agreed on the PR review policy')`;
  await sql`SELECT process_event_search_outbox_batch(500)`;
  const search = async () => (
    await app.inject({ url: "/api/team-search?q=PR%20review%20policy", headers: { person: "a" } })
  ).json();
  const before = await search();
  expect(before.results.slice(0,2).map((r: { id: string }) => r.id).sort()).toEqual([
    "policy-prompt", "policy-transcript",
  ]);
  expect(before.sources).toContainEqual(expect.objectContaining({ kind: "session", status: "complete" }));
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,prompt,status,session_type)
    SELECT 'hidden-policy-'||n,'b','PR review policy','PR review policy','idle','claude'
    FROM generate_series(1,30)n`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text)
    SELECT 'hidden-policy-'||n,1,'user_message','PR review policy' FROM generate_series(1,30)n`;
  await sql`SELECT process_event_search_outbox_batch(500)`;
  expect(await search()).toEqual(before);
});

it.each([
  { key: "particle", query: "결제 정책", exact: "결제 정책을 이렇게 정했다", partial: "결제 화면 고침" },
  { key: "plural", query: "review card", exact: "Here are the review cards", partial: "Please review this" },
])("ranks an exact transcript phrase with a $key above newer partial matches", async ({ key, query, exact, partial }) => {
  const { sql } = db;
  const best = key + "-exact";
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,status,session_type,updated_at)
    VALUES (${best},'a','Meeting','idle','claude',now()-interval '3 days')`;
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,status,session_type,updated_at)
    SELECT ${key}||'-partial-'||n,'a','Meeting','idle','claude',now() FROM generate_series(1,12)n`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text)
    VALUES (${best},1,'user_message',${exact})`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text)
    SELECT ${key}||'-partial-'||n,1,'user_message',${partial} FROM generate_series(1,12)n`;
  await sql`SELECT process_event_search_outbox_batch(500)`;
  const response = await app.inject({
    url: "/api/team-search?q=" + encodeURIComponent(query),
    headers: { person: "a" },
  });
  expect(response.statusCode).toBe(200);
  const answer = response.json();
  expect(answer.results[0]).toMatchObject({ id: best, excerpt: expect.stringContaining(query) });
  expect(answer.sources).toContainEqual(expect.objectContaining({ kind: "session", status: "complete" }));
});

// Frozen ranking query from before direct postings lookup. No lexical hits in this comparison.
async function referenceRanking(q: string, exclude?: string) {
  const { sql } = db;
  const folders = sql.array(["ranking"]);
  const types = sql.array(resolveEventTypes({ q, top_k: 10, search_session_id: true, include_highlight: true, include_story: true, include_turn_summaries: true }));
  const lexicalIds = sql.array([] as string[]);
  const rows = await sql<{ session_id: string; matched: string }[]>`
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
      ORDER BY w.rank`;
  return rows.map((row) => ({ id: row.session_id, excerpt: buildSearchPreview(row.matched, q) }));
}

it("preserves visible session order and best excerpts against the original ranking", async () => {
  const { sql } = db;
  await sql`INSERT INTO folders(id,name) VALUES ('ranking','Ranking')`;
  await sql`INSERT INTO sessions(session_id,folder_id,display_name,prompt,updated_at)
    SELECT 'rank-'||i,'ranking',CASE WHEN i=1 THEN 'update project title' END,
      CASE WHEN i=2 THEN 'update project request' END, '2026-01-01'::timestamptz
    FROM generate_series(1,15) i`;
  await sql`INSERT INTO session_digests(session_id,highlight,narrative,narrative_through_event_id)
    VALUES ('rank-3','update project highlight','story',1),('rank-4','summary','update project story',1)`;
  await sql`SELECT setseed(0.3177)`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text)
    SELECT 'rank-'||i,j,(ARRAY['user_message','assistant_message','turn_summary','tool_use'])[1+j%4],
      (ARRAY['update','project','blue project update','검색어목록','검색어','검색 결과','blue'])
        [1+floor(random()*7)::int]||' sample '||j
    FROM generate_series(6,14)i CROSS JOIN generate_series(1,12)j`;
  await sql`INSERT INTO events(session_id,id,event_type,searchable_text) VALUES
    ('rank-5',1,'user_message','update projects'),('rank-5',2,'user_message','project update blue'),
    ('rank-15',1,'user_message','orphan update project')`;
  await sql`SELECT process_event_search_outbox_batch(1000)`;
  const [indexed] = await sql`
    SELECT count(*)::int AS total FROM event_search_documents
    JOIN event_search_session_keys USING (session_key)
    JOIN sessions USING (session_id) WHERE folder_id='ranking'`;
  expect(indexed).toMatchObject({ total: 111 });
  await sql.begin(async (tx) => {
    await tx`SET LOCAL soulstream.skip_event_search_index='on'`;
    await tx`DELETE FROM events WHERE session_id='rank-15'`;
  });
  for (const q of ["update", "update project", "blue project update", "update update", "검색어", "검색 결과", "orphan"]) {
    const exclude = q === "update" ? "rank-1" : undefined;
    const actual = await searchSessions(sql, { search: () => ({ results: [], navigation_results: [] }) },
      q, ["ranking"], AbortSignal.timeout(5000), Date.now() + 5000, exclude);
    expect(actual.partial).toBe(false);
    expect(actual.results.map(({ id, excerpt }) => ({ id, excerpt }))).toEqual(await referenceRanking(q, exclude));
  }
});

it("keeps lexical results when the ranking deadline expires", async () => {
  const { sql } = db;
  await sql`INSERT INTO sessions(session_id,folder_id,status,session_type)
    VALUES ('deadline-lexical','a','idle','claude')`;
  await sql.begin(async (tx) => {
    await tx`LOCK TABLE event_search_postings IN ACCESS EXCLUSIVE MODE`;
    const signal = AbortSignal.timeout(250);
    const result = await searchSessions(sql, {
      search: () => ({
        results: [], navigation_results: [],
        session_results: [{ session_id: "deadline-lexical", folder_id: "a" }],
      }),
    }, "deadline", ["a"], signal, Date.now() + 500);
    expect(result).toMatchObject({ partial: true, reason: "timeout", results: [{ id: "deadline-lexical" }] });
  });
});

it("ranks two words before newer one-word documents and pages, within recall scope", async () => {
  const { sql, url } = db;
  await sql`INSERT INTO folders(id,name) VALUES ('recall','Recall'),('hidden-recall','Hidden')`;
  for (const [id, folder, title] of [
    ["both", "recall", "배포 정책"],
    ["newer", "recall", "배포"],
    ["secret", "hidden-recall", "배포 정책"],
  ] as const) {
    await sql`INSERT INTO markdown_documents(id,folder_id,title) VALUES (${id},${folder},${title})`;
    await sql`INSERT INTO pages(id,folder_id,title) VALUES (${id},${folder},${id})`;
    await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES (${id},${id},'x',${title})`;
    await sql`INSERT INTO cards(id,folder_id,title,position_key,status) VALUES (${id},${folder},${title},'x','done')`;
  }
  const q = "지난주 회의에서 정한 배포 정책을 정리해줘";
  const deps = {
    sql,
    cards: async () => new CardMcpReadService(createFolderContentSqlAdapter(sql as unknown as LivePostgresSql)),
    sessions: createLiveCogitoSearchProvider({
      searchDbConnectionFactory: createLiveSearchDbConnectionFactory({ databaseUrl: url }),
    }),
  };
  const run = (words: string[]) =>
    teamSearch(
      deps,
      { restricted: true, allowedFolderIds: ["recall"] },
      false,
      q,
      50,
      new AbortController().signal,
      Date.now() + 5000,
      async () => ({ reason: "shared_run" }),
      "current",
      words,
    );
  const { results } = await run(recallWords(q));
  for (const kind of ["document", "page"])
    expect(results.filter((h) => h.kind === kind).map((h) => h.id)).toEqual(["both", "newer"]);
  expect(results.some((h) => h.id === "secret")).toBe(false);
  expect(
    (await run([])).sources.filter((s) => s.kind !== "session").every((s) => s.reason === "no_searchable_terms"),
  ).toBe(true);
});

it("recalls title-only pages and keeps a block found by a later word", async () => {
  const { sql, url } = db;
  await sql`INSERT INTO folders(id,name) VALUES ('page-recall','Pages')`;
  await sql`INSERT INTO pages(id,folder_id,title) VALUES
    ('t1','page-recall','배포 정책'), ('t2','page-recall','배포')`;
  await sql`INSERT INTO blocks(id,page_id,position_key,text_plain) VALUES
    ('b1','t1','x','unrelated body'), ('b2','t2','x','정책 body')`;
  const searchDbConnectionFactory = createLiveSearchDbConnectionFactory({ databaseUrl: url });
  const service = createPersistentContextService({
    teamSearch: {
      sql,
      cards: async () => new CardMcpReadService(createFolderContentSqlAdapter(sql as unknown as LivePostgresSql)),
      sessions: createLiveCogitoSearchProvider({ searchDbConnectionFactory }),
    },
    candidates: {
      storyReads: new SessionStoryReadRepository(sql, searchDbConnectionFactory),
      readSessionAndBoundedCandidates: async () => ({
        sessionIsPersistent: true, inputEventId: 1, allowedFolderIds: ["page-recall"],
        turnSummaries: [], cards: [], recentCompletedSessions: [],
      }),
    },
    typesafeApiKey: "test",
    logMissingInput: () => {},
    logNullReason: () => {},
    fetchImpl: async (_, init) => {
      const keys = Object.keys(JSON.parse(String(init?.body)).questions);
      return Response.json({ answers: Object.fromEntries(keys.map(key => [key, { score: 3 }])) });
    },
  });
  const { observation } = await service.evaluatePersistentCandidates({
    sessionId: "current", inputId: "input", request: "배포 정책",
    signal: new AbortController().signal, deadlineAt: Date.now() + 5000,
  });
  const pages = observation?.selected.filter(hit => hit.kind === "page");
  expect(pages).toHaveLength(2);
  expect(pages?.find(hit => hit.page_id === "t1")).not.toHaveProperty("block_id");
  expect(pages).toContainEqual(expect.objectContaining({ page_id: "t2", block_id: "b2" }));
  expect(isPersistentJevCandidatesDebugEvent({ type: "debug", kind: "persistent_jev_candidates", observation })).toBe(true);
});

it("cancels document, page and session queries when the client disconnects", async () => {
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const url = origin + "/api/team-search?q=needle";
  const headers = { person: "a" };
  await db.sql.begin(async tx => {
    await tx`LOCK TABLE markdown_documents, blocks, event_search_postings IN ACCESS EXCLUSIVE MODE`;
    const waiting = async () => (await tx`
      SELECT DISTINCT relation FROM pg_locks WHERE NOT granted
      AND relation IN ('markdown_documents'::regclass, 'blocks'::regclass, 'event_search_postings'::regclass)
    `).length;
    const controller = new AbortController();
    const response = fetch(url, { headers, signal: controller.signal }).catch(error => error.name);
    try {
      await expect.poll(waiting, { timeout: 3000 }).toBe(3);
      controller.abort();
      expect(await response).toBe("AbortError");
      await expect.poll(waiting).toBe(0);
    } finally {
      controller.abort();
    }
  });
  const retry = await fetch(url, { headers });
  expect(retry.status).toBe(200);
  const data = await retry.json() as { sources: { kind: string }[] };
  expect(data.sources.filter(s => s.kind !== "atom"))
    .toEqual(Array(4).fill(expect.objectContaining({ status: "complete" })));
}, 30000);

it("cancels blocked card SQL when the client disconnects", async () => {
  const origin = app.server.listening ? app.listeningOrigin : await app.listen({ host: "127.0.0.1", port: 0 });
  const controller = new AbortController();
  await db.sql.begin(async tx => {
    await tx`LOCK TABLE card_comments IN ACCESS EXCLUSIVE MODE`;
    const blockedCardReads = async () => (await tx`
      SELECT pid FROM pg_locks WHERE NOT granted AND relation = 'card_comments'::regclass
    `).length;
    const response = fetch(`${origin}/api/team-search?q=needle`, {
      headers: { person: "a" }, signal: controller.signal,
    }).catch(error => error.name);
    try {
      await expect.poll(blockedCardReads, { timeout: 3000 }).toBe(1);
      controller.abort();
      expect(await response).toBe("AbortError");
      await expect.poll(blockedCardReads).toBe(0);
    } finally {
      controller.abort();
    }
  });
}, 30000);

it.each(["request aborted", "reply destroyed"])("skips search when the %s before route entry", async (condition) => {
  const register = vi.fn();
  const person = vi.fn();
  registerTeamSearch({ get: register } as unknown as FastifyInstance, { person } as unknown as TeamSearchOptions);
  const handler = register.mock.calls[0]![1];
  const request = { query: { q: "needle" }, headers: {}, raw: { aborted: condition === "request aborted", once: vi.fn() } };
  const reply = { raw: { destroyed: condition === "reply destroyed", once: vi.fn() } };
  expect(await handler(request, reply)).toBe(reply);
  expect(person).not.toHaveBeenCalled();
  expect(request.raw.once).not.toHaveBeenCalled();
  expect(reply.raw.once).not.toHaveBeenCalled();
});

it("applies Owner/Admin privacy before search, folder projections and MCP browse", async () => {
  const { registerCogitoRoutes } = await import("../src/cogito/cogito_routes.js");
  const { registerBoardItemRoutes } = await import("../src/board/board_item_routes.js");
  const { registerFolderRoutes } = await import("../src/folders/folder_routes.js");
  const { createLiveFolderProvider } = await import("../src/runtime/live_folder_route_provider.js");
  const { createLiveBoardItemRouteProvider } = await import("../src/runtime/live_board_item_route_provider.js");
  const { createLiveCogitoSearchAccessProvider } = await import("../src/runtime/live_cogito_search_access_provider.js");
  const { createBoardLocalPorts } = await import("../src/mcp/board_local_ports.js");
  const { FolderContentRepository } = await import("../src/board/folder_content_repository.js");
  const { readFolderPolicy } = await import("../src/board/folder_policy.js");
  const { sql, url } = db;
  const [owner, member, admin] = await sql<{ id: string; is_admin: boolean }[]>`
    INSERT INTO users (email, is_admin) VALUES ('privacy-owner@test',false), ('privacy-member@test',false),
      ('privacy-admin@test',true) RETURNING id, is_admin
  `;
  const people = [owner!,member!,admin!];
  await sql`INSERT INTO folders (id,name) VALUES ('privacy','Shared')`;
  const [role] = await sql<{ id: string }[]>`INSERT INTO roles (name) VALUES ('Shared editor') RETURNING id`;
  await sql`INSERT INTO role_entries (role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','privacy','edit')`;
  for (const person of [owner!, member!]) await sql`INSERT INTO role_assignments (role_id,principal_kind,principal_id)
    VALUES (${role!.id},'user',${person.id})`;
  await sql`INSERT INTO sessions (session_id,folder_id,display_name,session_type,status,summary_run,agent_owner_user_id)
    VALUES ('privacy-summary','privacy','privacyquery secret title','claude','completed',true,${owner!.id}),
      ('privacy-normal','privacy','privacyquery ordinary title','claude','completed',false,${owner!.id})`;
  await sql`INSERT INTO events (session_id,id,event_type,payload,searchable_text)
    VALUES ('privacy-summary',1,'assistant_message','{"content":"privacyquery secret excerpt"}','privacyquery secret excerpt'),
      ('privacy-normal',1,'assistant_message','{"content":"privacyquery ordinary excerpt"}','privacyquery ordinary excerpt')`;
  const scoped = Fastify();
  const resolver = { resolveSql: async () => sql as unknown as LivePostgresSql, close: async () => {} };
  const folders = createLiveFolderProvider(resolver);
  const items = new FolderContentRepository(resolver);
  const sessions = createLiveCogitoSearchProvider({ searchDbConnectionFactory: createLiveSearchDbConnectionFactory({ databaseUrl: url }) });
  async function accessFor(id: string) {
    if (id === admin!.id) return { restricted: false, allowedFolderIds: [] };
    const policy = await readFolderPolicy(sql, id);
    return { restricted: true, allowedFolderIds: [...policy.visible], policy };
  }
  const access = (req: { headers: Record<string, unknown> }) => accessFor(String(req.headers.person));
  const searchAccess = createLiveCogitoSearchAccessProvider({
    accessProvider: {
      resolveAccess: ({ request }) => access(request as { headers: Record<string, unknown> }),
      requireSessionAccess: async () => {}, requireFolderAccess: async () => {},
    },
    repository: { listFoldersForAccess: async () => folders.listFolders(), getSessionAccessRecord: async () => null },
  });
  registerCogitoRoutes(scoped, { searchProvider: sessions, accessProvider: searchAccess,
    provider: {} as never, briefCollector: {} as never });
  registerTeamSearch(scoped, {
    sql, sessions, access: request => searchAccess.resolveAccess(request),
    cards: async () => new CardMcpReadService(createFolderContentSqlAdapter(sql as unknown as LivePostgresSql)),
    person: async request => {
      const p = people.find(person => person.id === request.headers.person);
      return p ? { id: p.id, isAdmin: p.is_admin } : null;
    },
  });
  registerBoardItemRoutes(scoped, { provider: createLiveBoardItemRouteProvider(resolver, folders),
    accessProvider: { resolveAccess: access }, host: {} as never });
  registerFolderRoutes(scoped, {
    provider: folders, accessProvider: { resolveAccess: access }, nodeCredentials: null,
  });
  try {
    for (const person of people) {
      const hidden = person.id === member!.id;
      for (const [path, ordinary, summary] of [
        ["/cogito/search?q=privacyquery&include_session_results=true&top_k=10", "privacy-normal", "privacy-summary"],
        ["/api/team-search?q=privacyquery", "privacy-normal", "privacy-summary"],
        ["/api/board-items?folderId=privacy", "session:privacy-normal", "session:privacy-summary"],
        ["/api/folders", "privacy-normal", "privacy-summary"],
      ] as const) {
        const response = await scoped.inject({ url: path, headers: { person: person.id } });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.body, path).toContain(ordinary);
        if (hidden) {
          expect(response.body, path).not.toContain(summary);
          expect(response.body, path).not.toContain("secret excerpt");
          expect(response.body, path).not.toContain("secret title");
        } else expect(response.body, path).toContain(summary);
      }
      const { store } = createBoardLocalPorts({
        board: { host: { reads: items } }, cards: { resolveAccess: () => accessFor(person.id) },
      } as unknown as Parameters<typeof createBoardLocalPorts>[0], { principal: "internal", callerSessionId: null, nodeId: "local" });
      for (const query of [null, "privacyquery"]) {
        const result = await store.listFolderItems({
          folderId: "privacy", query, includeArchived: false, itemTypes: ["session"], limit: 20, cursor: 0,
        });
        expect(result.total).toBe(hidden ? 1 : 2);
        expect(JSON.stringify(result)).toContain("privacy-normal");
        expect(JSON.stringify(result).includes("privacy-summary")).toBe(!hidden);
      }
    }
  } finally {
    await scoped.close();
  }
}, 30_000);
