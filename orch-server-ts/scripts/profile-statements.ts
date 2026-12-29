import postgres from "postgres";
import { topStatements } from "../src/runtime/top-statements.js";

if (!process.env.DATABASE_URL) {
  console.warn("DATABASE_URL required");
  console.log(JSON.stringify({ status: "unavailable" }));
} else {
  const sql = postgres(process.env.DATABASE_URL, {
    max: 1, connect_timeout: 5, onnotice: () => {},
    connection: { default_transaction_read_only: true, statement_timeout: 5000 },
  });
  try {
    console.log(JSON.stringify(await topStatements(query => sql.unsafe<{ query: string | null }[]>(query))));
  } finally {
    await sql.end();
  }
}
