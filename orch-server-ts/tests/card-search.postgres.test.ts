import { withQueryBudget } from "./helpers/with_query_budget.js";
import { cardHandlers } from "../src/mcp/card_handlers.js";
import { searchTeam } from "../src/mcp/search_team.js";
import { teamSearch, merge } from "../src/search/team_search.js";
import type { McpCallContext, McpHostOptions } from "../src/mcp/types.js";
import { createPersistentContextService } from "../src/persistent-context/persistent_context_service.js";
import { SessionStoryReadRepository } from "../src/control_plane/repositories/session_story_read_repository.js";
import { createLiveSearchDbConnectionFactory, type LivePostgresSql } from "../src/runtime/live_db_sql.js";
import Fastify from "fastify";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { registerProductionAuthGuard } from "../src/runtime/production_auth_guard.js";
import { registerBoardHttpAudit } from "../src/audit/board_http_audit.js";
import { registerTeamSearch } from "../src/cogito/team_search_routes.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardMcpReadRepository, type CardMcpSearchQuery } from "../src/cards/control_plane/card_mcp_read_repository.js";
import type { RepositorySql, SqlClient } from "../src/cards/control_plane/card_types.js";
import { openIsolatedPostgres, type IsolatedPostgres } from "./isolated_postgres_harness.js";

let db: IsolatedPostgres;
let repo: CardMcpReadRepository;
let cardService: CardControlPlaneService;
const boardAccess = { restricted: true, allowedFolderIds: ["visible"] };
const searchAccess = { restricted: true, allowedFolderIds: ["visible", "archived"] };
const mcpContext: McpCallContext = { principal: "internal", callerSessionId: "fixture", nodeId: "local" };
const sessions = { search: () => ({ results: [], navigation_results: [] }) };
const cardOptions = () => ({
  resolveAccess: () => boardAccess,
  cardServiceProvider: async () => cardService,
  provider: { listFolders: () => [{ id: "visible" }], listSessionAssignments: () => ({}) },
});
const teamOptions = () => ({ sql: db.sql, cards: async () => cardService.mcpRead, sessions });
const searchMcpTeam = (query: string) => searchTeam({
  cards: cardOptions(),
  teamSearch: teamOptions(),
  sessions: { cogito: { accessProvider: { resolveAccess: () => searchAccess } } },
} as unknown as McpHostOptions, { query }, mcpContext);
const query = (q: string, options: Partial<CardMcpSearchQuery> = {}): CardMcpSearchQuery => ({
  query: q, folderId: null, status: null, allowedFolderIds: ["visible", "archived"], limit: 10,
  ...options,
});
beforeAll(async () => {
  db = await openIsolatedPostgres({ max: 4 });
  const sql = createFolderContentSqlAdapter(db.sql as unknown as LivePostgresSql);
  repo = new CardMcpReadRepository(sql);
  cardService = new CardControlPlaneService(sql, { appendEventTx: async () => 1 });
  await db.sql`INSERT INTO folders(id,name,archived) VALUES
    ('visible','Visible',false),('hidden','Hidden',false),('archived','Archived',true)`;
  await db.sql`UPDATE folders SET parent_folder_id='visible' WHERE id='archived'`;
}, 60000);
afterAll(async () => await db?.cleanup());

it("preserves substring matches and card-only archive scope", async () => {
  await db.sql`INSERT INTO cards(id,folder_id,title,request,position_key,status) VALUES
    ('oauth','archived','Credentials','OAuthIntegration','x','todo')`;
  expect((await repo.searchCards(query("auth"))).rows.map((row) => row.id)).toEqual(["oauth"]);
  expect((await repo.searchCards(query("auth", { archiveScope: "card_and_folder" }))).rows).toEqual([]);
  expect((await repo.searchCards(query("auth", { matchMode: "indexed" }))).rows).toEqual([]);
  const cards = cardOptions();
  expect((await cardHandlers.search_cards({ cards }, { query: "auth" })).structuredContent)
    .toMatchObject({ results: [] });
  expect((await cardHandlers.list_cards({ cards }, { query: "auth" })).structuredContent)
    .toMatchObject({ cards: [] });
  expect((await searchMcpTeam("auth")).structuredContent).toMatchObject({ results: [] });
});

