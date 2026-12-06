import { readFileSync } from "node:fs";

export const legacyV1Ledger = readFileSync(new URL("./legacy_v1_ledger.tsv", import.meta.url), "utf8")
  .trim()
  .split(/\r?\n/)
  .map((line) => {
    const [ordinal, migration_id, checksum] = line.split("\t");
    return { ordinal: Number(ordinal), migration_id, checksum };
  });

export async function seedLegacyV1Ledger(sql, releaseId = "legacy-v1") {
  const rows = legacyV1Ledger.map((row) => ({ ...row, release_id: releaseId, applied_kind: "migration" }));
  await sql`DELETE FROM schema_migrations`;
  await sql`INSERT INTO schema_migrations ${sql(rows)}`;
}
