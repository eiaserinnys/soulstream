# Local dev-loop benchmark

Use Node 24 on Linux/WSL with Git, procps, Docker and a local
`postgres:17-alpine` image. Supply four distinct disposable, clean worktrees
at the same commit, created beforehand with the worktree manager. The script
never creates or removes checkouts. Run from the workspace root in Bash.
Set A, B, C and D to those paths, with the benchmark script in A.

```bash
for tree in "$A" "$B" "$C" "$D"; do
  corepack pnpm@10.32.1 --dir "$tree" install --frozen-lockfile --prod=false
done
for tree in "$A" "$B"; do
  npm --prefix "$tree/soul-app" ci --include=dev
done
bench="$A/scripts/perf/bench-dev-loop.mjs"
node --test "$A/scripts/perf/bench-dev-loop.test.mjs"
node "$bench" --dry-run
node "$bench" --state cold --out .local/artifacts/before.json "$A" "$B" "$C" "$D"
node "$bench" --state warm --only C1,C2 --out .local/artifacts/mixes.json "$A" "$B" "$C" "$D"
```

Use `--only C1` or `--only C2` with a fresh output name to isolate a mix.
Repeat the same plan, worktree order, host settings and cache preparation
on the comparison revision with a new output name. State describes cache
conditions at the start of the plan. Use cold for fresh installations and
warm for repeat runs. No OS caches are flushed. Keep other builders idle.

The default order is full soul-app Jest (two workers, all discovered suites),
orch tsc --noEmit with one temporary source file, orch tsup including the
configured declaration step, then both mixes. C1 runs tsc in A and tsup in B.
C2 runs full Jest in A and B. Each mix loops two PostgreSQL-backed Vitest files
per tree with two workers against four separate disposable local databases
from the shared PostgreSQL test harness.
The last Vitest batches finish before timing stops. Ctrl+C stops the job
groups, removes the temporary source and removes owned containers. Completed
rows are saved after each run. Child output goes to stderr.

PSS sums Linux smaps_rollup Pss across the spawned workload sessions every
roughly 500 ms. Docker daemons and database processes outside those groups
are included in guest metrics only. Guest RAM is MemTotal minus MemAvailable.
Swap growth uses peak SwapUsed above the starting value, even if later freed.
CPU core-seconds and peak interval active cores use guest /proc/stat busy
ticks, including other services. Compare timestamps against host activity.

## Optional thresholds

By default, a successful measurement exits with status 0 and prints and
saves JSON. Workload or benchmark failures return a nonzero status.

Pass `--max-memory-gib`, `--max-swap-growth-gib` or `--max-cores` to check
peak guest RAM, peak swap growth or peak interval active cores. Each supplied
limit applies to every measured row. A value equal to the limit passes. A
value above it produces a diagnostic and a nonzero exit status. Measurements
are still saved and printed.

## Optional Windows capture

Start this in Windows PowerShell before the Linux run and interrupt with
Ctrl+C afterward. Save separate CSVs for before and after. Match UTC times
to JSON timestamps and wall durations. WorkingSetPrivate is in bytes.

```powershell
while ($true) {
  Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Filter "Name='VmmemWSL'" |
    Select-Object @{Name='UTC';Expression={[DateTime]::UtcNow.ToString('o')}},WorkingSetPrivate |
    Export-Csv -Append -NoTypeInformation "$HOME/vmmem-before.csv"
  Start-Sleep 1
}
```
