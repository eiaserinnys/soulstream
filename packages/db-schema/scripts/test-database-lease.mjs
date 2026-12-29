import postgres from "postgres";
import { startPostgresTestContainer } from "./postgres-test-container.mjs";
import { TEST_SCHEMA_PATTERN } from "./postgres-test-policy.mjs";

const validations = new Map();
let shared;

// The worker receives only a URL already checked or owned by globalSetup.
export function registerSharedPostgres(url, ephemeral) {
  shared = url ? { url, ephemeral } : undefined;
}

export async function acquireTestDatabase(login = { user: "shared_test", password: "shared_test", database: "shared_test_db" }) {
  const external = process.env.TEST_DATABASE_URL?.trim();
  if (external && external !== shared?.url) {
    const key = JSON.stringify([process.pid, external]);
    if (!validations.has(key)) {
      validations.set(key, assertSafeExternalDatabase(external).catch(error => {
        validations.delete(key);
        throw error;
      }));
    }
    await validations.get(key);
    return { url: external, controlUrl: external, ephemeral: false, owned: false, release() {} };
  }
  if (shared) return { ...shared, controlUrl: shared.url, owned: false, release() {} };

  // Outside Vitest the caller owns the container and releases it after cleanup.
  const address = new URL("postgresql://127.0.0.1");
  address.username = login.user;
  address.password = login.password;
  address.pathname = login.database;
  const container = startPostgresTestContainer(login);
  address.port = container.port;
  const url = address.toString();
  return { url, controlUrl: url, ephemeral: true, owned: true, release: container.stop };
}

async function assertSafeExternalDatabase(url) {
  const parsed = new URL(url);
  const name = parsed.pathname.replace(/^\//, "").toLowerCase();
  const target = `${parsed.hostname}/${name}`.toLowerCase();
  if (!name.includes("test")) {
    throw new Error("TEST_DATABASE_URL database name must include 'test'");
  }
  if (["atom_db", "reverie", "soulstream", "serendipity"].some((protectedName) => target.includes(protectedName))) {
    throw new Error("TEST_DATABASE_URL points at a protected database name");
  }
  const sql = postgres(url, { max: 1, idle_timeout: 1 });
  try {
    const rows = await sql`
      SELECT COUNT(*)::int AS count
      FROM information_schema.tables
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        AND table_schema !~ ${TEST_SCHEMA_PATTERN}
    `;
    if ((rows[0]?.count ?? 0) > 0) {
      throw new Error("TEST_DATABASE_URL must point at an empty test database");
    }
  } finally {
    await sql.end({ timeout: 2 });
  }
}

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

function databaseUrl(url, name) {
  const target = new URL(url);
  target.pathname = name;
  return target.href;
}

export async function retryBusy(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (error.code !== "55006" || attempt === 3) throw error;
      await delay(25 * 2 ** attempt);
    }
  }
}

async function reap(admin) {
  const rows = await admin`SELECT datname FROM pg_database
    WHERE datname ~ '^(staging_tpl_test_[0-9a-f]{12}_[0-9]+|test_lease_[0-9]+_[0-9]+)$'`;
  for (const { datname } of rows) {
    const staging = datname.startsWith("staging_");
    const pid = Number(datname.split("_").at(staging ? -1 : -2));
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code !== "ESRCH") continue;
      if (staging) await admin.unsafe(`ALTER DATABASE "${datname}" IS_TEMPLATE false`);
      await admin.unsafe(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    }
  }
}

async function publish(admin, url, template, inputs) {
  const stage = `staging_${template}_${process.pid}`;
  let created = false;
  await admin`SELECT pg_advisory_lock(hashtext(${template}))`;
  try {
    if ((await admin`SELECT 1 FROM pg_database WHERE datname = ${template}
      AND datistemplate AND NOT datallowconn`).length) return;

    await admin.unsafe(`CREATE DATABASE ${stage} TEMPLATE template0`);
    created = true;
    const sql = postgres(databaseUrl(url, stage), { max: 1, onnotice() {} });
    try {
      await sql.unsafe("CREATE SCHEMA test_fixture");
      await sql.unsafe("SET search_path TO test_fixture");
      for (const statement of [...inputs.ddlSql, inputs.homeFolders047, inputs.fixtureOwnerSeed]) {
        if (statement) await sql.unsafe(statement);
      }
    } finally {
      await sql.end();
    }
    await admin`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${stage}`;
    await admin.unsafe(`ALTER DATABASE ${stage} ALLOW_CONNECTIONS false IS_TEMPLATE true`);
    await retryBusy(() => admin.unsafe(`ALTER DATABASE ${stage} RENAME TO ${template}`));
  } catch (error) {
    if (created) {
      await admin.unsafe(`ALTER DATABASE ${stage} IS_TEMPLATE false`);
      await admin.unsafe(`DROP DATABASE ${stage} WITH (FORCE)`);
    }
    throw error;
  } finally {
    await admin`SELECT pg_advisory_unlock(hashtext(${template}))`;
  }
}


export async function acquireFixture(options = {}, login) {
  const lease = await acquireTestDatabase(login);
  if (options.isolation === "schema" ||
      (lease.ephemeral !== true && process.env.SOULSTREAM_TEST_PG_EPHEMERAL !== "1")) return lease;

  const pool = postgres(databaseUrl(lease.url, "postgres"), { max: 1, onnotice() {} });
  try {
    const inputs = {
      schemaKind: options.schemaKind ?? "full",
      ddlSql: options.ddlSql ?? [readFileSync(new URL("../sql/schema.sql", import.meta.url), "utf8")],
      homeFolders047: options.homeFolders047 ?? "",
      fixtureOwnerSeed: options.fixtureOwnerSeed ?? readFileSync(new URL("../tests/fixtures/owner.sql", import.meta.url), "utf8"),
    };
    const template = "tpl_test_" + createHash("sha256").update(JSON.stringify(inputs)).digest("hex").slice(0, 12);
    const name = `test_lease_${process.pid}_${process.hrtime.bigint()}`;
    const admin = await pool.reserve();
    try {
      if (await admin`SELECT pg_try_advisory_lock(hashtext('lease_gc')) AS acquired`.then(rows => rows[0].acquired)) {
        try { await reap(admin); }
        finally { await admin`SELECT pg_advisory_unlock(hashtext('lease_gc'))`; }
      }
      await publish(admin, lease.url, template, inputs);
      await retryBusy(() => admin.unsafe(`CREATE DATABASE ${name} TEMPLATE ${template} STRATEGY FILE_COPY`));
    } finally {
      admin.release();
    }
    return {
      ...lease, url: databaseUrl(lease.url, name), schema: "test_fixture",
      async release() {
        try { await pool.unsafe(`DROP DATABASE ${name} WITH (FORCE)`); }
        finally { await pool.end(); lease.release(); }
      },
    };
  } catch (error) {
    await pool.end();
    lease.release();
    throw error;
  }
}
