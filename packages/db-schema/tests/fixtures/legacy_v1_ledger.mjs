import { readFileSync } from "node:fs";

export const legacyV1Ledger = readFileSync(new URL("./legacy_v1_ledger.tsv", import.meta.url), "utf8")
  .trim()
  .split(/\r?\n/)
  .map((line) => {
    const [ordinal, migration_id, checksum] = line.split("\t");
    return { ordinal: Number(ordinal), migration_id, checksum };
  });

export async function seedLegacyV1Ledger(sql, releaseId = "legacy-v1") {
  await seedLedger(sql, releaseId, legacyV1Ledger);
}

export async function seedLegacyBetaV1Ledger(sql, releaseId = "legacy-beta-v1") {
  await sql`ALTER TABLE agent_profiles DROP COLUMN always_load_tools`;
  await sql`DROP TRIGGER session_delivery_failed_webhook_trigger ON session_deliveries`;
  await sql`DROP FUNCTION session_delivery_failed_webhook()`;
  await sql`ALTER TABLE webhook_subscriptions DROP CONSTRAINT webhook_subscriptions_event_types_check,
    ADD CONSTRAINT webhook_subscriptions_event_types_check CHECK (cardinality(event_types) > 0
      AND event_types <@ ARRAY['session.reply', 'session.question', 'session.failed', 'session.ended']::TEXT[])`;
  await seedLedger(sql, releaseId, legacyV1Ledger.slice(0, 183));
}

async function seedLedger(sql, releaseId, ledger) {
  await sql`DROP TRIGGER sync_admin_assignment ON users`;
  await sql`ALTER TABLE users ADD COLUMN allowed_folder_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`;
  await sql`ALTER TABLE cards DROP COLUMN assignee_user_id, ADD COLUMN assignee_user_id TEXT`;
  await sql`DELETE FROM role_entries
    WHERE resource_kind = 'backend' AND backend_id = 'claude' AND level = 'use' AND effect = 'allow'`;
  const rows = ledger.map((row) => ({ ...row, release_id: releaseId, applied_kind: "migration" }));
  await sql`DELETE FROM schema_migrations`;
  await sql`INSERT INTO schema_migrations ${sql(rows)}`;
}
