import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import postgres from "postgres";
import { buildOnlineIndexes } from "../scripts/online-index.mjs";
import { classifyMigrationSql, onlineOperations } from "../scripts/migration-additive.mjs";
import { migrationSha256 } from "../scripts/migration-contract.mjs";
import { startPostgresTestContainer } from "../scripts/postgres-test-container.mjs";

const extension = "CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;";
const index = 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "fixture_idx" ON public."fixture" USING gin ("body" gin_trgm_ops);';
const online = extension + "\n" + index;

test("only complete online statements qualify", () => {
  for (const sql of [extension, index, online]) assert.equal(classifyMigrationSql(sql).additive, true);
  for (const sql of ["", online + " DROP TABLE fixture;", online + " COMMENT ON TABLE fixture IS 'x';",
    index.replace("gin_trgm_ops", "bad"), index.replace("INDEX", "UNIQUE INDEX"),
    index.replace(")", ",)"), extension.replace("pg_trgm", "hstore"), index + "/*", extension.replace(" WITH SCHEMA public", ""),
    extension.replace("public", "custom")]) {
    assert.equal(classifyMigrationSql(sql).additive, false, sql);
  }
});

test("real release retries cancelled and unrecorded builds", { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(new URL("../.online-", import.meta.url));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of ["sql", "scripts", "migration-manifest.json"]) {
    await cp(new URL("../" + file, import.meta.url), root + "/" + file, { recursive: true });
  }
  const { runDatabaseRelease } = await import(root + "/scripts/release-executor.mjs");
  const lease = startPostgresTestContainer({ user: "tester", password: "test", database: "online_test" });
  t.after(() => lease.stop());
  const url = "postgres://tester:test@127.0.0.1:" + lease.port + "/online_test";
  const sql = postgres(url, { connection: { search_path: "public" }, onnotice() {} });
  t.after(() => sql.end({ timeout: 1 }));
  const env = { DATABASE_URL: url, HANIEL_SERVICE_CWD: root, HANIEL_BACKUP_DIR: root + "/fresh", HANIEL_REQUEST_ID: "fresh",
    HANIEL_RELEASE_ID: "fresh", HANIEL_DEPLOY_REPO: "test", HANIEL_PREVIOUS_HEAD: "old",
    HANIEL_TARGET_HEAD: "new", HANIEL_MANIFEST_DIGEST: "manifest", HANIEL_DATABASE_CONTRACT_DIGEST: "contract",
    HANIEL_DEPLOYMENT_JOURNAL: root + "/deploy", HANIEL_DATABASE_AFFECTED_SERVICES: "test" };
  const run = (mode) => runDatabaseRelease(mode, { env });
  await run("preflight");
  await run("apply");
  await run("verify");
  await sql`CREATE TABLE fixture (body text)`;
  await sql`INSERT INTO fixture SELECT md5(i::text) FROM generate_series(1,1000) i`;
  const manifestPath = root + "/migration-manifest.json";
  const manifest = JSON.parse(await readFile(manifestPath));
  async function append(id, body) {
    manifest.migrations.push({ id, sha256: migrationSha256(body) });
    await writeFile(root + "/sql/migrations/" + id, body);
    await writeFile(manifestPath, JSON.stringify(manifest));
    env.HANIEL_REQUEST_ID = env.HANIEL_RELEASE_ID = id;
    env.HANIEL_BACKUP_DIR = root + "/" + id;
    await run("preflight");
    return JSON.parse(await readFile(env.HANIEL_BACKUP_DIR + "/database-release.json"));
  }
  async function simulateInterruptedApply() {
    // Simulate loss of the executor before it could journal the failure.
    const path = env.HANIEL_BACKUP_DIR + "/database-release.json";
    const journal = JSON.parse(await readFile(path));
    assert.equal(journal.history.pop().status, "apply_failed");
    journal.status = "apply_started";
    journal.revision--;
    journal.error = null;
    await writeFile(path, JSON.stringify(journal));
  }
  // Run an ordinary upgrade while the installed tables and ledger are isolated.
  await sql`ALTER SCHEMA public RENAME TO isolated`;
  await sql`ALTER ROLE tester IN DATABASE online_test SET search_path = isolated`;
  await append("996_isolated.sql", "ALTER TABLE fixture ADD COLUMN IF NOT EXISTS isolated_check text;");
  await run("apply");
  await run("verify");
  const [isolated] = await sql`SELECT release_id FROM isolated.schema_migrations WHERE migration_id = '996_isolated.sql'`;
  assert.equal(isolated.release_id, "996_isolated.sql");
  await sql`ALTER SCHEMA isolated RENAME TO public`;
  await sql`ALTER ROLE tester IN DATABASE online_test RESET search_path`;
  await sql`CREATE FUNCTION fail_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF EXISTS (SELECT FROM fixture WHERE body = 'fail') THEN RAISE EXCEPTION 'ledger interrupted'; END IF; RETURN NEW; END $$`;
  await sql`CREATE TRIGGER fail_record BEFORE INSERT ON schema_migrations FOR EACH ROW EXECUTE FUNCTION fail_record()`;
  await sql`CREATE ROLE limited`;
  const restricted = await sql.reserve();
  try {
    await restricted`SET ROLE limited`;
    await assert.rejects(buildOnlineIndexes(restricted, onlineOperations(extension)), { code: "42501" });
  } finally {
    await restricted`RESET ROLE`;
    restricted.release();
  }
  await sql`CREATE SCHEMA custom`;
  await sql`CREATE TABLE custom.schema_migrations (sentinel text)`;
  await sql`ALTER ROLE tester IN DATABASE online_test SET search_path = custom, public`;
  const migration = postgres(url, { onnotice() {} });
  t.after(() => migration.end({ timeout: 1 }));
  const [role] = await migration`SELECT current_schema() AS schema`;
  assert.equal(role.schema, "custom");
  assert.equal((await append("997_online.sql", online)).additive_only, true);
  // A pre-existing writer makes the concurrent build wait deterministically.
  async function cancelBuild(start, checkLease = true) {
    let attempt;
    await sql.begin(async (writer) => {
      await writer`INSERT INTO fixture VALUES ('old writer')`;
      attempt = start().catch(error => error);
      for (let i = 0; i < 200; i++) {
        const [build] = await sql`SELECT pid FROM pg_stat_progress_create_index WHERE relid='fixture'::regclass`;
        if (build) {
          await sql.begin(async other => {
            await other`SET LOCAL lock_timeout='1s'`;
            await other`INSERT INTO fixture VALUES ('concurrent writer')`;
          });
          if (checkLease) {
            assert.equal((await sql`SELECT count(*) FROM pg_locks WHERE pid=${build.pid} AND locktype='advisory' AND granted`)[0].count, "1");
            assert.equal((await sql`SELECT pg_try_advisory_xact_lock(260719, 1) AS acquired`)[0].acquired, false);
          }
          await sql`SELECT pg_cancel_backend(${build.pid})`;
          return;
        }
        await delay(25);
      }
      assert.fail("concurrent index build did not start");
    });
    assert.match(String(await attempt), /canceling statement/);
  }
  await cancelBuild(() => run("apply"));
  const state = async () => (await sql`SELECT indexrelid::int AS oid, indisvalid FROM pg_index WHERE indexrelid='fixture_idx'::regclass`)[0];
  assert.equal((await state()).indisvalid, false);
  assert.equal((await sql`SELECT pg_try_advisory_xact_lock(260719, 1) AS acquired`)[0].acquired, true);
  await sql`CREATE TABLE unrelated (id int)`;
  await assert.rejects(run("apply"), /AMBIGUOUS/);
  await sql`DROP TABLE unrelated`;
  await sql`INSERT INTO fixture VALUES ('fail')`;
  await assert.rejects(run("apply"), /ledger interrupted/);
  const built = await state();
  await simulateInterruptedApply();
  assert.equal(built.indisvalid, true);
  await sql`DELETE FROM fixture WHERE body='fail'`;
  await run("apply");
  const [installed] = await sql`SELECT extnamespace::regnamespace::text AS schema FROM pg_extension WHERE extname = 'pg_trgm'`;
  assert.equal(installed.schema, "public");
  const [ledger] = await migration`SELECT release_id FROM public.schema_migrations WHERE migration_id = '997_online.sql'`;
  assert.equal(ledger.release_id, "997_online.sql");
  assert.equal((await migration`SELECT * FROM custom.schema_migrations`).length, 0);
  assert.equal((await state()).indisvalid, true);
  assert.equal((await state()).oid, built.oid);
  await assert.rejects(buildOnlineIndexes(sql, onlineOperations(index.replace("body", "other"))), /Conflicting online index/);
  const source = root + "/sql/migrations/997_online.sql";
  await writeFile(source, online + "\n");
  await assert.rejects(run("verify"), /checksum differs/);
  await writeFile(source, online);
  await sql.begin(async tx => {
    await tx`SET LOCAL enable_seqscan=off`;
    assert.match(JSON.stringify(await tx`EXPLAIN SELECT * FROM fixture WHERE body LIKE '%writer%'`), /fixture_idx/);
  });
  await run("verify");
  const limited = await sql.reserve();
  try {
    await limited`SET ROLE limited`;
    const denied = onlineOperations(index.replace("fixture_idx", "other_idx"));
    await assert.rejects(buildOnlineIndexes(limited, denied), { code: "42501" });
  } finally {
    await limited`RESET ROLE`;
    limited.release();
  }
  const repairedIndex = index.replace("fixture_idx", "repaired_idx");
  await cancelBuild(() => sql.unsafe(repairedIndex), false);
  const [invalid] = await sql`SELECT indexrelid::int AS oid, indisvalid FROM pg_index WHERE indexrelid='repaired_idx'::regclass`;
  assert.equal(invalid.indisvalid, false);
  await append("998_repair.sql", repairedIndex + "\n" + index);
  await sql`INSERT INTO fixture VALUES ('fail')`;
  await assert.rejects(run("apply"), /ledger interrupted/);
  await simulateInterruptedApply();
  const [repaired] = await sql`SELECT indexrelid::int AS oid, indisvalid FROM pg_index WHERE indexrelid='repaired_idx'::regclass`;
  assert.equal(repaired.indisvalid, true);
  assert.notEqual(repaired.oid, invalid.oid);
  assert.equal((await sql`SELECT migration_id FROM public.schema_migrations WHERE migration_id = '998_repair.sql'`).length, 0);
  await sql`DELETE FROM fixture WHERE body='fail'`;
  await sql`CREATE TABLE unrelated (id int)`;
  await assert.rejects(run("apply"), /AMBIGUOUS_COMMIT_STATE/);
  await sql`DROP TABLE unrelated`;
  await run("apply");
  await run("verify");

  await append("998_replace.sql", index);
  await sql`INSERT INTO fixture VALUES ('fail')`;
  await assert.rejects(run("apply"), /ledger interrupted/);
  await simulateInterruptedApply();
  await sql`DELETE FROM fixture WHERE body='fail'`;
  await sql`DROP INDEX fixture_idx`;
  await sql.unsafe(index);
  assert.notEqual((await state()).oid, built.oid);
  await assert.rejects(run("apply"), /AMBIGUOUS_COMMIT_STATE/);
  // Restore the interrupted release to a fresh preflight after proving rejection.
  env.HANIEL_BACKUP_DIR += "-new";
  await run("preflight");
  await run("apply");
  await run("verify");

  const ordinary = "ALTER TABLE fixture ADD COLUMN IF NOT EXISTS extra text;\n"
    + "CREATE TABLE IF NOT EXISTS migration_fixture (id int);";
  assert.equal((await append("998_z_normal.sql", ordinary)).additive_only, true);
  await run("apply");
  await run("verify");
  await sql`SELECT extra FROM fixture`;
  const [placement] = await sql`
    SELECT to_regclass('public.migration_fixture') IS NOT NULL AS installed,
      to_regclass('custom.migration_fixture') IS NOT NULL AS role_default
  `;
  assert.equal(placement.installed, true);
  assert.equal(placement.role_default, false);
  await sql`SELECT id FROM migration_fixture`;
  assert.equal((await append("999_bad.sql", online + " DROP TABLE fixture;")).additive_only, false);
  await assert.rejects(run("apply"));
});
