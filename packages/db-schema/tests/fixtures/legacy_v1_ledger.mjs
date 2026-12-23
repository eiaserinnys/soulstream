import { readFileSync } from "node:fs";

export const legacyV1Ledger = readFileSync(new URL("./legacy_v1_ledger.tsv", import.meta.url), "utf8")
  .trim()
  .split(/\r?\n/)
  .map((line) => {
    const [ordinal, migration_id, checksum] = line.split("\t");
    return { ordinal: Number(ordinal), migration_id, checksum };
  });

export async function seedLegacyV1Ledger(sql, releaseId = "legacy-v1") {
  // These tests bootstrap the current schema. Undo the 022 trigger and column changes
  // so inserting a legacy admin does not preempt the role assignment in 020.
  await sql`DROP TRIGGER sync_admin_assignment ON users`;
  await sql`ALTER TABLE users ADD COLUMN allowed_folder_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`;
  await sql`ALTER TABLE cards DROP COLUMN assignee_user_id, ADD COLUMN assignee_user_id TEXT`;
  // A real v1 database cannot contain the Claude grants introduced by 038.
  await sql`DELETE FROM role_entries
    WHERE resource_kind = 'backend' AND backend_id = 'claude' AND level = 'use' AND effect = 'allow'`;
  const rows = legacyV1Ledger.map((row) => ({ ...row, release_id: releaseId, applied_kind: "migration" }));
  await sql`DELETE FROM schema_migrations`;
  await sql`INSERT INTO schema_migrations ${sql(rows)}`;
}
