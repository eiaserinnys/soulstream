import Fastify from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import { createCardAssigneeAgentEnricher } from "../src/cards/card_assignee_agent.js";

let h: PagePostgresHarness;
beforeAll(async () => {
  h = await createPagePostgresHarness();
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
