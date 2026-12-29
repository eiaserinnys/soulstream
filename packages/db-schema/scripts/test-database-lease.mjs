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
