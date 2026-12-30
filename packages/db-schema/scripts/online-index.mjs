// IF NOT EXISTS alone also succeeds for unrelated and invalid indexes.
async function indexState(sql, { index, table, column }) {
  const [row] = await sql`
    SELECT i.indisvalid, pg_get_indexdef(i.indexrelid) =
      format('CREATE INDEX %I ON public.%I USING gin (%I gin_trgm_ops)',
             ${index}::text, ${table}::text, ${column}::text) AS matches
    FROM pg_class c
    LEFT JOIN pg_index i ON i.indexrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ${index}
  `;
  if (row && !row.matches) throw new Error(`Conflicting online index: ${index}`);
  return row;
}

export async function buildOnlineIndexes(sql, operations) {
  for (const operation of operations) {
    const { index, statement } = operation;
    if (!index) {
      await sql.unsafe(statement);
      continue;
    }
    const existing = await indexState(sql, operation);
    if (existing?.indisvalid) continue;
    if (existing) await sql`DROP INDEX CONCURRENTLY public.${sql(index)}`;
    await sql.unsafe(statement);
    if (!(await indexState(sql, operation))?.indisvalid) {
      throw new Error(`Invalid online index: ${index}`);
    }
  }
}
