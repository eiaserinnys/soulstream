const UPDATE_SET = /UPDATE\s+cards\s+SET\s+([\s\S]*?)(?:\bWHERE\b|\bRETURNING\b|`)/g;

/** State columns assigned by a literal `UPDATE cards SET ...` in the given source text. */
export function stateColumnsAssignedByDirectSql(source: string, stateColumns: readonly string[]): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(UPDATE_SET)) {
    const clause = match[1]!;
    if (clause.trimStart().startsWith('${')) continue;
    for (const column of stateColumns) if (new RegExp(`(?:^|[\\s,])${column}\\s*=(?!=)`).test(clause)) found.add(column);
  }
  return [...found].sort();
}

/** True when the source builds the SET list of `UPDATE cards` from an object at run time. */
export function setsCardsDynamically(source: string): boolean {
  return /UPDATE\s+cards\s+SET\s+\$\{/.test(source);
}
