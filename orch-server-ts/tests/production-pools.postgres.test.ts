import { EventReadRepository } from "../src/control_plane/repositories/event_read_repository.js";
import { createLiveCogitoSearchProvider } from "../src/runtime/live_cogito_search_provider.js";
import { decidePostgresTests } from "../../packages/db-schema/scripts/postgres-test-policy.mjs";
import Fastify from "fastify";
import { registerUiEventRoutes } from "../src/ui-events/ui_event_routes.js";
import { createLiveUiEventRepository } from "../src/runtime/live_ui_event_repository.js";
import { expect, it, vi } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createProductionSearchPool, createWorkstationSqlResolver, withLiveSearchDbConnection } from "../src/runtime/live_db_sql.js";

it.runIf(decidePostgresTests().backendAvailable)("reuses JIT-off backends, cancels an active read and recovers", async () => {
  const db = await openIsolatedPostgres({ max: 1 });
  const primary = createWorkstationSqlResolver(db.url);
  const pool = createProductionSearchPool(db.url);
  try {
    const sql = await primary.resolveSql();
    expect((sql as unknown as import("postgres").Sql).options).toMatchObject({ max: 20, idle_timeout: 60, max_lifetime: 1800 });
    const read = () => withLiveSearchDbConnection(pool, undefined, console.error,
      run => run(client => client`SELECT pg_backend_pid() AS pid, current_setting('jit') AS jit`));
    const first = await read();
    expect(first[0]?.jit).toBe("off");
    expect(await read()).toEqual(first);
    const a = await pool.open(2000);
    const b = await pool.open(2000);
    await expect(pool.open(30)).rejects.toThrow("deadline");
    await Promise.all([a.close(), b.close()]);
    const controller = new AbortController();
    const pending = withLiveSearchDbConnection(pool, controller.signal, console.error,
      run => run(client => client`SELECT pg_sleep(10) /* pool_abort */`));
    const rejected = expect(pending).rejects.toThrow("disconnected");
    await expect.poll(async () => (await db.sql`SELECT pid FROM pg_stat_activity WHERE state='active' AND query LIKE 'SELECT pg_sleep(10) /* pool_abort */%'`).length).toBe(1);
    controller.abort(new Error("disconnected"));
    await rejected;
    expect((await read())[0]?.jit).toBe("off");
    await expect.poll(async () => (await db.sql`SELECT pid FROM pg_stat_activity WHERE state='active' AND query LIKE 'SELECT pg_sleep(10) /* pool_abort */%'`).length).toBe(0);
  } finally {
    await Promise.all([primary.close(), pool.close()]);
    await db.cleanup();
  }
}, 60000);

it.runIf(decidePostgresTests().backendAvailable)("cancels blocked UI reads when the socket closes and reuses the primary connection", async () => {
  const db = await openIsolatedPostgres({ max: 1 });
  const primary = createWorkstationSqlResolver(db.url, 1);
  const app = Fastify();
  registerUiEventRoutes(app, {
    repository: createLiveUiEventRepository({ sqlResolver: primary }),
    resolveIdentity: () => ({ email: "owner@example.com", clientKind: "browser" }),
  });
  try {
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const sql = await primary.resolveSql();
    expect((sql as unknown as import("postgres").Sql).options.max).toBe(1);
    const before = await sql`SELECT pg_backend_pid() AS pid`;
    const pid = Number(before[0]?.pid);
    for (const path of ["/api/ui-events", "/api/ui-events/installs"]) {
      const url = origin + path + "?from=2026-09-20T00:00:00Z&to=2026-09-22T00:00:00Z";
      await db.sql.begin(async tx => {
        await tx`LOCK TABLE ui_events IN ACCESS EXCLUSIVE MODE`;
        const controller = new AbortController();
        const response = fetch(url, { signal: controller.signal }).catch(error => error.name);
        const blocked = async () => (await tx`
          SELECT pid FROM pg_locks WHERE pid = ${pid} AND NOT granted
        `).length;
        await expect.poll(blocked).toBe(1);
        controller.abort();
        expect(await response).toBe("AbortError");
        await expect.poll(blocked).toBe(0);
      });
      expect((await fetch(url)).status).toBe(200);
      expect(await sql`SELECT pg_backend_pid() AS pid`).toEqual(before);
    }
  } finally {
    await app.close();
    await primary.close();
    await db.cleanup();
  }
}, 60000);

it.runIf(decidePostgresTests().backendAvailable)("completes two expanded searches while the document index is cold", async () => {
  const db = await openIsolatedPostgres({ max: 1 });
  const pool = createProductionSearchPool(db.url);
  try {
    const provider = createLiveCogitoSearchProvider({ searchDbConnectionFactory: pool });
    const search = () => provider.search({
      q: "cold index", top_k: 10, search_session_id: false,
      include_turn_summaries: false, include_highlight: false, include_story: false,
      include_session_results: true, session_search_mode: "expanded",
      allowedFolderIds: ["a"], deadlineAt: Date.now() + 4000,
    });
    const results = await Promise.all([search(), search()]);
    for (const result of results) {
      expect(result.search_status?.session_sources?.session_document).toEqual({ status: "complete" });
    }
  } finally {
    await pool.close();
    await db.cleanup();
  }
}, 60000);

