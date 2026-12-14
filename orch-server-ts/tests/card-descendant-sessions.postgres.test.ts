import Fastify from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import { createCardAssigneeAgentEnricher } from "../src/cards/card_assignee_agent.js";
import { CardRepositoryRead } from "../src/cards/control_plane/card_repository_read.js";
import type { SqlClient } from "../src/cards/control_plane/card_types.js";

let h: PagePostgresHarness;
beforeAll(async () => {
  h = await createPagePostgresHarness({ currentSchema: true });
  await h.sql`INSERT INTO folders(id,name) VALUES ('f','F')`;
  await h.sql`INSERT INTO cards(id,folder_id,title,request,position_key) VALUES ('a','f','A','','a'),('b','f','B','','b')`;
  await h.sql`INSERT INTO sessions(session_id,card_id,caller_session_id,status,created_at) VALUES
    ('root','a','grandchild','running','2026-01-01'),('member','a','root','running','2026-01-02'),
    ('child',NULL,'member','running','2026-01-03'),('grandchild',NULL,'child','running','2026-01-04'),
    ('other','b','member','running','2026-01-05'),('other-child',NULL,'other','running','2026-01-06'),
    ('other-assignee',NULL,'member','running','2026-01-07'),('other-assignee-child',NULL,'other-assignee','running','2026-01-08')`;
  await h.sql`UPDATE cards SET assignee_session_id='other-assignee' WHERE id='b'`;
  await h.sql`UPDATE cards SET assignee_kind='session',assignee_session_id='root' WHERE id='a'`;
}, 60_000);
afterAll(async () => { await h?.cleanup(); });

