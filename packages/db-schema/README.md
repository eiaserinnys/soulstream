# Online PostgreSQL migrations

For existing public tables, put only statements in the following format in a
checksummed migration file. The runner recognizes the whole file. Use ASCII
double-quoted identifiers (letters, digits and underscores, no leading digit,
at most 63 characters), the explicit public schema and one text column per
GIN index. Separate statements with semicolons. Omit comments.

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE INDEX CONCURRENTLY IF NOT EXISTS "example_body_idx"
  ON public."example" USING gin ("body" gin_trgm_ops);
```

Use a migration role that owns the table and can install pg_trgm in public.
Online statements run in manifest order before the transactional batch, under
the same advisory lock. They must be independent of pending transactional
changes. Keep the equivalent extension and ordinary index in the canonical
schema for fresh installs. Other migration files retain their normal gates.

Retry the same release after interruption. The runner checks the definition,
reuses a valid index and drops a matching invalid index concurrently before
rebuilding. A name conflict, permission failure or unrelated inventory change
stops the release. Ordinary changes and ledger entries commit together.

Run the Docker-backed contract test with
`node --test tests/online-migrations.test.mjs` from this package.
