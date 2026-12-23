import { readFile } from "node:fs/promises";

import { vi } from "vitest";

import type { SqlClient } from "../src/control_plane/control_plane_types.js";
import type {
  EventIngressQuerySql,
  EventIngressSql,
} from "../src/node/event_ingress_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";

export type SqlCall = { text: string; values: unknown[] };

export type SqlRowsFor = (
  text: string,
  values: unknown[],
) => readonly Record<string, unknown>[];

export function normalizeSql(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function resolverFor(sql: LivePostgresSql) {
  return {
    resolveSql: vi.fn(async () => sql),
    close: vi.fn(async () => undefined),
  };
}

export function createSqlHarness(
  rowsFor: SqlRowsFor = () => [],
  options: { helpers?: boolean } = {},
) {
  const calls: SqlCall[] = [];
  const sqlCall = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    calls.push({ text, values });
    return rowsFor(text, values);
  });
  const sql = (options.helpers === true
    ? Object.assign(sqlCall, {
        json: (value: unknown) => value,
        array: (values: readonly unknown[]) => values,
        begin: async <T>(callback: (transaction: LivePostgresSql) => Promise<T>) =>
          await callback(sqlCall as unknown as LivePostgresSql),
      })
    : sqlCall) as unknown as LivePostgresSql;

  return {
    sql,
    calls,
    normalizedCalls: () => calls.map((call) => normalizeSql(call.text)),
  };
}

export function createSequentialSqlHarness(
  results: readonly (readonly Record<string, unknown>[])[],
  options: { json?: boolean } = {},
) {
  const calls: SqlCall[] = [];
  const query = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join("?"), values });
    return results[calls.length - 1] ?? [];
  });
  const json = vi.fn((value: unknown) => value);
  const sql = (options.json === true ? Object.assign(query, { json }) : query) as unknown as LivePostgresSql;
  return { sql, calls, json };
}

export function createFakeSql(
  execute: (text: string, values: unknown[]) => readonly Record<string, unknown>[],
): { sql: SqlClient; calls: SqlCall[] } {
  const calls: SqlCall[] = [];
  const query = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    calls.push({ text, values });
    return execute(text, values);
  }) as unknown as SqlClient;
  const extended = query as unknown as {
    begin<T>(callback: (sql: SqlClient) => Promise<T>): Promise<T>;
    array(values: unknown[]): unknown[];
    json(value: unknown): unknown;
  };
  extended.begin = vi.fn(async <T>(callback: (sql: SqlClient) => Promise<T>) =>
    await callback(query)) as never;
  extended.array = (values) => values;
  extended.json = (value) => value;
  return { sql: query, calls };
}

export function createEventIngressFakeSql(
  execute: (
    text: string,
    values: unknown[],
  ) => Promise<readonly Record<string, unknown>[]>,
): EventIngressSql {
  const json = vi.fn((value: unknown) => ({ __jsonParameter: value }));
  const query = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    await execute(strings.join("?"), values)) as EventIngressQuerySql;
  const begin = vi.fn(
    async <T>(callback: (sql: EventIngressQuerySql) => Promise<T>) =>
      await callback(Object.assign(query, { json }) as EventIngressQuerySql),
  );
  return Object.assign(query, { begin, json }) as EventIngressSql;
}

export function createTransactionalSqlHarness(rowsFor: SqlRowsFor = () => []) {
  return createSqlHarness(rowsFor, { helpers: true });
}

export function extractSchemaBlock(schemaSql: string, pattern: RegExp): string {
  const match = schemaSql.match(pattern);
  if (match === null) throw new Error(`schema block not found: ${pattern}`);
  return match[0];
}

const SCHEMA_BLOCKS = {
  externalAccessGrants: /CREATE TABLE IF NOT EXISTS external_access_grants \([\s\S]*?\n\);/,
  externalInputReceipts: /CREATE TABLE IF NOT EXISTS external_input_receipts \([\s\S]*?\n\);/,
  externalReplies: /CREATE TABLE IF NOT EXISTS external_replies \([\s\S]*?\n\);/,
  externalRepliesFinalIndex: /CREATE UNIQUE INDEX IF NOT EXISTS uq_external_replies_final[\s\S]*?;/,
  sessionDeliveries: /CREATE TABLE IF NOT EXISTS session_deliveries \([\s\S]*?\n\);/,
  steeringDeliveryInvokers: /CREATE TABLE IF NOT EXISTS steering_delivery_invokers \([\s\S]*?\n\);/,
  sessionDeliveriesAggregateState:
    /ALTER TABLE session_deliveries\n    ADD COLUMN IF NOT EXISTS aggregate_state[\s\S]*?;/,
  sessionDeliveriesAggregateStateCheck:
    /ALTER TABLE session_deliveries\n    ADD CONSTRAINT session_deliveries_aggregate_state_check[\s\S]*?;/,
  sessionDeliveryAttempts: /CREATE TABLE IF NOT EXISTS session_delivery_attempts \([\s\S]*?\n\);/,
  sessionDeliveryRelationConsumptions:
    /CREATE TABLE IF NOT EXISTS session_delivery_relation_consumptions \([\s\S]*?\n\);/,
  nodeCredentials: /CREATE TABLE IF NOT EXISTS node_credentials \([\s\S]*?\n\);/,
} as const;

export type SchemaBlockName = keyof typeof SCHEMA_BLOCKS;

export const EXTERNAL_DELIVERY_SCHEMA_BLOCKS: readonly SchemaBlockName[] = [
  "externalAccessGrants",
  "externalInputReceipts",
  "externalReplies",
  "externalRepliesFinalIndex",
  "sessionDeliveries",
  "steeringDeliveryInvokers",
  "sessionDeliveriesAggregateState",
  "sessionDeliveriesAggregateStateCheck",
  "sessionDeliveryAttempts",
  "sessionDeliveryRelationConsumptions",
];

export async function applyUsersAndSchemaBlocks(
  sql: { unsafe(query: string): PromiseLike<unknown> },
  blocks: readonly SchemaBlockName[],
): Promise<void> {
  const schemaSql = await readFile(
    new URL("../../packages/db-schema/sql/schema.sql", import.meta.url),
    "utf8",
  );
  await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID UNIQUE NOT NULL DEFAULT gen_random_uuid(),
        email TEXT PRIMARY KEY,
        display_name TEXT,
        is_admin BOOLEAN NOT NULL DEFAULT FALSE,
        allowed_folder_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_by TEXT
      );
    `);
  for (const block of blocks) {
    await sql.unsafe(extractSchemaBlock(schemaSql, SCHEMA_BLOCKS[block]));
    if (block === "externalAccessGrants") await sql.unsafe("ALTER TABLE external_access_grants ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id)");
  }
}
