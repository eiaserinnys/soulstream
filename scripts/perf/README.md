# Manual performance checks

Run these commands from the repository root.

- After installing workspace dependencies, run `node scripts/perf/audit-n-plus-one.mjs` to list candidate repeated queries and broad store subscriptions with file and line numbers. Run its tests with `node --test scripts/perf/audit-n-plus-one.test.mjs`.
- With a portrait Android test device connected via ADB and a populated list open, run `bash scripts/perf/native-flatlist.sh <android-package> <chat|board> [output-path]`. The script prints the report path and defaults to a temporary file under `/tmp`.
- With Playwright Chromium installed, run `corepack pnpm --dir unified-dashboard exec node tests/perf/trace.mjs` for the web trace. Set `CHROMIUM_PATH` to use a specific Chromium binary.
