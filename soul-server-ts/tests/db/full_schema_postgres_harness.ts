import { countHarness } from "../../../packages/db-schema/scripts/count-harness.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";

import { acquireFixture } from "../../../packages/db-schema/scripts/test-database-lease.mjs";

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
  const lease = await acquireFixture({ fixtureOwnerSeed: "INSERT INTO users (email, is_admin) VALUES ('harness-owner@example.test', TRUE)" });
  try {
    return await connect(lease.url, lease.schema, lease.release);
  } catch (error) {
    await lease.release();
    throw error;
  }
}

async function connect(
  url: string, clonedSchema: string | undefined,
  releaseLease: (() => void) | undefined,
): Promise<FullSchemaPostgresHarness> {
  const schema = clonedSchema ?? `container_browse_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const sql = widenJson(postgres(url, {
    max: 1,
    idle_timeout: 1,
    connection: { search_path: schema },
  }));
  const peers: HarnessSql[] = [];
  await waitForPostgres(sql);
  if (!clonedSchema) {
    await sql.unsafe(`CREATE SCHEMA ${schema}`);
    const schemaSql = readFileSync(
      fileURLToPath(new URL("../../../packages/db-schema/sql/schema.sql", import.meta.url)),
      "utf8",
    );
    await sql.unsafe(schemaSql);
    await sql`INSERT INTO users (email, is_admin) VALUES ('harness-owner@example.test', TRUE)`;
  }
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
        if (!clonedSchema) await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await sql.end({ timeout: 5 });
        await releaseLease?.();
      }
    },
  };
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