it("MCP search_cards and list_cards query match whole words but not partial words", async () => {
  await db.sql`INSERT INTO folders(id,name) VALUES ('wordsearch','Word search')`;
  await db.sql`INSERT INTO cards(id,folder_id,title,request,position_key,status) VALUES
    ('wholeword','wordsearch','Credentials','OAuthIntegration','wholeword','todo')`;
  const cards = { ...cardOptions(), resolveAccess: () => ({ restricted: true, allowedFolderIds: ["wordsearch"] }) };
  expect((await cardHandlers.search_cards({ cards }, { query: "OAuthIntegration" })).structuredContent)
    .toMatchObject({ results: [{ id: "wholeword" }] });
  expect((await cardHandlers.list_cards({ cards }, { query: "OAuthIntegration" })).structuredContent)
    .toMatchObject({ cards: [{ id: "wholeword" }] });
  expect((await cardHandlers.search_cards({ cards }, { query: "auth" })).structuredContent)
    .toMatchObject({ results: [] });
  expect((await cardHandlers.list_cards({ cards }, { query: "auth" })).structuredContent)
    .toMatchObject({ cards: [] });
});

it("MCP search_cards and list_cards query keep card-only archive scope", async () => {
  await db.sql`INSERT INTO folders(id,name,archived) VALUES ('archscope','Archive scope',false)`;
  await db.sql`INSERT INTO folders(id,name,archived,parent_folder_id) VALUES
    ('archscopechild','Archive scope child',true,'archscope')`;
  await db.sql`INSERT INTO cards(id,folder_id,title,request,position_key,status,archived) VALUES
    ('archivedcard','archscope','Archive probe','archivescopeprobe','archivedcard','todo',true),
    ('folderarchived','archscopechild','Archive probe','archivescopeprobe','folderarchived','todo',false)`;
  const cards = { ...cardOptions(), resolveAccess: () => ({ restricted: true, allowedFolderIds: ["archscope"] }) };
  const search = await cardHandlers.search_cards({ cards }, { query: "archivescopeprobe" });
  expect((search.structuredContent as { results: { id: string }[] }).results.map((row) => row.id)).toEqual(["folderarchived"]);
  const list = await cardHandlers.list_cards({ cards }, { query: "archivescopeprobe" });
  expect((list.structuredContent as { cards: { id: string }[] }).cards.map((row) => row.id)).toEqual(["folderarchived"]);
});

it.each([
  { kind: "AND", prefix: "and", terms: "alpha bravo charlie delta echo foxtrot golf hotel india", missing: "", suffix: "india" },
  { kind: "OR", prefix: "or", terms: "kilo lima mike november oscar papa quebec romeo sierra", missing: " tango", suffix: "sierra" },
])("keeps the ninth token through $kind callers", async ({ prefix, terms, missing, suffix }) => {
  const eight = prefix + "-eight";
  const nine = prefix + "-nine";
  await db.sql`INSERT INTO cards(id,folder_id,title,request,position_key,status) VALUES
    (${eight},'visible','Eight',${terms.slice(0, -(suffix.length + 1))},${eight},'todo'),
    (${nine},'visible','Nine',${terms},${nine},'todo')`;
  const q = terms + missing;
  const expected = (missing ? [nine, eight] : [nine]).map((id) => expect.objectContaining({ id }));
  const cards = cardOptions();
  expect((await cardHandlers.search_cards({ cards }, { query: q })).structuredContent)
    .toMatchObject({ results: expected });
  expect((await cardHandlers.list_cards({ cards }, { query: q })).structuredContent)
    .toMatchObject({ cards: expected });
  expect((await searchMcpTeam(q)).structuredContent).toMatchObject({ results: expected });
  const recall = await teamSearch(teamOptions(), searchAccess, false, q, 10, new AbortController().signal,
    Date.now() + 5000, async () => ({ reason: "shared_run" }), "fixture", q.split(" "));
  expect(recall.results.filter((result) => result.kind === "card")).toEqual(expected);
});

