// pg_stat_statements preserves comments and can retain unnormalized constants.
// Scan in lexical order so a comment delimiter in a string cannot end masking.
function queryShape(query: string): string {
  const other = "OTHER ?";
  const token = /--[^\r\n]*|\/\*|[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|\$(?:[a-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$|\$\d+|[a-z_\u0080-\uffff][\w$\u0080-\uffff]*|0(?:x[\da-f_]+|o[0-7_]+|b[01_]+)|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:e[+-]?[\d_]+)?|[^'"]/iy;
  let shape = "";
  while (token.lastIndex < query.length) {
    const part = token.exec(query)?.[0];
    if (!part) return other;
    if (part === "/*") {
      let depth = 1;
      while (depth) {
        if (token.lastIndex >= query.length) return other;
        const pair = query.slice(token.lastIndex, token.lastIndex + 2);
        if (pair === "/*") depth++;
        if (pair === "*/") depth--;
        token.lastIndex += pair === "/*" || pair === "*/" ? 2 : 1;
      }
      shape += " ";
    } else if (part.startsWith("--")) {
      shape += " ";
    } else if (part.startsWith("$") && part.endsWith("$")) {
      const end = query.indexOf(part, token.lastIndex);
      if (end < 0) return other;
      token.lastIndex = end + part.length;
      shape += "?";
    } else if (/^(?:[eE]?'|"|\d|\.\d)/.test(part)) {
      // Ambiguous quoting under nonstandard string settings. Fail closed.
      if (part.startsWith("'") && part.includes("\\'")) return other;
      shape += "?";
    } else {
      shape += part;
    }
  }
  shape = shape.trim().replace(/\s+/g, " ");
  return /^(SELECT|INSERT|UPDATE|DELETE|WITH|MERGE|CALL)\b/i.test(shape) ? shape : other;
}

export async function topStatements(read: (sql: string) => Promise<readonly { query: string | null }[]>) {
  try {
    const rows = await read(`
      SELECT queryid::text AS fingerprint, query,
             calls, total_exec_time, mean_exec_time, max_exec_time, rows
        FROM pg_stat_statements
       WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
       ORDER BY total_exec_time DESC LIMIT 20`);
    const statements = rows.map(({ query, ...metrics }) => ({ ...metrics, query: queryShape(query ?? "") }));
    return { status: "ok", statements };
  } catch {
    console.warn("PG statement profile unavailable");
    return { status: "unavailable" };
  }
}
