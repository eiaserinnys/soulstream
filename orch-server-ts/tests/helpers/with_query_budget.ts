import type postgres from "postgres";

// Use a dedicated, initialized test pool. Count driver executions, including
// transaction commands. Send one statement per call (no multi-command batches).
export function withQueryBudget(sql: postgres.Sql, { maxQueries }: { maxQueries: number }) {
  if (!Number.isSafeInteger(maxQueries) || maxQueries < 0) throw new RangeError("Invalid maxQueries");
  return async function measure<T>(work: () => Promise<T>): Promise<T> {
    const previous = sql.options.debug;
    const queries: string[] = [];
    sql.options.debug = (id, query, params, types) => {
      queries.push(query);
      if (typeof previous === "function") previous(id, query, params, types);
    };
    try {
      const result = await work();
      if (queries.length > maxQueries) {
        const list = queries.map((query, i) => `${i + 1}. ${query}`).join("\n");
        throw new Error(`${queries.length} queries exceeded limit ${maxQueries}\n${list}`);
      }
      return result;
    } finally {
      sql.options.debug = previous;
    }
  };
}
