import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { readR2Settings, updateR2Settings } from "../src/system/r2_settings.js";
let h: PagePostgresHarness;
const fields = { endpoint: `https://${"a".repeat(32)}.r2.cloudflarestorage.com`, bucket: "private-files", accessKeyId: "db-access", secretAccessKey: "db-secret" };
beforeAll(async () => {
  h = await createPagePostgresHarness();
  const schema = readFileSync(new URL("../../packages/db-schema/sql/schema.sql", import.meta.url), "utf8");
  const ddl = schema.slice(schema.indexOf("CREATE TABLE IF NOT EXISTS system_settings ("), schema.indexOf("INSERT INTO system_settings (setting_key, value, version, updated_by)"));
  await h.sql.unsafe(ddl);
  const seedStart = schema.indexOf("-- Independent private R2 configurations");
  await h.sql.unsafe(schema.slice(seedStart, schema.indexOf("ON CONFLICT (setting_key) DO NOTHING;", seedStart)) + "ON CONFLICT (setting_key) DO NOTHING;");
}, 60_000);
afterAll(async () => { await h?.cleanup(); });
it("keeps secrets across edits, replaces or clears them, and rejects stale versions", async () => {
  await updateR2Settings(h.sql, "board", { ...fields, expectedVersion: 1, updatedBy: "admin@example.com" });
  expect((await readR2Settings(h.sql, "board")).secretAccessKey).toBe(fields.secretAccessKey);
  const saved = await updateR2Settings(h.sql, "board", { ...fields, secretAccessKey: undefined, accessKeyId: "changed", expectedVersion: 2, updatedBy: "admin@example.com" });
  expect(saved).toMatchObject({ accessKeyId: "changed", secretAccessKey: fields.secretAccessKey, version: 3 });
  await expect(updateR2Settings(h.sql, "board", { ...fields, expectedVersion: 1, updatedBy: "admin@example.com" })).rejects.toMatchObject({ statusCode: 409 });
  expect((await updateR2Settings(h.sql, "board", { ...fields, secretAccessKey: "new-secret", expectedVersion: 3, updatedBy: "admin@example.com" })).secretAccessKey).toBe("new-secret");
  expect((await updateR2Settings(h.sql, "board", { ...fields, secretAccessKey: "", expectedVersion: 4, updatedBy: "admin@example.com" })).secretAccessKey).toBe("");
  expect((await readR2Settings(h.sql, "attachment")).endpoint).toBe("");
}, 60_000);