it("has no broad GIN match for punctuation with no terms", async () => {
  expect((await repo.searchCards(query("!!!", { matchMode: "indexed" }))).rows).toEqual([]);
});

it("applies priorities over two independently overflowing tiers in both modes", async () => {
  const insert = async (prefix: string, term: string) => {
    await db.sql`INSERT INTO cards(id,folder_id,title,request,position_key,status,updated_at)
      SELECT ${prefix} || i,'visible','Overflow',${term},${prefix} || i,'todo',now()
      FROM generate_series(1,251) AS i`;
  };
    await insert("core", "coreoverflow");
    await insert("discussion", "");
    await db.sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body)
      SELECT 'c' || id,id,'agent','comment','discussionoverflow' FROM cards WHERE id LIKE 'discussion%'`;
    await db.sql`INSERT INTO cards(id,folder_id,title,items,position_key,status,updated_at) VALUES
      ('itemWinner','visible','Winner','[{"title":"coreoverflow"}]','itemWinner','todo','2020-01-01'),
      ('questionWinner','visible','Winner','[]','questionWinner','todo','2020-01-01'),
      ('noteWinner','visible','Winner','[]','noteWinner','todo','2020-01-01')`;
    await db.sql`INSERT INTO card_questions(id,card_id,text) VALUES ('questionWinner','questionWinner','discussionoverflow')`;
    await db.sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body) VALUES ('noteWinner','noteWinner','agent','note','discussionoverflow')`;
  for (const matchMode of ["indexed", "substring"] as const) {
  const core = await repo.searchCards(query("coreoverflow", { matchMode }));
  expect(core.rows[0]).toMatchObject({ id: "itemWinner", match_source: "items" });
  expect(core.truncated).toBe(true);
  const discussion = await repo.searchCards(query("discussionoverflow", { matchMode }));
  expect(discussion.rows.slice(0, 2).map((row) => row.id)).toEqual(["questionWinner", "noteWinner"]);
  expect(discussion.truncated).toBe(true);
  }
});

it("scopes archive bypass and AND / truncation to readable folders", async () => {
  await db.sql`INSERT INTO cards(id,number,folder_id,title,request,position_key,status,archived) VALUES
    ('exact',999,'archived','Target','oracle','exact','todo',true),
    ('reference',998,'visible','Reference #999','oracle','reference','todo',false)`;
  const panel = { matchMode: "indexed", archiveScope: "card_and_folder", allowPureNumberArchiveBypass: true } as const;
  expect((await repo.searchCards(query("#999", panel))).rows[0]).toMatchObject({ id: "exact", exact_number_pin: true, archived: true });
  expect((await repo.searchCards(query("#999", { ...panel, includeArchived: false }))).rows.map((row) => row.id)).toEqual(["reference"]);
  expect((await repo.searchCards(query("oracle", panel))).rows.map((row) => row.id)).toEqual(["reference"]);
  expect((await repo.searchCards(query("oracle", { ...panel, includeArchived: true }))).rows).toHaveLength(2);
  const scoped = query("oracle shield", { ...panel, limit: 1 });
  const before = await repo.searchCards(scoped);
  await db.sql`INSERT INTO cards(id,folder_id,title,request,position_key,status) VALUES
    ('hiddenAnd','hidden','Hidden','oracle shield','x','todo')`;
  expect(await repo.searchCards(scoped)).toEqual(before);
  await expect(repo.searchCards({ ...scoped, folderId: "hidden" })).rejects.toMatchObject({ statusCode: 403 });
});

