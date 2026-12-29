import { countHarness } from "../../../packages/db-schema/scripts/count-harness.mjs";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { acquireTestDatabase } from "../../../packages/db-schema/scripts/test-database-lease.mjs";

export interface TestDatabaseLease {
  url: string;
  cleanup: () => Promise<void>;
}

export function hasTestDatabaseResource(): boolean {
  return Boolean(process.env.TEST_DATABASE_URL?.trim())
    || spawnSync("docker", ["--version"], { stdio: "ignore" }).status === 0;
}

export async function provisionTestDatabase({
  prefix,
  dockerUser,
  dockerPassword,
  dockerDatabase,
}: {
  prefix: string;
  dockerUser: string;
  dockerPassword: string;
  dockerDatabase: string;
}): Promise<TestDatabaseLease> {
  countHarness("scripts.database");
  assertSafeTestDatabaseName(dockerDatabase);
  const lease = await acquireTestDatabase({
    user: dockerUser, password: dockerPassword, database: dockerDatabase,
  });
  if (lease.owned) return { url: lease.url, cleanup: async () => lease.release() };
  return await provisionDatabaseOnServer(lease.controlUrl, prefix);
}

function assertSafeTestUrl(value: string): URL {
  const url = new URL(value);
  assertSafeTestDatabaseName(url.pathname.slice(1));
  return url;
}

function assertSafeTestDatabaseName(name: string): void {
  const database = name.toLowerCase();
  if (!/^[a-z0-9_]+$/.test(database)
    || !database.includes("test")
    || ["atom_db", "reverie", "soulstream", "serendipity"].some((name) =>
      database.includes(name))) {
    throw new Error(`unsafe TEST_DATABASE_URL database name: ${database}`);
  }
}

async function provisionDatabaseOnServer(value: string, prefix: string) {
  const base = assertSafeTestUrl(value);
  const safePrefix = prefix.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 24);
  const database = `${base.pathname.slice(1)}_${safePrefix}_${process.pid}_`
    + randomUUID().replaceAll("-", "").slice(0, 12);
  const adminUrl = new URL(base);
  adminUrl.pathname = "/postgres";
  const admin = postgres(adminUrl.toString(), { max: 1, idle_timeout: 1 });
  try {
    await admin.unsafe(`CREATE DATABASE "${database}"`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  const databaseUrl = new URL(base);
  databaseUrl.pathname = `/${database}`;
  return {
    url: databaseUrl.toString(),
    cleanup: async () => await dropTestDatabase(adminUrl, database),
  };
}

async function dropTestDatabase(adminUrl: URL, database: string): Promise<void> {
  const cleanupSql = postgres(adminUrl.toString(), { max: 1, idle_timeout: 1 });
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      // 공유 시험 DB 서버에서는 비 superuser 역할이 다른 역할의 세션을 종료할
      // 수 없다(autovacuum 작업자 포함). 그래서 종료는 우리 역할의 세션에만
      // 하고, DROP은 남은 세션이 빠지기를 잠깐 기다렸다가 다시 시도한다.
      await cleanupSql`
        SELECT pg_terminate_backend(pid)
        FROM pg_stat_activity
        WHERE datname = ${database}
          AND pid <> pg_backend_pid()
          AND usename = current_user
      `;
      try {
        await cleanupSql.unsafe(`DROP DATABASE IF EXISTS "${database}"`);
        return;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code !== "55006" || attempt === 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  } finally {
    await cleanupSql.end({ timeout: 5 });
  }
}
