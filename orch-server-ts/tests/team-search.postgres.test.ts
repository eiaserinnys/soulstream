import { afterAll, beforeAll, expect, it } from "vitest";
import Fastify from "fastify";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";
import { createLiveCogitoSearchProvider } from "../src/runtime/live_cogito_search_provider.js";
import { createLiveSearchDbConnectionFactory, type LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";
import { registerTeamSearch } from "../src/cogito/team_search_routes.js";
import { searchText, textQuery } from "../src/search/team_text.js";
import { searchSessions } from "../src/search/team_sessions.js";
import { collect, merge } from "../src/search/team_search.js";

let db: IsolatedPostgres;
const app = Fastify();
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
});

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
