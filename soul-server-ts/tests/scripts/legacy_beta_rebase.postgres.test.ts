import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { expect, it } from "vitest";
import { runDatabaseReleaseCli } from "../../../packages/db-schema/scripts/database-release-cli.mjs";
import { loadMigrationManifest } from "../../../packages/db-schema/scripts/migration-contract.mjs";
import { runDatabaseRelease } from "../../../packages/db-schema/scripts/release-executor.mjs";
import { seedLegacyBetaV1Ledger } from "../../../packages/db-schema/tests/fixtures/legacy_v1_ledger.mjs";
import { makeTempDirSync } from "../helpers/temp_dir.js";
import { hasTestDatabaseResource, provisionTestDatabase } from "./database_test_harness.js";

declare module "../../../packages/db-schema/tests/fixtures/legacy_v1_ledger.mjs" {
  export function seedLegacyBetaV1Ledger(sql: postgres.Sql, releaseId?: string): Promise<void>;
}

it.runIf(hasTestDatabaseResource())("upgrades the public beta through the installer", async () => {
  const lease = await provisionTestDatabase({
    prefix: "beta", dockerUser: "beta_test", dockerPassword: "beta_test", dockerDatabase: "beta_test_db",
  });
  const sql = postgres(lease.url, { max: 1 });
  const root = makeTempDirSync("beta-rebase-");
  const envFile = join(root, ".env.orch");
  const installer = (name: string) => fileURLToPath(new URL(`../../../install/${name}-installer.json`, import.meta.url));

  async function install(head: string, operation: string) {
    const releaseId = `clean-${head.slice(0, 12)}`;
    const backup = join(root, releaseId);
    for (const command of ["preflight", "apply", "verify"]) {
      const lines: string[] = [];
      const code = await runDatabaseReleaseCli((phase, options) => runDatabaseRelease(phase, {
        ...options,
        sql,
        systemctlShow: async () => "LoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\n",
      }), {
        argv: [command, "--manifest", installer("release-manifest"), "--database-contract", installer("database-release")],
        env: {
          HANIEL_SERVICE_ENV_FILE: envFile,
          HANIEL_TARGET_HEAD: head,
          HANIEL_PREVIOUS_HEAD: head,
          HANIEL_RELEASE_ID: releaseId,
          HANIEL_REQUEST_ID: `installer-${head}`,
          HANIEL_DEPLOY_REPO: "soulstream",
          HANIEL_BACKUP_DIR: backup,
        },
        stdout: (line) => lines.push(line),
        stderr: (line) => lines.push(line),
      });
      expect(code, lines.join("\n")).toBe(0);
      if (command === "preflight") expect(JSON.parse(lines.at(-1)!)).toMatchObject({ operation });
    }
    return backup;
  }

  try {
    expect(await sql`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`).toEqual([{ n: 0 }]);
    writeFileSync(envFile, "DATABASE_URL=postgresql://soulstream@127.0.0.1:9/soulstream\n");
    await install("1a".repeat(20), "fresh_install");
    await seedLegacyBetaV1Ledger(sql);
    await sql`INSERT INTO users (email, display_name, is_admin) VALUES ('owner@example.test', 'Owner', TRUE)`;
    const backup = await install("2b".repeat(20), "upgrade");
    expect(await sql`SELECT email FROM users WHERE email = 'owner@example.test'`).toHaveLength(1);
    expect(await sql`SELECT always_load_tools FROM agent_profiles LIMIT 0`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM pg_trigger WHERE tgrelid = 'session_deliveries'::regclass
      AND tgname = 'session_delivery_failed_webhook_trigger'
      AND tgfoid = 'session_delivery_failed_webhook()'::regprocedure`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM pg_constraint WHERE conrelid = 'webhook_subscriptions'::regclass
      AND conname = 'webhook_subscriptions_event_types_check'
      AND pg_get_constraintdef(oid) LIKE '%delivery.failed%'`).toHaveLength(1);
    const migrations = await loadMigrationManifest();
    expect(await sql`SELECT ordinal, migration_id FROM schema_migrations ORDER BY ordinal`)
      .toEqual(migrations.map(({ ordinal, id }) => ({ ordinal, migration_id: id })));
    const files = readdirSync(backup).filter((name) => /^schema-migrations-v1-backup-.*\.tsv$/.test(name));
    expect(files).toHaveLength(1);
    const lines = readFileSync(join(backup, files[0]!), "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(184);
    expect(lines.every((line) => line.split("\t").length === 6)).toBe(true);
  } finally {
    await sql.end();
    await lease.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
