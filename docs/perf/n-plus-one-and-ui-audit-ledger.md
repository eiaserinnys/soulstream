# Query and UI audit

Base `8d8e17b12`. Ranked by growth with input size and frequency of the interaction. Priorities are hypotheses until correlated with endpoint p99 from P0.2. No production code changed.

## Inventory and priorities

The tracked inventory in `scripts/audit-n-plus-one.json` contains 827 candidate expressions from 3,506 tracked JS/TS files in the seven source roots, excluding declarations and tests. Counts include local getters, retries and in-memory reads. They are not counts of confirmed defects.

1. **orch-server-ts/src (410)**. P3B.4–7 should measure these four cardinality drivers separately. In `owned-agents/service.ts` list runs one keys lookup per agent in parallel. In `board/move_access_loss.ts:51` two initial reads precede serial readFolderGrants per user. The inner subject walk is local. In `cards/card_control_plane_service.ts#resolveReferences` card numbers are already deduplicated and fetched together, but each allowed session ordinal triggers findCardSessionByOrdinal, even for repeated references. In `page/page_repository_projection.ts` block inserts grow with projection size. Compare 2 and 20 agents, users, session references and blocks respectively, preserving ordering and visibility. Also check repeated idempotency lookups in page_repository.ts and grant reads in admin/handover.ts and atom/atom_permission_import.ts against actual traffic.
   Fixed fan-out belongs in a separate latency investigation. The four-way sessions/reports/questions/comments read in cards/card_reference_repository.ts and three-way projection in cards/control_plane/card_repository_read.ts have fixed branch counts. Measure serial stages on the critical path separately from parallel work. The board_handlers.ts profilesByNode cache reuses a promise per distinct node. Do not batch it again.
2. **unified-dashboard/client (88)**. Re-rendering ReadOnlyCardList with one changed card costs more per typical update than appending to the memoized chat rows below. Profile the row props first in P3B.9a. In P3B.9b preserve the reconnect recovery in v3/use-v3-live-data-plane.ts. v3-live-invalidation-plane.ts emits card and conditionally card_stale, so count active listeners before narrowing.
3. **packages/soul-ui/src (63)**. hooks/useSessionStreamCacheSync.ts reconciles session pages and invalidates non-ids session queries after a changed catalog. Each active matching observer key can add a request. Preserve the equality shortcut and ids exclusion. ChatMessageItem memoization limits steady updates, while initial mounting of hundreds of rows dominates the trace.
4. **soul-app/src (98)**. Five broad useSettingsStore calls in components/planner/{CardComposer,CardCreateSheet,ExecutionSelectionSheet,TodayCardComposer}.tsx and screens/SettingsContent.tsx. Select only consumed fields in P3B.9a. Measure CardDeskList inline renderItem and ChatEventList callback separately before changing virtualization.
5. **soul-server-ts/src (167)**. SQLite is local. upstream/control_inbox_store.ts:217–227 selects pending rows and runs prepared claims per row. runner/sqlite_intervention_receipt.ts:68,121 runs prepared writes per intervention ID. Measure transaction duration and batch size before combining writes, retaining lease and per-ID results. Separate startup schema loops in sqlite_runner_lifecycle_schema.ts and listener callbacks in sqlite_event_outbox.ts from repeated database work.
6. **chrome-extension/src (1)**. content-script.ts clones and scans the DOM with querySelectorAll during extraction. Measure large pages per invocation. options_effort.ts fetches presets and agents in a fixed pair per scope, options.ts validates a URL. background.ts getMessage is local translation.
7. **soul-desktop/src (0)**. App.tsx navigates to the dashboard and inherits its webview costs. utils/url.ts check_server and utils/origin.ts set_dashboard_origin are direct launcher IPC per operation. No per-card IPC loop found.

## Guardrails

Run `node --test scripts/audit-n-plus-one.test.mjs` and `node scripts/audit-n-plus-one.mjs` from the root after frozen workspace install. Workspace validation runs both. The TypeScript syntax scan tracks loop and callback calls by file, normalized expression and multiplicity. It cannot follow arbitrary aliases or distinguish all local helpers from SQL. Inspect `--inventory` output when removing entries after fixes. Delete corresponding occurrences in the tracked JSON in the same PR. Never regenerate it wholesale to silence CI. Review any exception individually.

Use `await withQueryBudget(sql, { maxQueries: 2 })(() => repository.list())` on an initialized isolated postgres.js pool. The driver debug callback observes executions including transaction commands. Do not overlap measurements on one pool or send compound simple-query strings. The failure lists statements without bound values.

## Offline Chromium baseline

Outside the four-worktree run, execute `corepack pnpm --dir unified-dashboard exec node tests/perf/trace.mjs` with Playwright Chromium installed. CHROMIUM_PATH can select a local binary (headless shell revision 1260 here). Loopback Vite development build, default 1280 × 720, synthetic data, real components and hooks. Raw samples and ordered HTTP requests are in [web-audit.jsonl](web-audit.jsonl). One run, milliseconds, nearest-rank percentiles. React actualDuration measures commit render work. Chromium requestAnimationFrame intervals include scheduling and mount and do not establish compositor presentation times.

| Fixture | React mount | Later commits, median / p95 | Frame intervals, median / p95 / max |
| :-- | --: | --: | --: |
| 120 board cards, one title changed per tick | 30.6 | 21 commits, 2.5 / 13.2 | 21 intervals, 16.7 / 33.3 / 33.4 |
| 500 chat events plus 21 incremental assistant rows | 332.4 | 39 commits, 0.9 / 2.2 | 21 intervals, 16.7 / 16.8 / 383.3 |

The harness renders ReadOnlyCardList and ChatMessageItem directly. It isolates row work from full navigation and transport. useV3LiveDataPlane mounts useSessionListProvider and useSessionStreamCacheSync. A local HTTP EventSource delivers named events 750 ms apart. One synthetic active sessions observer probes invalidation. Mount issued GET /api/sessions?audit=active, the needs_review list and /api/sessions/stream?limit=50. Initial stream_meta caused zero requests. catalog_updated caused one active sessions GET. Identical replay caused zero. The second stream_meta caused one needs_review GET. This measures one active query configuration, not every listener combination.

## Native FlatList capture pending

No accessible adb, emulator or xcrun on this Linux host. No native timing is inferred from Chromium.

1. Outside P0.1, use an isolated Android profiling build with local fixtures and network disabled. Record device, OS, refresh rate, build and commit. Load 500 distinct plain assistant events into ChatEventList.tsx and 120 running cards into CardDeskList.tsx. Verify list data counts before scrolling. Start at the middle of each portrait list.
2. With one authorized test device, run `bash scripts/perf/native-flatlist.sh PACKAGE chat` and then on the card screen `bash scripts/perf/native-flatlist.sh PACKAGE board`. Repeat three times per screen from the same position. The script resets app gfxinfo counters and saves framestats after five paired 600 ms swipes. Report UI frame completion minus intended vsync for valid rows in ms, median/p95 and jank count against the device refresh period.
3. On a separate identical pass record JS requestAnimationFrame timestamp gaps on the RN JS thread and export React Native DevTools Profiler commits for each list subtree (mount and update actualDuration separately). Report JS gaps and React duration independently from Android frames. On iOS use Instruments Animation Hitches for UI frames with the same data and gestures. Keep traces with device metadata.
