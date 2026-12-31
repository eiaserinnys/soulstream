import { expect, test, vi, afterEach, afterAll } from "vitest";
import Fastify from "fastify";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startProfile } from "../../packages/runtime-profile.mjs";
import { countHarness } from "../../packages/db-schema/scripts/count-harness.mjs";
import { profileHttp } from "../src/runtime/profile.js";
import { topStatements } from "../src/runtime/top-statements.js";

const dir = mkdtempSync(join(tmpdir(), "runtime-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

test("disabled installs no hooks or sampler", () => {
  vi.stubEnv("SOUL_PROFILE_DIR", "");
  const app = Fastify();
  const hook = vi.spyOn(app, "addHook");
  profileHttp(app);
  expect(hook).not.toHaveBeenCalled();
  expect(startProfile("runner")).toBeUndefined();
});

test("completed requests use templates, numeric snapshot and loop samples only", async () => {
  vi.stubEnv("SOUL_PROFILE_DIR", dir);
  const app = Fastify();
  profileHttp(app);
  app.get("/users/:id", async () => "ok");
  await app.inject("/users/secret?key=secret");
  await app.inject("/users/another");
  await app.inject("/secret");
  await delay(90);
  const path = join(dir, "orch-" + process.pid);
  writeFileSync(path + ".snapshot", "");
  await app.close();
  const raw = readFileSync(path + ".jsonl", "utf8");
  expect(raw).not.toContain("secret");
  const data = JSON.parse(raw);
  expect(data.routes["GET /users/:id"]).toMatchObject({ count: 2, p50: expect.any(Number), p95: expect.any(Number), p99: expect.any(Number) });
  expect(data.loopMs.p99).toBeGreaterThan(0);
  expect(data.memory.rss).toBeGreaterThan(0);
  expect(data.heap.used_heap_size).toBeGreaterThan(0);
  expect(data.snapshot.spaces.length).toBeGreaterThan(0);
});

test("unavailable sink and PG view warn without leaking errors", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("SOUL_PROFILE_DIR", join(dir, "missing"));
  expect(await startProfile("runner")!.stop()).toEqual({ status: "unavailable" });
  expect(await topStatements(async () => { throw Error("secret"); })).toEqual({ status: "unavailable" });
  expect(warn).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
});

test("PG export limits and ranks normalized fingerprints", async () => {
  const sql = vi.fn(async () => []);
  expect(await topStatements(sql)).toEqual({ status: "ok", statements: [] });
  expect(sql).toHaveBeenCalledWith(expect.stringMatching(/ORDER BY total_exec_time DESC LIMIT 20/i));
});

test("harness entry records exactly one line each, independent of setup success", () => {
  const path = join(dir, "counts");
  vi.stubEnv("SOUL_PG_COUNT_FILE", path);
  countHarness("page.full");
  countHarness("page.reduced");
  countHarness("page.full");
  expect(readFileSync(path, "utf8")).toBe("page.full\npage.reduced\npage.full\n");
});

test("disabled count and failed PG setup preserve the real harness error", async () => {
  const { openIsolatedPostgres } = await import("./isolated_postgres_harness.js");
  vi.stubEnv("TEST_DATABASE_URL", "postgres://localhost/production");
  vi.stubEnv("SOUL_PG_COUNT_FILE", "");
  await expect(openIsolatedPostgres()).rejects.toThrow("must include 'test'");
  const file = join(dir, "actual");
  vi.stubEnv("SOUL_PG_COUNT_FILE", file);
  await expect(openIsolatedPostgres()).rejects.toThrow("must include 'test'");
  expect(readFileSync(file, "utf8")).toBe("isolated.full\n");
});

test("recording CPU per request is below 1% of a Fastify JSON request", async () => {
  const app = Fastify();
  const payload = Array.from({ length: 100 }, (_, id) => ({ id, title: "card", active: true }));
  app.get("/cards", async () => payload);
  for (let i = 0; i < 300; i++) await app.inject("/cards");
  // process.cpuUsage() counts every thread in the process, including other vitest workers; threadCpuUsage() is this thread alone.
  const cpu = () => {
    const { user, system } = process.threadCpuUsage();
    return user + system;
  };
  vi.stubEnv("SOUL_PROFILE_DIR", dir);
  const rounds: { baselineUs: number; recordingPercent: number; flushMs: number }[] = [];
  for (let round = 0; round < 5; round++) {
    const start = cpu();
    for (let i = 0; i < 600; i++) await app.inject("/cards");
    const baseline = (cpu() - start) / 600;
    const profile = startProfile("runner")!;
    const begin = cpu();
    for (let i = 0; i < 100_000; i++) profile.record("GET", "/cards", i % 40);
    const recording = cpu() - begin;
    // stop() flushes on a 60s timer and reads /proc/self/smaps_rollup, whose cost grows with process RSS, so it is measured apart from per-record cost.
    const flushing = cpu();
    profile.stop();
    const flushMs = (cpu() - flushing) / 1000;
    rounds.push({ baselineUs: baseline, recordingPercent: recording / 100_000 / baseline * 100, flushMs });
  }
  await app.close();
  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
  };
  const baselineUs = median(rounds.map((round) => round.baselineUs));
  const recordingPercent = median(rounds.map((round) => round.recordingPercent));
  const flushMs = median(rounds.map((round) => round.flushMs));
  console.log({ baselineUs, recordingPercent, flushMs, rounds });
  expect(recordingPercent).toBeLessThan(1);
  expect(flushMs).toBeLessThan(600);
});

test("PG query shapes distinguish SELECTs without leaking comments or constants", async () => {
  const { statements } = await topStatements(async () => [
    { query: "/* private /* nested */ private */ SELECT id FROM cards WHERE title = 'it''s private' AND n = 123.45e6", calls: 7 },
    { query: "SELECT name FROM users WHERE id = $1 -- private" },
    { query: 'SELECT $tag$private$tag$, "private", 0xDEAD, E\'private\\\'private\'' },
    { query: "SET application_name = 'private'" },
    { query: "SELECT 'private" },
  ]);
  expect(statements).toEqual([
    { query: "SELECT id FROM cards WHERE title = ? AND n = ?", calls: 7 },
    { query: "SELECT name FROM users WHERE id = $1" },
    { query: "SELECT ?, ?, ?, ?" },
    { query: "OTHER ?" },
    { query: "OTHER ?" },
  ]);
});
