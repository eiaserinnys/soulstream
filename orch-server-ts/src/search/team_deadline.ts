import { runPoolQuery, type LiveSearchPendingQuery } from "../runtime/live_db_sql.js";
import type postgres from "postgres";
import type { SqlClient } from "../control_plane/control_plane_types.js";

// Keep the timeout local to the transaction so a shared connection is reusable.
export function withSearchDeadline<T extends readonly Record<string, unknown>[]>(
  sql: SqlClient,
  deadlineAt: number,
  signal: AbortSignal | undefined,
  run: (tx: postgres.TransactionSql<any>) => LiveSearchPendingQuery<T>,
) {
  signal?.throwIfAborted();
  return sql.begin(async (tx) => {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw new Error("Search deadline reached");
    await tx`SELECT set_config('statement_timeout',${String(remaining)},true)`;
    return runPoolQuery(signal, () => run(tx), console.error);
  });
}
