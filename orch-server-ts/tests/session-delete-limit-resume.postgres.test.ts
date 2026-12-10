import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SessionDeletionRepository } from "../src/session/session_deletion_repository.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";

let h: PagePostgresHarness;
let repository: SessionDeletionRepository;

beforeAll(async () => {
  h = await createPagePostgresHarness();
  const schema = await readFile(new URL("../../packages/db-schema/sql/schema.sql", import.meta.url), "utf8");
  const sessionDelete = schema.match(/CREATE OR REPLACE FUNCTION session_delete\([\s\S]*?\n\$\$;/)?.[0];
  if (!sessionDelete) throw new Error("session_delete is missing from schema.sql");
  await h.sql.unsafe(sessionDelete);
  await h.sql`INSERT INTO folders(id, name) VALUES ('folder', '세션 삭제 시험')`;
  repository = new SessionDeletionRepository({ resolveSql: async () => h.liveSql, close: async () => {} });
}, 120_000);

afterAll(async () => { await h?.cleanup(); });

it("blocks a running card and clears its assignee when deleting its session", async () => {
  const sql = h.sql;
  await sql`INSERT INTO sessions(session_id, status) VALUES ('running-owner', 'interrupted')`;
  await sql`
    INSERT INTO cards(id, folder_id, position_key, title, assignee_kind, assignee_session_id, status, version)
    VALUES ('running-card', 'folder', 'a', '실행 카드', 'session', 'running-owner', 'running', 7)
  `;

  await repository.deleteSession({ sessionId: "running-owner" });

  expect(await sql`SELECT session_id FROM sessions WHERE session_id='running-owner'`).toHaveLength(0);
  const [card] = await sql`SELECT * FROM cards WHERE id='running-card'`;
  expect(card).toMatchObject({
    status: "blocked", blocked_kind: "no_report", assignee_kind: null, assignee_session_id: null, version: 8,
  });
  const operations = await sql`SELECT * FROM folder_operations WHERE target_id='running-card'`;
  expect(operations).toHaveLength(1);
  expect(operations[0]).toMatchObject({
    folder_id: "folder", target_kind: "card", operation_type: "update_card", actor_kind: "system",
    payload_json: {
      status: "blocked", blocked_kind: "no_report", assignee_kind: null, assignee_session_id: null,
      deleted_session_id: "running-owner",
    },
  });
});

it("keeps a review card in review and clears only its assignee", async () => {
  const sql = h.sql;
  await sql`INSERT INTO sessions(session_id, status) VALUES ('review-owner', 'interrupted')`;
  await sql`
    INSERT INTO cards(id, folder_id, position_key, title, assignee_kind, assignee_session_id, status, version)
    VALUES ('review-card', 'folder', 'b', '검수 카드', 'session', 'review-owner', 'review', 3)
  `;

  await repository.deleteSession({ sessionId: "review-owner" });

  const [card] = await sql`SELECT * FROM cards WHERE id='review-card'`;
  expect(card).toMatchObject({ status: "review", assignee_kind: null, assignee_session_id: null, version: 4 });
});

it("keeps a supervisor review card in place when its assignee is deleted", async () => {
  const sql = h.sql;
  await sql`INSERT INTO sessions(session_id, status) VALUES ('supervisor-review-owner', 'interrupted')`;
  await sql`
    INSERT INTO cards(id, folder_id, position_key, title, assignee_kind, assignee_session_id, status, version)
    VALUES ('supervisor-review-card', 'folder', 'ba', '감독 검수 카드', 'session', 'supervisor-review-owner', 'supervisor_review', 3)
  `;

  await repository.deleteSession({ sessionId: "supervisor-review-owner" });

  expect(await sql`SELECT session_id FROM sessions WHERE session_id='supervisor-review-owner'`).toHaveLength(0);
  const [card] = await sql`SELECT * FROM cards WHERE id='supervisor-review-card'`;
  expect(card).toMatchObject({ status: "supervisor_review", blocked_kind: null, assignee_kind: null, assignee_session_id: null, version: 4 });
});

it("releases a limit reservation and blocks the card without an assignee", async () => {
  const sql = h.sql;
  await sql`INSERT INTO sessions(session_id, status) VALUES ('reserved-owner', 'interrupted')`;
  await sql`
    INSERT INTO cards(id, folder_id, position_key, title, assignee_kind, assignee_session_id,
      status, blocked_kind, limit_resume_session_id, limit_resume_at, version)
    VALUES ('reserved-card', 'folder', 'c', '예약 카드', 'session', 'reserved-owner',
      'blocked', 'limit', 'reserved-owner', '2030-01-01T00:00:00Z', 4)
  `;

  await repository.deleteSession({ sessionId: "reserved-owner" });

  expect(await sql`SELECT session_id FROM sessions WHERE session_id='reserved-owner'`).toHaveLength(0);
  const [card] = await sql`SELECT * FROM cards WHERE id='reserved-card'`;
  expect(card).toMatchObject({
    assignee_kind: null, assignee_session_id: null, limit_resume_session_id: null, limit_resume_at: null,
    status: "blocked", blocked_kind: "no_report", version: 5,
    now: { text: "담당이 바뀌어 자동 재개 예약을 해제했습니다", turn: "agent", ask: null, sessionId: null, system: { code: "assignmentChanged" } },
  });
  expect(card!.now.updatedAt).toEqual(expect.any(String));
  const operations = await sql`SELECT * FROM folder_operations WHERE target_id='reserved-card'`;
  expect(operations).toHaveLength(1);
  expect(operations[0]).toMatchObject({
    folder_id: "folder", target_kind: "card", operation_type: "update_card", actor_kind: "system",
    payload_json: {
      limit_resume_session_id: null, limit_resume_at: null, deleted_session_id: "reserved-owner",
      now: { text: "담당이 바뀌어 자동 재개 예약을 해제했습니다", turn: "agent" },
    },
  });
});