it("returns descendants separately, stops at other cards and terminates cycles", async () => {
  const service = new CardControlPlaneService(createFolderContentSqlAdapter(h.liveSql), { appendEventTx: async () => 1 });
  const app = Fastify();
  registerCardRoutes(app, {
    nodeCredentials: null,
    provider: { listFolders: () => [{ id: "f" }], listSessionAssignments: () => ({}) },
    accessProvider: { resolveAccess: () => ({ restricted: false }) },
    resolveDashboardUserId: () => "fixture", cardServiceProvider: async () => service,
    assigneeAgentEnricher: createCardAssigneeAgentEnricher({
      loadSessions: async ids => ids.map(session_id => ({ session_id })),
      serializeSessions: rows => rows.map(() => ({ agentName: "이름", agentPortraitUrl: "/portrait", modelPreset: "preset" })),
    }),
  });
  try {
    const response = await app.inject("/api/cards/a");
    expect(response.statusCode).toBe(200);
    const detail = response.json();
    expect(detail.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(["root", "member"]);
    expect(detail.descendantSessions.map((s: { sessionId: string; callerSessionId: string }) => [s.sessionId, s.callerSessionId])).toEqual([["child", "member"], ["grandchild", "child"]]);
    expect(detail.descendantSessions[0]).toMatchObject({ cardId: null, agentName: "이름", agentPortraitUrl: "/portrait", modelPreset: "preset" });
    const descendant = await app.inject("/api/cards/a/messages?sessionId=grandchild");
    expect(descendant.statusCode).toBe(200);
    expect(descendant.json()).toMatchObject({ sessionId: "grandchild" });
    const unrelated = await app.inject("/api/cards/a/messages?sessionId=other-child");
    expect(unrelated.statusCode).toBe(422);
  } finally { await app.close(); }
});

it("includes an unlinked assignee and its descendants in card detail", async () => {
  await h.sql`INSERT INTO cards(id,folder_id,title,request,position_key) VALUES ('c','f','C','','c')`;
  await h.sql`INSERT INTO sessions(session_id,card_id,caller_session_id,status,created_at) VALUES
    ('assignee',NULL,NULL,'running','2026-02-01'),('assignee-child',NULL,'assignee','running','2026-02-02'),
    ('assignee-grandchild',NULL,'assignee-child','running','2026-02-03')`;
  await h.sql`UPDATE cards SET assignee_kind='session',assignee_session_id='assignee' WHERE id='c'`;
  const service = new CardControlPlaneService(createFolderContentSqlAdapter(h.liveSql), { appendEventTx: async () => 1 });
  const app = Fastify();
  registerCardRoutes(app, {
    nodeCredentials: null,
    provider: { listFolders: () => [{ id: "f" }], listSessionAssignments: () => ({}) },
    accessProvider: { resolveAccess: () => ({ restricted: false }) },
    resolveDashboardUserId: () => "fixture", cardServiceProvider: async () => service,
    assigneeAgentEnricher: createCardAssigneeAgentEnricher({
      loadSessions: async ids => ids.map(session_id => ({ session_id })),
      serializeSessions: rows => rows.map(() => ({
        agentName: "이름", modelPreset: "preset", modelLabel: "모델",
        lastActivity: { kind: "text", text: "작업 중", at: "2026-02-01T00:00:00.000Z" },
      })),
    }),
  });
  try {
    const response = await app.inject("/api/cards/c");
    expect(response.statusCode).toBe(200);
    const detail = response.json();
    expect(detail.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(["assignee"]);
    expect(detail.sessions[0]).toMatchObject({
      cardId: null, agentName: "이름", modelPreset: "preset", modelLabel: "모델",
      lastActivity: { kind: "text", text: "작업 중", at: "2026-02-01T00:00:00.000Z" },
    });
    expect(detail.descendantSessions.map((s: { sessionId: string; callerSessionId: string }) => [s.sessionId, s.callerSessionId]))
      .toEqual([["assignee-child", "assignee"], ["assignee-grandchild", "assignee-child"]]);
  } finally { await app.close(); }
});

it("returns the same linked and descendant sessions as the unindexed definition", async () => {
  await h.sql`INSERT INTO cards(id,folder_id,title,request,position_key) VALUES
    ('eq-a','f','A','','e1'),('eq-b','f','B','','e2'),('eq-c','f','C','','e3'),('eq-d','f','D','','e4')`;
  await h.sql`INSERT INTO sessions(session_id,card_id,caller_session_id,status,created_at) VALUES
    ('eq-elsewhere','eq-b',NULL,'running','2026-03-02'),('eq-member','eq-a',NULL,'running','2026-03-02'),
    ('eq-elsewhere-child',NULL,'eq-elsewhere','running','2026-03-03'),('eq-member-child',NULL,'eq-member','running','2026-03-03'),
    ('eq-self','eq-c','eq-self-child','running','2026-03-04'),('eq-self-child',NULL,'eq-self','running','2026-03-05')`;
  await h.sql`UPDATE cards SET assignee_kind='session',assignee_session_id='eq-elsewhere' WHERE id='eq-a'`;
  await h.sql`UPDATE cards SET assignee_kind='session',assignee_session_id='eq-self' WHERE id='eq-c'`;
  const repo = new CardRepositoryRead(createFolderContentSqlAdapter(h.liveSql));
  for (const cardId of ["a", "b", "c", "eq-a", "eq-b", "eq-c", "eq-d", "missing"]) {
    const linked = await h.sql`SELECT s.session_id,s.card_id,s.display_name,s.node_id,s.agent_id,s.status,s.created_at,s.caller_session_id,s.updated_at
      FROM sessions s JOIN cards c ON c.id=${cardId}
      WHERE s.card_id=c.id OR (c.assignee_kind='session' AND c.assignee_session_id=s.session_id)
      ORDER BY s.created_at,s.session_id`;
    const descendants = await h.sql`WITH RECURSIVE tree AS (
      SELECT s.session_id, 0 AS depth, ARRAY[s.session_id] AS visited
      FROM sessions s WHERE (s.card_id=${cardId} OR (s.card_id IS NULL AND EXISTS (
        SELECT 1 FROM cards c WHERE c.id=${cardId} AND c.assignee_kind='session' AND c.assignee_session_id=s.session_id
      )))
        AND NOT EXISTS (SELECT 1 FROM cards other WHERE other.assignee_session_id=s.session_id AND other.id<>${cardId})
      UNION ALL
      SELECT child.session_id, parent.depth + 1, parent.visited || child.session_id
      FROM tree parent JOIN sessions child ON child.caller_session_id=parent.session_id
      WHERE parent.depth < 64 AND NOT (child.session_id=ANY(parent.visited))
        AND (child.card_id IS NULL OR child.card_id=${cardId})
        AND NOT EXISTS (SELECT 1 FROM cards other WHERE other.assignee_session_id=child.session_id AND other.id<>${cardId})
    )
    SELECT DISTINCT s.session_id,s.card_id,s.display_name,s.node_id,s.agent_id,s.status,s.created_at,s.caller_session_id,s.updated_at
    FROM tree JOIN sessions s USING(session_id)
    WHERE s.card_id IS DISTINCT FROM ${cardId}
      AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.id=${cardId} AND c.assignee_kind='session' AND c.assignee_session_id=s.session_id)
    ORDER BY s.created_at,s.session_id`;
    expect(await repo.listSessions(cardId), cardId).toEqual([...linked]);
    expect(await repo.listDescendantSessions(cardId), cardId).toEqual([...descendants]);
    expect(await repo.getCardPrimarySession(cardId), cardId).toEqual(linked[0]
      ? { session_id: linked[0].session_id, node_id: linked[0].node_id } : null);
  }
  expect(await repo.getCardAccessMeta("eq-a")).toEqual({ created_by_user_id: (await h.sql`SELECT id FROM users WHERE is_admin`)[0]!.id, id: "eq-a", folder_id: "f", assignee_session_id: "eq-elsewhere", node_id: null });
  expect(await repo.getCardAccessMeta("missing")).toBeNull();
});

it("reaches card sessions through indexes without scanning the sessions table", async () => {
  await h.sql`INSERT INTO cards(id,folder_id,title,request,position_key)
    SELECT 'bulk-' || n,'f','bulk','',lpad(n::text,6,'0') FROM generate_series(1,2000) n`;
  await h.sql`INSERT INTO sessions(session_id,card_id,caller_session_id,status,created_at)
    SELECT 'bulk-' || n, 'bulk-' || (1 + n % 2000),
      CASE WHEN n > 2000 THEN 'bulk-' || (n - 2000) END, 'completed', '2026-04-01'
    FROM generate_series(1,40000) n`;
  await h.sql`UPDATE cards SET assignee_kind='session',assignee_session_id=id WHERE id LIKE 'bulk-%'`;
  await h.sql`ANALYZE sessions`;
  await h.sql`ANALYZE cards`;
  const plans: string[] = [];
  const explain = (async (strings: TemplateStringsArray, ...values: never[]) => {
    const parts = [`EXPLAIN ${strings[0]}`, ...strings.slice(1)];
    const rows = await h.sql(Object.assign(parts, { raw: parts }) as unknown as TemplateStringsArray, ...values);
    plans.push(rows.map(row => row["QUERY PLAN"]).join("\n"));
    return rows;
  }) as unknown as SqlClient;
  const repo = new CardRepositoryRead(explain);
  await repo.listSessions("bulk-7");
  await repo.listDescendantSessions("bulk-7");
  await repo.getCardPrimarySession("bulk-7");
  expect(plans).toHaveLength(3);
  for (const plan of plans) {
    expect(plan).not.toContain("Seq Scan on sessions");
    expect(plan).toContain("idx_sessions_card");
  }
}, 60_000);
