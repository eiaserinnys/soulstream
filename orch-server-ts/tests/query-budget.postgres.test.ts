import { expect, it } from "vitest";
import { createFullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";
import { withQueryBudget } from "./helpers/with_query_budget.js";

it("detects per-row queries at 20 rows while allowing two", async () => {
  const db = await createFullSchemaPostgresHarness();
  try {
    const { sql } = db;
    const original = sql.options.debug;
    const run = withQueryBudget(sql, { maxQueries: 2 });
    const lookup = (n: number) => run(async () => {
      const fragment = sql`42`;
      for (let i = 0; i < n; i++) await sql`select ${fragment}`;
    });
    await lookup(2);
    await expect(lookup(20)).rejects.toThrow(/20 queries.*limit 2[\s\S]*20\. select 42/);
    expect(sql.options.debug).toBe(original);
    await run(async () => { await sql.unsafe("select 1"); });
    await expect(run(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(sql.options.debug).toBe(original);
  } finally {
    await db.cleanup();
  }
}, 60000);
