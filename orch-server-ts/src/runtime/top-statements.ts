// Only an allowlisted verb and PostgreSQL's normalized query ID leave the DB.
// Even pg_stat_statements.query can contain literal utility SQL and comments.
export async function topStatements(read: (sql: string) => Promise<readonly unknown[]>) {
  try {
    const statements = await read(String.raw`
      SELECT queryid::text AS fingerprint,
             coalesce(substring(upper(ltrim(query)) from '^(SELECT|INSERT|UPDATE|DELETE|WITH|MERGE|CALL)\y'), 'OTHER') || ' ?' AS query,
             calls, total_exec_time, mean_exec_time, max_exec_time, rows
        FROM pg_stat_statements
       WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
       ORDER BY total_exec_time DESC LIMIT 20`);
    return { status: "ok", statements };
  } catch {
    console.warn("PG statement profile unavailable");
    return { status: "unavailable" };
  }
}
