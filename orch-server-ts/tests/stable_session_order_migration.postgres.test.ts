import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { installCurrentSchema } from "./helpers/schema_test_setup.js";

// 카드 #1476: 기동 때 만들던 stable order 인덱스는 스키마 정본이 소유한다.
describe("sessions partial indexes in the current schema", () => {
  let h: PagePostgresHarness;

  beforeAll(async () => {
    h = await createPagePostgresHarness({ currentSchema: true });
  }, 60_000);

  afterAll(async () => { await h?.cleanup(); });

  async function sessionIndexDefinitions() {
    const rows = await h.sql<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = current_schema()
        AND indexname IN ('idx_sessions_caller_session_id','idx_sessions_persistent_report','idx_sessions_updated_at_session_id')
      ORDER BY indexname`;
    return rows;
  }

  function expectStableOrderIndexes(rows: { indexname: string; indexdef: string }[]) {
    expect(rows.map(row => row.indexname)).toEqual([
      "idx_sessions_caller_session_id",
      "idx_sessions_persistent_report",
      "idx_sessions_updated_at_session_id",
    ]);
    const definition = (name: string) => rows.find(row => row.indexname === name)!.indexdef;
    expect(definition("idx_sessions_caller_session_id"))
      .toContain("USING btree (caller_session_id) WHERE (caller_session_id IS NOT NULL)");
    expect(definition("idx_sessions_persistent_report"))
      .toContain(`USING btree (session_id) WHERE (metadata @> '[{"type": "persistent_report"}]'::jsonb)`);
    expect(definition("idx_sessions_updated_at_session_id"))
      .toContain("USING btree (updated_at DESC, session_id DESC)");
  }

  it("creates the stable-order indexes on a fresh install", async () => {
    expectStableOrderIndexes(await sessionIndexDefinitions());
  });

  it("keeps the same index definitions when the schema is applied again", async () => {
    await installCurrentSchema(h.sql);
    expectStableOrderIndexes(await sessionIndexDefinitions());
  }, 60_000);
});