it("searches outcome and question text without matching JSON keys", async () => {
  await db.sql`UPDATE cards SET outcome='outcomeunique',items='[{"state":"done","title":"actualitem"}]' WHERE id='oauth'`;
  await db.sql`INSERT INTO card_questions(id,card_id,text,title,answer)
    VALUES ('answer','oauth','questiontext','questiontitle','answerunique')`;
  for (const matchMode of ["indexed", "substring"] as const) {
    expect((await repo.searchCards(query("outcomeunique", { matchMode }))).rows[0]?.match_source).toBe("outcome");
    expect((await repo.searchCards(query("answerunique", { matchMode }))).rows[0]?.match_source).toBe("questions");
    expect((await repo.searchCards(query("state", { matchMode }))).rows).toEqual([]);
  }
});

it("uses all six migration indexes in the actual indexed repository query", async () => {
  await db.sql`INSERT INTO folders(id,name) VALUES ('planfolder','Plan folder')`;
  await db.sql`INSERT INTO cards(id,number,folder_id,title,position_key,status,archived)
    SELECT 'plan' || i, 20000 + i,'planfolder','Plan','plan' || i,'todo',i > 1 FROM generate_series(1,1000) AS i`;
  await db.sql`ANALYZE cards`;
  const adapter = createFolderContentSqlAdapter(db.sql as unknown as LivePostgresSql);
  const plans: string[] = [];
  const instrumented = Object.assign(adapter, {
    begin: <T>(run: (sql: RepositorySql) => Promise<T>) => db.sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      const sql = async (parts: TemplateStringsArray, ...values: never[]) => {
        if (parts[0]?.includes("WITH search_terms")) {
          const explain = ["EXPLAIN (COSTS OFF) " + parts[0], ...parts.slice(1)];
          const plan = await tx<{ "QUERY PLAN": string }[]>(Object.assign(explain, { raw: explain }), ...values);
          plans.push(plan.map((row) => row["QUERY PLAN"]).join("\n"));
          return [];
        }
        return tx(parts, ...values);
      };
      return run(sql as unknown as RepositorySql);
    }) as Promise<T>,
  }) satisfies SqlClient;
  const reader = new CardMcpReadRepository(instrumented);
  await reader.searchCards(query("rareindexneedle", { matchMode: "indexed", includeArchived: true, allowedFolderIds: null }));
  await reader.searchCards(query("coreoverflow", {
    matchMode: "indexed", folderId: "planfolder", includeArchived: false, allowedFolderIds: ["planfolder"],
  }));
  expect(plans).toHaveLength(2);
  for (const index of [
    "idx_cards_title_terms", "idx_cards_body_terms", "idx_card_comments_body_terms",
    "idx_card_reports_body_terms", "idx_card_questions_body_terms", "idx_cards_folder_updated",
  ]) {
    expect(plans.join("\n"), index).toContain(index);
  }
});

