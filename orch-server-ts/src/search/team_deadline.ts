import type postgres from "postgres";
import type { SqlClient } from "../control_plane/control_plane_types.js";

// Keep the timeout local to the transaction so a shared connection is reusable.
export function withSearchDeadline<T>(
  sql: SqlClient,
  deadlineAt: number,
  run: (tx: postgres.TransactionSql<any>) => Promise<T>,
) {
  return sql.begin(async (tx) => {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw new Error("Search deadline reached");
    await tx`SELECT set_config('statement_timeout',${String(remaining)},true)`;
    return run(tx);
  });
}
