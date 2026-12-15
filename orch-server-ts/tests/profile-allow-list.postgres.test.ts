import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("starts every pre-existing profile unlisted", async () => {
  const db = await openIsolatedPostgres();
  try {
    await db.sql.begin(async sql => {
      await sql`CREATE TEMP TABLE agent_profiles (agent_id text PRIMARY KEY) ON COMMIT DROP`;
      await sql`INSERT INTO agent_profiles VALUES ('a'), ('b')`;
      await sql.unsafe(readFileSync(new URL("../../packages/db-schema/sql/migrations/023_profile_host_and_knowledge.sql", import.meta.url), "utf8"));
      expect([...(await sql`SELECT allow_host_and_knowledge FROM agent_profiles`)]).toEqual([
        { allow_host_and_knowledge: false }, { allow_host_and_knowledge: false },
      ]);
    });
  } finally { await db.cleanup(); }
}, 60000);