it("applies HTTP authentication, folder access, archive filters, audit, and timeout", async () => {
  const app = Fastify();
  const auditEvents: { action: string; itemIds?: string[] }[] = [];
  const record = (entry: { action: string; itemIds?: string[] }) => { auditEvents.push(entry); };
  const audit = {
    recordSearch: record, recordRefusal: record,
    success: async () => {}, refusal: async () => {}, close: async () => {},
  };
  registerProductionAuthGuard(app, {
    resolveTokenAccess: (request) => request.headers.person ? { ok: true } : { ok: false, detail: "Sign in required" },
    audit,
  });
  registerBoardHttpAudit(app, audit);
  registerCardRoutes(app, {
    nodeCredentials: null, cardServiceProvider: async () => cardService,
    provider: {
      listFolders: () => [{ id: "visible" }, { id: "hidden" }],
      listSessionAssignments: () => ({}),
    },
    accessProvider: {
      resolveAccess: () => ({ restricted: true, allowedFolderIds: ["visible"] }),
    },
  });
  registerTeamSearch(app, {
    ...teamOptions(),
    person: async () => ({ id: "person", isAdmin: false }),
    access: () => searchAccess,
  });
  const get = (path: string) => app.inject({ url: path, headers: { person: "member" } });
  try {
    await db.sql`INSERT INTO cards(id,folder_id,title,position_key,status,archived,number,now) VALUES
      ('nullable-hit','visible','Nullablefixture','nullable-hit','done',true,NULL,
        '{"text":"Archived card","turn":"agent","ask":null}'::jsonb),
      ('title-snippet','visible','Titlefixture match','title-snippet','todo',false,12001,NULL)`;
    expect((await get("/api/cards/search?q=nullablefixture&includeArchived=true")).json()).toMatchObject({
      results: [{ id: "nullable-hit", number: null, now: { ask: null } }],
    });
    expect((await get("/api/cards/search?q=titlefixture")).json()).toMatchObject({
      results: [{ id: "title-snippet", now: null, matchSource: "title", snippet: "Titlefixture match" }],
    });
    expect((await cardHandlers.search_cards({ cards: cardOptions() }, { query: "titlefixture" })).structuredContent)
      .toMatchObject({ results: [{ id: "title-snippet", matchSource: "title", snippet: "Titlefixture match" }] });
    expect((await app.inject("/api/cards/search?q=oracle")).statusCode).toBe(401);
    expect((await get("/api/cards/search?q=oracle&folderId=hidden")).statusCode).toBe(403);
    expect((await get("/api/cards/search?q=oracle&limit=51")).statusCode).toBe(400);
    expect((await get("/api/cards/search?q=%20")).statusCode).toBe(400);
    expect((await get("/api/cards/search?q=oracle&status=unknown")).statusCode).toBe(400);
    expect((await get("/api/cards/search?q=oracle")).json().results.map((row: { id: string }) => row.id)).toEqual(["reference"]);
    expect((await get("/api/cards/search?q=%23999")).json().results[0]).toMatchObject({
      id: "exact", folderName: "Archived", exactNumberPin: true, archived: true, matchSource: "number",
    });
    expect((await get("/api/cards/search?q=%23999&includeArchived=false")).json().results[0].id).toBe("reference");
    expect((await get("/api/cards/search?q=oracle&includeArchived=true&folderId=archived")).json().results[0].id).toBe("exact");
    expect((await get("/api/cards/search?q=oracle%20shield&limit=1")).json()).toMatchObject({
      results: [{ id: "reference" }], truncated: false,
    });
    expect(auditEvents).toContainEqual(expect.objectContaining({ action: "card.search", itemIds: ["reference"] }));
    await db.sql`INSERT INTO cards(id,folder_id,title,request,position_key,status) VALUES
      ('filter-active','visible','Active','lifecyclefilter','filter-active','todo'),
      ('filter-done','visible','Done','lifecyclefilter','filter-done','done'),
      ('filter-cancelled','visible','Cancelled','lifecyclefilter','filter-cancelled','cancelled')`;
    expect((await get("/api/cards/search?q=lifecyclefilter&status=done,cancelled")).json().results)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: "filter-done" }), expect.objectContaining({ id: "filter-cancelled" })]));
    expect((await get("/api/cards/search?q=lifecyclefilter&includeClosed=false")).json().results)
      .toMatchObject([{ id: "filter-active" }]);
    expect((await get("/api/cards/search?q=lifecyclefilter")).json().results[0].id).toBe("filter-active");
    const pure = (await get("/api/team-search?q=%23999")).json();
    expect(pure.results[0]).toMatchObject({
      id: "exact", folder_name: "Archived", archived: true, match_source: "number", exact_number_pin: true,
    });
    const mixed = (await get("/api/team-search?q=%23999%20oracle")).json();
    expect(mixed.results.filter((row: { kind: string }) => row.kind === "card")).toMatchObject([
      { id: "reference", exact_number_pin: false },
    ]);
    const pin = pure.results[0];
    const atom = { id: "atom", kind: "atom" as const, folder_id: null, title: "Atom", excerpt: "", updated_at: null };
    expect(merge([[atom], [pin]], 2)[0]?.id).toBe("exact");
    expect(merge([[atom], [mixed.results.find((row: { kind: string }) => row.kind === "card")]], 2)[0]?.id).toBe("atom");
    expect((await searchMcpTeam("#999")).structuredContent).toMatchObject({ results: [{ id: "reference", exact_number_pin: false }] });
    await db.sql.begin(async (tx) => {
      await tx`LOCK TABLE cards IN ACCESS EXCLUSIVE MODE`;
      expect((await get("/api/cards/search?q=oracle")).statusCode).toBe(504);
    });
  } finally {
    await app.close();
  }
}, 25000);

