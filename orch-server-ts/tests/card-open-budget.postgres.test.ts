import { it, expect, onTestFinished } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { withQueryBudget } from "./helpers/with_query_budget.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";
import { CARD_MCP_READ_KINDS } from "../src/cards/control_plane/card_mcp_read_repository.js";
import { CardRepositoryRead } from "../src/cards/control_plane/card_repository_read.js";
import { projectCardRouteBody, readCardRouteBody, type CardRouteBodyOptions } from "../src/cards/card_route_body.js";

const person = { actorKind: "user" as const, actorUserId: "person", actorSessionId: null };

async function fixture() {
  const db = await openIsolatedPostgres();
  onTestFinished(() => db.cleanup());
  const { sql } = db;
  const client = createFolderContentSqlAdapter(sql as never);
  const web = new CardControlPlaneService(client, { appendEventTx: async () => { throw new Error("unexpected event"); } });
  const repo = new CardRepositoryRead(client);
  const mcp = new CardMcpReadService(client, [], () => []);
  const options = {
    provider: { listFolders: () => [{ id: "f" }] },
    cardServiceProvider: async () => web,
  } as unknown as CardRouteBodyOptions;
  await sql`INSERT INTO folders(id,name) VALUES ('f','Folder')`;
  await sql`INSERT INTO cards(id,folder_id,position_key,title) VALUES ('c','f','a','Card')`;
  // Counting starts after folder access resolution and (for MCP) card-number lookup.
  const route = (allowedFolderIds: string[], reports = false) => readCardRouteBody(options, "c",
    () => ({ restricted: true, allowedFolderIds }), reports, person);
  return { sql, web, repo, mcp, route };
}

it.each([2,20])("opens web and MCP cards with %i records within two statements", async n => {
  const { sql, web, repo, mcp, route } = await fixture();
  await sql`UPDATE cards SET attachment_refs='[{"attachment_id":"missing"}]', items=(
    SELECT jsonb_agg(jsonb_build_object('id',i,'title','Item','state','todo','confirmed',NULL,
      'evidence','[{"type":"image","attachment_id":"missing"}]'::jsonb))
    FROM generate_series(1,${n}::int) i) WHERE id='c'`;
  await sql`INSERT INTO sessions(session_id,card_id,folder_id,node_id,agent_id,status)
    SELECT 's'||i,'c','f','node','agent','running' FROM generate_series(1,${n}::int) i`;
  await sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body)
    SELECT k||i,'c','agent',k,'body' FROM generate_series(1,${n}::int) i CROSS JOIN unnest(ARRAY['note','comment']) k`;
  const measure = withQueryBudget(sql,{ maxQueries: 2 });
  async function explain<T>(path: string, work: () => Promise<T>) {
    const statements: { query: string; params: Parameters<typeof sql.unsafe>[1] }[] = [];
    const debug = sql.options.debug;
    sql.options.debug = (_,query,params) => statements.push({query,params});
    let result: T;
    try {
      result = await measure(work);
    } finally {
      sql.options.debug = debug;
    }
    for (const {query,params} of statements) {
      const [row] = await sql.unsafe("EXPLAIN (ANALYZE, FORMAT JSON) " + query,params);
      const plan = row!["QUERY PLAN"][0];
      expect(plan.Plan["Actual Rows"]).toBe(1);
      console.log(path, n, plan.Plan["Node Type"], plan["Execution Time"], "ms");
    }
    return result;
  }
  const detail = await measure(() => web.getCard("c",["f"]));
  expect(detail!.card.items).toHaveLength(n);
  expect(detail!.sessions).toEqual(await repo.listSessions("c"));
  expect(detail!.comments).toEqual(await repo.listComments("c"));
  expect(detail!.notes).toEqual(await repo.listAllCardNotes("c"));
  const body = await explain("web",() => route(["f"]));
  expect(body).toEqual(projectCardRouteBody(detail!,false,
    await web.detachSummary(detail!.card),await web.allowedTransitions(detail!.card,person)));
  expect(body).toHaveProperty("detachAgents.attached",n);
  expect(body).toHaveProperty("allowedTransitions");
  const result = await explain("MCP",() => mcp.getCard("c",{ include: [...CARD_MCP_READ_KINDS] },["f"]));
  for (const section of ["notes","comments","sessions"])
    expect(result).toHaveProperty("sections."+section+".items.length",n);
  expect(result.allowedTransitions).toEqual(await web.allowedTransitions(detail!.card,{actorKind:"agent",actorSessionId:null}));
  const unchanged = await withQueryBudget(sql,{ maxQueries: 1 })(() =>
    mcp.getCard("c",{ since:result.changeToken,include:["notes"] },["f"]));
  expect(unchanged).toEqual({ id:"c", unchanged:true, changeToken:result.changeToken });
},60000);

it("keeps archived empty arrays, report-only reads, and checks access again before returning data", async () => {
  const { sql, web, mcp, route } = await fixture();
  await sql`UPDATE cards SET archived=true WHERE id='c'`;
  expect(await route(["f"])).toMatchObject({
    card:{ archived:true, items:[], links:{ incoming:[], outgoing:[] } }, reports:[], comments:[], questions:[],
    notes:[], sessions:[], descendantSessions:[], detachedSessions:[], nowHistory:[], statusHistory:[],
  });
  expect(await route(["f"],true)).toEqual({ reports:[] });
  const result = await mcp.getCard("c",{include:["notes"]},["f"]);
  expect(result).toMatchObject({card:{archived:true},questions:{items:[]},sections:{notes:{items:[]}}});
  await expect(route([])).rejects.toMatchObject({statusCode:403});
  await expect(mcp.getCard("c",{since:result.changeToken},[])).rejects.toMatchObject({statusCode:403});
  expect(await web.getCard("missing")).toBeNull();
},60000);
