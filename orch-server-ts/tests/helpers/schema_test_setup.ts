import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type postgres from "postgres";

type TestSql = ReturnType<typeof postgres>;

const SCHEMA_URL = new URL("../../../packages/db-schema/sql/schema.sql", import.meta.url);
let cachedSchema: string | undefined;

export function readCurrentSchemaSql(): string {
  cachedSchema ??= readFileSync(fileURLToPath(SCHEMA_URL), "utf8");
  return cachedSchema;
}

export async function installCurrentSchema(sql: TestSql): Promise<void> {
  await sql.unsafe(readCurrentSchemaSql());
  await installFixtureOwner(sql);
}

export async function installCurrentAuditSchema(sql: TestSql): Promise<void> {
  await sql.unsafe(requireMatch(
    /CREATE TABLE IF NOT EXISTS audit_entries \([\s\S]*?SELECT ensure_audit_entries_partition\(now\(\)\);/,
    "partitioned audit log and its setup functions",
  ));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function requireMatch(pattern: RegExp, what: string): string {
  const matched = readCurrentSchemaSql().match(pattern)?.[0];
  if (!matched) throw new Error(`schema.sql is missing ${what}`);
  return matched;
}

export function currentTableDdl(table: string): string {
  return requireMatch(
    new RegExp(`CREATE TABLE IF NOT EXISTS ${escapeRegExp(table)} \\([\\s\\S]*?\\n\\);`),
    `table ${table}`,
  );
}

export function currentIndexDdl(index: string): string {
  return requireMatch(
    new RegExp(`CREATE (?:UNIQUE )?INDEX IF NOT EXISTS ${escapeRegExp(index)}\\s[^;]*;`),
    `index ${index}`,
  );
}

export function currentFunctionDdl(name: string): string {
  return requireMatch(
    new RegExp(`CREATE OR REPLACE FUNCTION ${escapeRegExp(name)}\\([\\s\\S]*?\\n\\$\\$;`),
    `function ${name}`,
  );
}

export async function installCurrentObjects(
  sql: TestSql,
  objects: { tables?: string[]; indexes?: string[]; functions?: string[] },
): Promise<void> {
  for (const table of objects.tables ?? []) await sql.unsafe(currentTableDdl(table));
  for (const index of objects.indexes ?? []) await sql.unsafe(currentIndexDdl(index));
  for (const name of objects.functions ?? []) await sql.unsafe(currentFunctionDdl(name));
}

export async function upsertSystemSetting(
  sql: TestSql,
  key: string,
  value: Record<string, unknown>,
): Promise<void> {
  await sql`
    INSERT INTO system_settings(setting_key, value, updated_by)
    VALUES (${key}, ${sql.json(value as Parameters<typeof sql.json>[0])}, 'test')
    ON CONFLICT (setting_key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`;
}

export async function installFixtureOwner(sql: TestSql) {
  await sql.unsafe(readFileSync(new URL("../tests/fixtures/owner.sql", SCHEMA_URL), "utf8"));
}

export async function resetRoundtripFixtures(sql: TestSql): Promise<void> {
  // Audit entries and their partitions are append-only, even in a disposable schema.
  const tables = await sql<{ tablename: string }[]>`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = current_schema()
      AND tablename NOT IN (
        SELECT relname
        FROM pg_partition_tree(to_regclass(format('%I.audit_entries', current_schema()))) AS audit
        JOIN pg_class ON pg_class.oid = audit.relid
      )
  `;
  const identifiers = tables.map(({ tablename }) => '"' + tablename.replaceAll('"', '""') + '"');
  await sql.unsafe(`TRUNCATE ${identifiers.join(",")} RESTART IDENTITY CASCADE`);
}