it("runs persistent recall without the archived number bypass", async () => {
  const factory = createLiveSearchDbConnectionFactory({ databaseUrl: db.url });
  const service = createPersistentContextService({
    teamSearch: teamOptions(),
    candidates: {
      storyReads: new SessionStoryReadRepository(db.sql, factory),
      readSessionAndBoundedCandidates: async () => ({
        sessionIsPersistent: true, inputEventId: 1, allowedFolderIds: searchAccess.allowedFolderIds,
        turnSummaries: [], cards: [], recentCompletedSessions: [],
      }),
    },
    typesafeApiKey: "test",
    logNullReason: () => {},
    logMissingInput: () => {},
    fetchImpl: async (_, init) => {
      const keys = Object.keys(JSON.parse(String(init?.body)).questions);
      return Response.json({ answers: Object.fromEntries(keys.map((key) => [key, { score: 3 }])) });
    },
  });
  const { observation } = await service.evaluatePersistentCandidates({
    sessionId: "fixture", inputId: "input", request: "#999",
    signal: new AbortController().signal, deadlineAt: Date.now() + 5000,
  });
  expect(observation?.selected.filter((hit) => hit.kind === "card")).toMatchObject([{ card_id: "reference" }]);
});

it("keeps compatibility characters in legacy matching and snippets", async () => {
  const examples = ["完了（確認）", "请检查：搜索功能？", "Loading…", "手順①", "㈜회사", "～まで", "검색".normalize("NFD")];
  const app = Fastify();
  registerTeamSearch(app, {
    ...teamOptions(), person: async () => ({ id: "person", isAdmin: false }), access: () => searchAccess,
  });
  try {
    for (const [index, term] of examples.entries()) {
      const id = "compat-" + index;
      await db.sql`INSERT INTO cards(id,folder_id,title,request,position_key,status)
        VALUES (${id},'visible','Compatibility',${"prefix ".repeat(40) + term},${id},'todo')`;
      const cards = cardOptions();
      expect((await cardHandlers.search_cards({ cards }, { query: term })).structuredContent)
        .toMatchObject({ results: [{ id, snippet: expect.stringContaining(term) }] });
      expect((await cardHandlers.list_cards({ cards }, { query: term })).structuredContent)
        .toMatchObject({ cards: [{ id, snippet: expect.stringContaining(term) }] });
      expect((await searchMcpTeam(term)).structuredContent).toMatchObject({ results: [{ id }] });
      const http = await app.inject("/api/team-search?" + new URLSearchParams({ q: term }));
      expect(http.statusCode).toBe(200);
      expect(http.json()).toMatchObject({ results: [{ id }] });
      expect((await repo.searchCards(query(term, { matchMode: "indexed" }))).rows[0]?.id).toBe(id);
    }
    const canonical = await app.inject("/api/team-search?" + new URLSearchParams({ q: "Loading..." }));
    expect(canonical.json()).toMatchObject({ results: [{ id: "compat-2", excerpt: expect.stringContaining("Loading…") }] });
  } finally {
    await app.close();
  }
});

