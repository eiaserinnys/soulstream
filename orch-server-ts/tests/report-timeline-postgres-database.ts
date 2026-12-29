import { countHarness } from "../../packages/db-schema/scripts/count-harness.mjs";
import { installFixtureOwner } from "./helpers/schema_test_setup.js";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { acquireFixture } from "../../packages/db-schema/scripts/test-database-lease.mjs";

export interface TimelinePostgresDatabase {
  sql: ReturnType<typeof postgres>;
  /** 임시 스키마를 쓰는 외부 DB의 접속 URL. 컨테이너를 띄운 경우에도 채운다. */
  url: string;
  /** 이 시험이 소유한 임시 스키마 이름. */
  schema: string;
  cleanup(): Promise<void>;
}

/**
 * 타임라인 시험용 PostgreSQL.
 *
 * 실행 단위로 공유하는 DB에서 시험마다 임시 스키마를 만든다.
 */
export async function openTimelinePostgresDatabase(options: {
  user: string;
  password: string;
  database: string;
}): Promise<TimelinePostgresDatabase> {
  countHarness("timeline.full");
  const lease = await acquireFixture({}, options);
  try {
    return await connectWithSchema(lease.url, lease.schema, lease.release);
  } catch (error) {
    await lease.release();
    throw error;
  }
}

async function connectWithSchema(url: string, clonedSchema: string | undefined, releaseLease?: () => void): Promise<TimelinePostgresDatabase> {
  const schema = clonedSchema ?? `report_timeline_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  if (!clonedSchema) {
    const bootstrap = postgres(url, { max: 1, idle_timeout: 1, onnotice: () => undefined });
    try {
      await waitForPostgres(bootstrap);
      await bootstrap.unsafe(`CREATE SCHEMA ${schema}`);
      await bootstrap.unsafe(`SET search_path TO ${schema}`);
      await bootstrap.unsafe(readFileSync(
        new URL("../../packages/db-schema/sql/schema.sql", import.meta.url), "utf8",
      ));
      await installFixtureOwner(bootstrap);
    } catch (error) {
      if (!clonedSchema) await dropSchema(url, schema);
      throw error;
    } finally {
      await bootstrap.end({ timeout: 2 });
    }
  }
  const sql = postgres(url, {
    max: 4, idle_timeout: 1, onnotice: () => undefined,
    connection: { search_path: schema },
  });
  try {
    await waitForPostgres(sql);
  } catch (error) {
    await sql.end({ timeout: 2 });
    if (!clonedSchema) await dropSchema(url, schema);
    throw error;
  }
  return {
    sql,
    url,
    schema,
    async cleanup() {
      try {
        await sql.end({ timeout: 2 });
      } finally {
        if (!clonedSchema) await dropSchema(url, schema);
        await releaseLease?.();
      }
    },
  };
}

async function dropSchema(url: string, schema: string): Promise<void> {
  const cleanup = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    await waitForPostgres(cleanup);
    await cleanup.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  } finally {
    await cleanup.end({ timeout: 2 });
  }
}

async function waitForPostgres(sql: ReturnType<typeof postgres>): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await sql`SELECT 1`;
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
