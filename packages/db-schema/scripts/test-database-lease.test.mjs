import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";
import { startPostgresTestContainer } from "./postgres-test-container.mjs";
import { acquireFixture, registerSharedPostgres, retryBusy } from "./test-database-lease.mjs";

const fixture = { ddlSql: ["CREATE TABLE probe(id int)"], fixtureOwnerSeed: "" };

if (process.argv[2] === "lease-child") {
  registerSharedPostgres(process.env.TEST_DATABASE_URL, true);
  const lease = await acquireFixture(process.argv[3] === "build"
    ? { ...fixture, ddlSql: ["SELECT pg_sleep(60)"] } : fixture);
  const sql = postgres(lease.url);
  await sql`INSERT INTO test_fixture.probe VALUES (1)`;
  process.send("ready");
} else {
  test("busy retries are bounded and other errors propagate immediately", async () => {
    for (const [code, expected] of [["55006", 4], ["42501", 1]]) {
      let calls = 0;
      await assert.rejects(retryBusy(() => {
        calls++;
        throw Object.assign(new Error("busy"), { code });
      }), { code });
      assert.equal(calls, expected);
    }
  });

  test("killed builder and worker leave no staging or clone behind", async t => {
    const container = startPostgresTestContainer({user: "lease", password: "lease", database: "lease_test"});
    const url = `postgres://lease:lease@127.0.0.1:${container.port}/lease_test`;
    const admin = postgres(url);
    const previousFlag = process.env.SOULSTREAM_TEST_PG_EPHEMERAL;
    delete process.env.SOULSTREAM_TEST_PG_EPHEMERAL;
    const previous = process.env.TEST_DATABASE_URL;
    process.env.TEST_DATABASE_URL = url;
    registerSharedPostgres(url, true);
    t.after(async () => {
      registerSharedPostgres(undefined, false);
      if (previousFlag === undefined) delete process.env.SOULSTREAM_TEST_PG_EPHEMERAL;
      else process.env.SOULSTREAM_TEST_PG_EPHEMERAL = previousFlag;
      if (previous === undefined) delete process.env.TEST_DATABASE_URL;
      else process.env.TEST_DATABASE_URL = previous;
      await admin.end();
      container.stop();
    });
    assert.equal((await acquireFixture({ isolation: "schema" })).url, url);
    registerSharedPostgres(url, false);
    assert.equal((await acquireFixture(fixture)).url, url);
    registerSharedPostgres(url, true);
    for (const mode of ["build", "worker"]) {
      const child = fork(new URL(import.meta.url), ["lease-child", mode], {execArgv: []});
      try {
        if (mode === "build") {
          const deadline = Date.now() + 10000;
          while (!(await admin`SELECT 1 FROM pg_stat_activity WHERE datname LIKE 'staging_%' AND query LIKE '%pg_sleep%'`).length) {
            assert.ok(Date.now() < deadline);
            await delay(20);
          }
        } else {
          await once(child, "message", {signal: AbortSignal.timeout(10000)});
        }
      } finally {
        const exit = once(child, "exit");
        child.kill("SIGKILL");
        await exit;
      }
    }
    const leases = await Promise.all([acquireFixture(fixture), acquireFixture(fixture)]);
    assert.match(new URL(leases[0].url).pathname, /^\/test_lease_\d+_\d+$/);
    assert.notEqual(leases[0].url, leases[1].url);
    for (const lease of leases) {
      const sql = postgres(lease.url);
      assert.equal((await sql`SELECT * FROM test_fixture.probe`).length, 0);
      await sql.end();
      await lease.release();
    }
    assert.equal((await admin`SELECT datname FROM pg_database WHERE datname ~ '^(staging_|test_lease_)'`).length, 0);
    assert.equal((await admin`SELECT 1 FROM pg_database WHERE datname LIKE 'tpl_test_%' AND datistemplate AND NOT datallowconn`).length, 1);
    for (const variant of [
      { schemaKind: "other" },
      { ddlSql: ["CREATE TABLE probe(id bigint)"] },
      { homeFolders047: "INSERT INTO probe VALUES (1)" },
      { fixtureOwnerSeed: "INSERT INTO probe VALUES (1)" },
    ]) {
      const lease = await acquireFixture({ ...fixture, ...variant });
      await lease.release();
    }
    assert.equal((await admin`SELECT 1 FROM pg_database WHERE datname LIKE 'tpl_test_%'`).length, 5);
  });
}