it("ranks one and two common indexed words in a 4,000-card board without timing out", async () => {
  await db.sql`INSERT INTO folders(id,name) VALUES ('common-words','Common words')`;
  await db.sql`INSERT INTO cards(id,number,folder_id,title,request,brief,items,position_key,status)
    SELECT 'common-' || i, 30000 + i, 'common-words', 'Card title ' || i,
      'boardcommon 카드 follow-up 사용자 ' || CASE WHEN i % 2 = 0 THEN 'boardhalf 검색 ' ELSE '' END ||
        (SELECT string_agg(substr(md5((i * 1000 + k)::text), 1, 6), ' ') FROM generate_series(1,430) k),
      (SELECT string_agg(substr(md5((i * 7000 + k)::text), 1, 6), ' ') FROM generate_series(1,285) k),
      jsonb_build_array(jsonb_build_object('title', 'Checklist ' || i)),
      'common-' || i, 'todo'
    FROM generate_series(1,4000) AS i`;
  await db.sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body)
    SELECT 'common-comment-' || i,'common-' || (1 + i % 4000),'agent','comment',
      'unrelated discussion for card ' || i
    FROM generate_series(1,20000) AS i`;
  await db.sql`UPDATE cards SET items='[{"title":"boardcommon boardhalf 카드 검색 follow-up 사용자"}]' WHERE id='common-2'`;
  await db.sql`ANALYZE cards`;
  await db.sql`ANALYZE card_comments`;
  const app = Fastify();
  registerCardRoutes(app, {
    ...cardOptions(), nodeCredentials: null,
    accessProvider: { resolveAccess: () => ({ restricted: true, allowedFolderIds: ["common-words"] }) },
  });
  try {
    for (const term of ["boardcommon", "boardcommon boardhalf", "카드", "카드 검색", "사용자", "follow-up", "follow-up 카드"]) {
      const start = performance.now();
      const response = await app.inject("/api/cards/search?" + new URLSearchParams({ q: term, folderId: "common-words", limit: "10" }));
      const elapsed = Math.round(performance.now() - start);
      console.info("Common-word query", term, elapsed, "ms");
      expect(response.statusCode).toBe(200);
      expect(elapsed).toBeLessThan(3500);
      expect(response.json()).toMatchObject({
        results: [expect.objectContaining({ id: "common-2", matchSource: "items" }), ...Array(9).fill(expect.any(Object))],
        truncated: true,
      });
    }
  } finally {
    await app.close();
  }
}, 120000);

it.each([
  { term: "boundaryword", cases: ["boundaryword", "prboundaryword", "boundarywords", "確認boundaryword済",
    "before…boundaryword", "before_boundaryword", "ｂｏｕｎｄａｒｙｗｏｒｄ", "éboundaryword", "boundarywordé"] },
  { term: "카드", cases: ["카드", "작업카드정보", "카 드", "카드".normalize("NFD"), "카", "드", "카 🙂 드"] },
  { term: "카", cases: ["카", "카드", "작업카", "카ABC드", "카".normalize("NFD"), "ABC카드", "카•드"] },
  { term: "カ", cases: ["カ", "カナ", "ナカ", "カ・ナ", "カ゠ナ", "ｶ･ﾅ", "LatinカLatin"] },
  { term: "사용자", cases: ["사용자", "사용자명", "사용 용자", "사용", "용자", "사 용 자"] },
  { term: "카드 검색", cases: ["카드 검색", "카드검색", "카드서랍", "전체검색", "카 드 검 색", "카드_검색"] },
  { term: "follow-up", cases: ["follow-up", "Ｆｏｌｌｏｗ‑Ｕｐ", "up then follow", "follow_up", "followed-up",
    "follow only", "up only", "followup", "先follow後up期"] },
  { term: "follow-up 카드", cases: ["follow-up 카드", "follow up 카드", "follow 카드", "follow-up 카 드", "up 카드"] },
  { term: "café", cases: ["café", "cafe", "café".normalize("NFD"), "précafé", "이café곳", "café́"] },
])("matches indexed field priorities for $term against text_search_terms", async ({ term, cases }) => {
  const folder = "word-boundaries-" + term;
  await db.sql`INSERT INTO folders(id,name) VALUES (${folder},${folder})`;
  for (const [i, request] of cases.entries()) {
    const id = folder + "-" + i;
    await db.sql`INSERT INTO cards(id,folder_id,title,request,brief,position_key,status)
      VALUES (${id},${folder},'Boundary',${request},${term},${id},'todo')`;
  }
  const tokens = term.split(" ");
  const oracle = await db.sql<{ id: string; source: string }[]>`
    SELECT id, CASE WHEN EXISTS (
      SELECT 1 FROM unnest(${tokens}::text[]) AS input(token)
      WHERE text_search_terms(request) @> text_search_terms(token)
    ) THEN 'request' ELSE 'brief' END AS source
    FROM cards WHERE folder_id=${folder} ORDER BY id`;
  const result = await repo.searchCards(query(term, {
    matchMode: "indexed", folderId: folder, allowedFolderIds: [folder],
  }));
  expect(result.rows.map((row) => ({ id: row.id, source: row.match_source }))
    .sort((a, b) => a.id.localeCompare(b.id))).toEqual(oracle);
});

it("requires all indexed terms in the same field for a single search token", async () => {
  await db.sql`INSERT INTO folders(id,name) VALUES ('separate-terms','Separate terms')`;
  await db.sql`INSERT INTO cards(id,folder_id,title,request,brief,position_key,status) VALUES
    ('split-terms','separate-terms','Boundary','follow','up','split-terms','todo'),
    ('joined-terms','separate-terms','Boundary','follow',${'background '.repeat(30) + 'up and follow'},'joined-terms','todo')`;
  const result = await repo.searchCards(query("follow-up", {
    matchMode: "indexed", folderId: "separate-terms", allowedFolderIds: ["separate-terms"],
  }));
  expect(result.rows.map(({ id, match_source }) => ({ id, match_source })))
    .toEqual([{ id: "joined-terms", match_source: "brief" }]);
  const search = await cardService.mcpRead.searchCards(
    { query: "follow-up", folder_id: "separate-terms" }, ["separate-terms"], { matchMode: "indexed" },
  );
  expect(search.results).toMatchObject([{ id: "joined-terms", snippet: expect.stringContaining("up and follow") }]);
});

it.each([
  ["push", "푸시-알림", "푸시를 보내면 알림이 온다"],
  ["api", "API검색", "API 그리고 검색 기능"],
  ["japanese", "検索-結果", "結果を検索する"],
])("finds a late indexed snippet for %s", async (fixture, term, match) => {
  const id = "snippet-" + fixture;
  await db.sql`INSERT INTO cards(id,folder_id,title,request,position_key,status) VALUES
    (${id},'visible','Snippet fixture',${"background ".repeat(30) + match},${id},'todo')`;
  const search = await cardService.mcpRead.searchCards({ query: term }, ["visible"], { matchMode: "indexed" });
  expect(search.results).toContainEqual(expect.objectContaining({ id, snippet: expect.stringContaining(match) }));
});

it("honors an expired deadline when listCards delegates to search", async () => {
  await expect(cardService.mcpRead.listCards({ query: "fixture" }, ["visible"], { deadlineAt: Date.now() - 1 }))
    .rejects.toMatchObject({ code: "57014" });
});

it.each([2, 20])("uses five statements for %i matching cards in both modes", async n => {
  const term = "querybudget" + n;
  await db.sql`INSERT INTO cards(id,folder_id,title,position_key,status)
    SELECT ${term} || '-' || i, 'visible', ${term}, 'x', 'todo' FROM generate_series(1,${n}::int) i`;
  const measure = withQueryBudget(db.sql, { maxQueries: 5 });
  for (const matchMode of ["indexed", "substring"] as const) {
    const previous = db.sql.options.debug;
    let count = 0;
    db.sql.options.debug = () => { count++; };
    try {
      const result = await measure(() => repo.searchCards(query(term, { matchMode, limit: 20 })));
      expect(result.rows).toHaveLength(n);
      expect(count).toBe(5);
    } finally {
      db.sql.options.debug = previous;
    }
  }
});
