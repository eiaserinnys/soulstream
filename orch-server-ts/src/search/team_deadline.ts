import { runPoolQuery } from "../runtime/live_db_sql.js";
import type postgres from "postgres";
import type { SqlClient } from "../control_plane/control_plane_types.js";

type SearchTransaction = (strings: TemplateStringsArray, ...values: any[]) => unknown;

type SearchQueryRunner = <T extends readonly Record<string, unknown>[]>(createQuery: () => Promise<T>) => Promise<T>;

export const MCP_SEARCH_TIMEOUT_MS = 14_000;

// Keep the timeout local to the transaction so a shared connection is reusable.
export function withSearchDeadline<T extends readonly Record<string, unknown>[]>(
  sql: SqlClient,
  deadlineAt: number,
  signal: AbortSignal | undefined,
  run: (tx: postgres.TransactionSql<any>, query: SearchQueryRunner) => Promise<T>,
): Promise<T>;
export function withSearchDeadline<T, Transaction extends SearchTransaction>(
  sql: { begin: <Result>(run: (tx: Transaction) => Promise<Result>) => Promise<Result> },
  deadlineAt: number,
  signal: AbortSignal | undefined,
  run: (tx: Transaction, query: SearchQueryRunner) => Promise<T>,
): Promise<T>;
export function withSearchDeadline<T, Transaction extends SearchTransaction>(
  sql: { begin: <Result>(run: (tx: Transaction) => Promise<Result>) => Promise<Result> },
  deadlineAt: number,
  signal: AbortSignal | undefined,
  run: (tx: Transaction, query: SearchQueryRunner) => Promise<T>,
) {
  signal?.throwIfAborted();
  return sql.begin(async (tx) => {
    signal?.throwIfAborted();
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw Object.assign(new Error("Search deadline reached"), { code: "57014" });
    await tx`SELECT set_config('statement_timeout',${String(remaining)},true)`;
    return run(tx, (createQuery) => runPoolQuery(signal, createQuery, console.error));
  });
}
