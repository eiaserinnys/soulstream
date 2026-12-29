import { countHarness } from "../../../packages/db-schema/scripts/count-harness.mjs";
import { TEST_SCHEMA_PATTERN } from "../../../packages/db-schema/scripts/postgres-test-policy.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";

import { startPostgresTestContainer } from
  "../../../packages/db-schema/scripts/postgres-test-container.mjs";

type PostgresSql = ReturnType<typeof postgres>;
export type HarnessSql = PostgresSql & {
  json(value: unknown): ReturnType<PostgresSql["json"]>;
};

function widenJson(sql: PostgresSql): HarnessSql {
  const json = sql.json.bind(sql);
  return Object.assign(sql, {
    json: (value: unknown) => json(value as Parameters<PostgresSql["json"]>[0]),
  });
}

const TEST_DB_NAME = "container_browse_test_db";
const TEST_USER = "container_browse_test";
const TEST_PASSWORD = "container_browse_test";

export interface FullSchemaPostgresHarness {
  readonly databaseUrl: string;
  sql: HarnessSql;
  createPeer(): HarnessSql;
  cleanup(): Promise<void>;
}

export const hasFullSchemaPostgresBackend =
  Boolean(process.env.TEST_DATABASE_URL?.trim())
  || spawnSync("docker", ["--version"], { stdio: "ignore" }).status === 0;

export async function createFullSchemaPostgresHarness(): Promise<FullSchemaPostgresHarness> {
  countHarness("soul.full");
  const externalUrl = process.env.TEST_DATABASE_URL?.trim();
  if (externalUrl) {
    await assertSafeExternalDatabase(externalUrl);
    return await connect(externalUrl, undefined);
  }

  const container = startPostgresTestContainer({
    user: TEST_USER,
    password: TEST_PASSWORD,
    database: TEST_DB_NAME,
  });

  try {
    return await connect(
      `postgres://${TEST_USER}:${TEST_PASSWORD}@127.0.0.1:${container.port}/${TEST_DB_NAME}`,
      container.stop,
    );
  } catch (err) {
    container.stop();
    throw err;
  }
}

async function connect(
  url: string,
  stopContainer: (() => void) | undefined,
): Promise<FullSchemaPostgresHarness> {
  const schema = `container_browse_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const sql = widenJson(postgres(url, {
    max: 1,
    idle_timeout: 1,
    connection: { search_path: schema },
  }));
  const peers: HarnessSql[] = [];
  await waitForPostgres(sql);
  await sql.unsafe(`CREATE SCHEMA ${schema}`);
  const schemaSql = readFileSync(
    fileURLToPath(new URL("../../../packages/db-schema/sql/schema.sql", import.meta.url)),
    "utf8",
  );
  await sql.unsafe(schemaSql);
  await sql`INSERT INTO users (email, is_admin) VALUES ('harness-owner@example.test', TRUE)`;
  const scopedUrl = new URL(url);
  scopedUrl.searchParams.set("options", `-csearch_path=${schema}`);
  return {
    databaseUrl: scopedUrl.toString(),
    sql,
    createPeer() {
      const peer = widenJson(postgres(url, {
        max: 1,
        idle_timeout: 1,
        connection: { search_path: schema },
      }));
      peers.push(peer);
      return peer;
    },
    async cleanup() {
      try {
        await Promise.all(peers.map((peer) => peer.end({ timeout: 5 })));
        await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await sql.end({ timeout: 5 });
        stopContainer?.();
      }
    },
  };
}

async function assertSafeExternalDatabase(url: string): Promise<void> {
  const parsed = new URL(url);
  const name = parsed.pathname.replace(/^\//, "").toLowerCase();
  const full = `${parsed.hostname}/${name}`.toLowerCase();
  if (!name.includes("test")) {
    throw new Error("TEST_DATABASE_URL database name must include 'test'");
  }
  if (["atom_db", "reverie", "soulstream", "serendipity"].some((word) => full.includes(word))) {
    throw new Error("TEST_DATABASE_URL points at a protected database name");
  }
  const sql = postgres(url, { max: 1, idle_timeout: 1 });
  try {
    const rows = await sql<Array<{ count: string | number }>>`
      SELECT COUNT(*)::int AS count
      FROM information_schema.tables
      WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        AND table_schema !~ ${TEST_SCHEMA_PATTERN}
    `;
    if (Number(rows[0]?.count ?? 0) > 0) {
      throw new Error("TEST_DATABASE_URL must point at an empty test database");
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function waitForPostgres(sql: ReturnType<typeof postgres>): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await sql`SELECT 1`;
      return;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