it.runIf(decidePostgresTests().backendAvailable)("removes aborted waiters without replacing a backend and rejects queued opens on close", async () => {
  const db = await openIsolatedPostgres({ max: 1 });
  const pool = createProductionSearchPool(db.url);
  try {
    const first = await pool.open(2000);
    const second = await pool.open(2000);
    const pid = await first.sql`SELECT pg_backend_pid() AS pid`;
    const controller = new AbortController();
    const waiting = withLiveSearchDbConnection(pool, controller.signal, console.error,
      run => run(sql => sql`SELECT 1`));
    const rejected = expect(waiting).rejects.toThrow("disconnected");
    controller.abort(new Error("disconnected"));
    await rejected;
    await first.close();
    const reused = await pool.open(2000);
    expect(await reused.sql`SELECT pg_backend_pid() AS pid`).toEqual(pid);
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const expired = expect(pool.open(2000)).rejects.toThrow("deadline");
      now.mockReturnValue(3000);
      await reused.close();
      await expired;
    } finally {
      now.mockRestore();
    }
    const last = await pool.open(2000);
    const setTimer = vi.spyOn(globalThis, "setTimeout");
    const clearTimer = vi.spyOn(globalThis, "clearTimeout");
    try {
      const queued = [pool.open(8000), pool.open(8000)];
      const timers = setTimer.mock.results.map(result => result.value);
      expect(timers).toHaveLength(2);
      const rejectedOnClose = queued.map(opening => expect(opening).rejects.toThrow("Search pool closed"));
      const closing = pool.close();
      await Promise.all(rejectedOnClose);
      for (const timer of timers) expect(clearTimer).toHaveBeenCalledWith(timer);
      await closing;
    } finally {
      setTimer.mockRestore();
      clearTimer.mockRestore();
    }
    await Promise.all([second.close(), last.close()]);
  } finally {
    await pool.close();
    await db.cleanup();
  }
}, 30000);

it.runIf(decidePostgresTests().backendAvailable)("leaves both SQL leases available while expanded search awaits reranking", async () => {
  const db = await openIsolatedPostgres({ max: 1 });
  const pool = createProductionSearchPool(db.url);
  let startRerank!: () => void;
  const rerankStarted = new Promise<void>(resolve => { startRerank = resolve; });
  let finishRerank!: (response: Response) => void;
  const rerankResponse = new Promise<Response>(resolve => { finishRerank = resolve; });
  try {
    await db.sql`INSERT INTO folders(id,name) VALUES ('rerank','Rerank')`;
    await db.sql`INSERT INTO sessions(session_id,folder_id,display_name,status,session_type)
      VALUES ('rerank-session','rerank','rerank needle','idle','claude')`;
    const provider = createLiveCogitoSearchProvider({
      searchDbConnectionFactory: pool,
      typesafeApiKey: "test",
      jevFetcher: async () => {
        startRerank();
        return rerankResponse;
      },
    });
    const search = provider.search({
      q: "rerank needle", top_k: 10, search_session_id: false,
      include_turn_summaries: false, include_highlight: false, include_story: false,
      include_session_results: true, session_search_mode: "expanded",
      allowedFolderIds: ["rerank"], deadlineAt: Date.now() + 5000,
    });
    try {
      await Promise.race([rerankStarted, Promise.resolve(search).then(() => {
        throw new Error("Search finished before reranking");
      })]);
      const held = await pool.open(1000);
      try {
        const rows = await withLiveSearchDbConnection(pool, undefined, console.error,
          run => run(sql => sql`SELECT 1 AS value`), Date.now() + 500);
        expect(rows).toEqual([{ value: 1 }]);
      } finally {
        await held.close();
      }
    } finally {
      finishRerank(Response.json({ answers: { c0: { noul: 0.9 } } }));
      await search;
    }
  } finally {
    await pool.close();
    await db.cleanup();
  }
}, 30000);

it.runIf(decidePostgresTests().backendAvailable)("serves event search while Cogito occupies both of its SQL slots", async () => {
  const db = await openIsolatedPostgres({ max: 1 });
  const cogitoPool = createProductionSearchPool(db.url);
  const readPool = createProductionSearchPool(db.url);
  try {
    const leases = await Promise.all([cogitoPool.open(2000), cogitoPool.open(2000)]);
    try {
      const events = new EventReadRepository(
        db.sql as unknown as ConstructorParameters<typeof EventReadRepository>[0], readPool,
      );
      await expect(events.searchEvents(
        "missing event", null, 10, null, AbortSignal.timeout(1000),
      )).resolves.toEqual([]);
    } finally {
      await Promise.all(leases.map(lease => lease.close()));
    }
  } finally {
    await Promise.all([cogitoPool.close(), readPool.close()]);
    await db.cleanup();
  }
}, 30000);
