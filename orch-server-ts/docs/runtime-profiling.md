# Runtime baseline

Set `SOUL_PROFILE_DIR` to an existing private absolute directory for each process being measured. Leave it unset to install no hooks, timers or exit listeners. Ensure the session runner inherits it. No HTTP route is added.

Each minute and on normal close, read `<service>-<pid>.jsonl` for orch, soul, mcp and runner. Times are epoch milliseconds, CPU values are cumulative microseconds, route and event-loop percentiles are interval milliseconds, and memory is in bytes. Idle loop delay reads about 20 ms because the sampling interval is 20 ms. A null loop histogram means no samples yet. A null PSS means Linux smaps_rollup was unavailable. Subtracting V8 physical heap from RSS or PSS estimates residual memory, including code and shared mappings. This cannot identify exact native allocations. Do not average interval percentiles.

Create an empty `<service>-<pid>.snapshot` file beside the log to request heap space totals on the next flush. A successful write consumes the marker. A warning indicates an unavailable sample. Object graphs are deliberately excluded because they contain credentials and user content.

For a PostgreSQL baseline run `corepack pnpm --dir orch-server-ts exec tsx scripts/profile-statements.ts` with the database URL supplied through DATABASE_URL. Save the output at the beginning and end of the window. Statistics are cumulative since the database last reset them. Match the normalized fingerprint to queryid in the database. The helper reads normalized SQL locally and exports statement structure with numbered parameters intact. It strips comments, masks quoted values, quoted identifiers and numeric literals, and emits `OTHER ?` for unsupported statements or ambiguous quoting. The helper never installs extensions or resets counters.

For a test run set `SOUL_PG_COUNT_FILE` to a fresh absolute local filename shared by the Vitest workers. Run `sort "$SOUL_PG_COUNT_FILE" | uniq -c` after exit. Each line counts one harness invocation, including unsuccessful setup. Discard the count if a write warning occurred.

After merge the deployer checks healthy serving and compares CPU time per request under matched traffic with profiling off and on before starting the 24-hour baseline. The local recording microbenchmark does not establish that live result.
