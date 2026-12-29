import { createLiveCogitoSearchProvider } from "../src/runtime/live_cogito_search_provider.js";
import { decidePostgresTests } from "../../packages/db-schema/scripts/postgres-test-policy.mjs";
import Fastify from "fastify";
import { registerUiEventRoutes } from "../src/ui-events/ui_event_routes.js";
import { createLiveUiEventRepository } from "../src/runtime/live_ui_event_repository.js";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { createProductionSearchPool, createWorkstationSqlResolver, withLiveSearchDbConnection } from "../src/runtime/live_db_sql.js";

it.runIf(decidePostgresTests().backendAvailable)("reuses JIT-off backends, cancels an active read and recovers", async () => {
  const db = await openIsolatedPostgres({ max: 1 });
  const primary = createWorkstationSqlResolver(db.url);
  const pool = createProductionSearchPool(db.url);
  try {
    const sql = await primary.resolveSql();
    expect((sql as unknown as import("postgres").Sql).options).toMatchObject({ max: 12, idle_timeout: 60, max_lifetime: 1800 });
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
