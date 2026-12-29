import { countHarness } from "../../packages/db-schema/scripts/count-harness.mjs";
import { installFixtureOwner } from "./helpers/schema_test_setup.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { acquireFixture } from "../../packages/db-schema/scripts/test-database-lease.mjs";

export interface IsolatedPostgresOptions {
  isolation?: "schema";
  /** 시험 풀의 최대 연결 수. */
  max?: number;
  /** 풀의 모든 연결에 거는 서버 설정(예: statement_timeout). search_path는 harness가 정한다. */
  connection?: Record<string, string | number>;
}

export interface IsolatedPostgres {
  /** search_path가 이 시험의 스키마인 풀. */
  sql: ReturnType<typeof postgres>;
  /** 새 연결도 같은 스키마를 보게 하는 접속 URL(`options=-csearch_path`). */
  url: string;
  /** 이 시험이 소유한 임시 스키마 이름. */
  schema: string;
  cleanup(): Promise<void>;
}

const SCHEMA_SQL_URL = new URL("../../packages/db-schema/sql/schema.sql", import.meta.url);

/**
 * schema.sql을 적용한 시험 전용 스키마를 가진 PostgreSQL.
 *
 * 실행 단위로 공유하는 DB에서 시험마다 임시 스키마를 만든다.
 */
export async function openIsolatedPostgres(options: IsolatedPostgresOptions = {}): Promise<IsolatedPostgres> {
  countHarness("isolated.full");
  const lease = await acquireFixture({ isolation: options.isolation });
  try {
    return await connectWithSchema(lease.url, lease.schema, options, lease.release);
  } catch (error) {
    await lease.release();
    throw error;
  }
}

async function connectWithSchema(
  baseUrl: string, clonedSchema: string | undefined,
  options: IsolatedPostgresOptions,
  releaseLease?: () => void,
): Promise<IsolatedPostgres> {
  const schema = clonedSchema ?? `isolated_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  if (!clonedSchema) {
    const bootstrap = postgres(baseUrl, { max: 1, idle_timeout: 1, onnotice: () => undefined });
    try {
      await waitForPostgres(bootstrap);
      await bootstrap.unsafe(`CREATE SCHEMA ${schema}`);
      await bootstrap.unsafe(`SET search_path TO ${schema}`);
      await bootstrap.unsafe(readFileSync(fileURLToPath(SCHEMA_SQL_URL), "utf8"));
      await installFixtureOwner(bootstrap);
    } catch (error) {
      if (!clonedSchema) await dropSchema(baseUrl, schema);
      throw error;
    } finally {
      await bootstrap.end({ timeout: 2 });
    }
  }

  const scopedUrl = new URL(baseUrl);
  scopedUrl.searchParams.set("options", `-csearch_path=${schema}`);
  const sql = postgres(baseUrl, {
    max: options.max,
    onnotice: () => undefined,
    connection: { ...options.connection, search_path: schema },
  });
  try {
    await waitForPostgres(sql);
  } catch (error) {
    await sql.end({ timeout: 2 });
    if (!clonedSchema) await dropSchema(baseUrl, schema);
    throw error;
  }
  return {
    sql,
    url: scopedUrl.toString(),
    schema,
    async cleanup() {
      try {
        await sql.end({ timeout: 2 });
      } finally {
        try {
          if (!clonedSchema) await dropSchema(baseUrl, schema);
        } finally {
          await releaseLease?.();
        }
      }
    },
  };
}

async function dropSchema(url: string, schema: string): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    await waitForPostgres(sql);
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  } finally {
    await sql.end({ timeout: 2 });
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
