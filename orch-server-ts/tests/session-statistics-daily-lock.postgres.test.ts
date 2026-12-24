import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { FolderContentSql } from "../src/board/folder_content_sql.js";
import { SessionStatisticsDailyRepository } from "../src/usage/session_statistics_daily_repository.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("SessionStatisticsDailyRepository.withLock", () => {
  let harness: PagePostgresHarness;
  beforeAll(async () => { harness = await createPagePostgresHarness(); }, 60_000);
  afterAll(async () => await harness?.cleanup());

  it("keeps the lock transaction alive past the idle-in-transaction timeout and refuses a second holder", async () => {
    const options = harness.sql.options as unknown as {
      host: string[]; port: number[]; user: string; pass: string; database: string;
    };
    const pool = postgres({
      host: options.host[0]!, port: options.port[0]!, user: options.user,
      pass: options.pass, database: options.database,
      max: 2,
      max_pipeline: 1,
      onnotice: () => {},
      connection: { idle_in_transaction_session_timeout: 200 },
    } as postgres.Options<{}>);
    try {
      const repository = new SessionStatisticsDailyRepository(pool as unknown as FolderContentSql);
      let releaseWork!: () => void;
      const gate = new Promise<void>((resolve) => { releaseWork = resolve; });
      let workStarted!: () => void;
      const started = new Promise<void>((resolve) => { workStarted = resolve; });

      const first = repository.withLock(async () => {
        workStarted();
        await gate;
      });
      const firstOutcome = first.then(
        (value) => ({ resolved: true as const, value }),
        (error: { code?: string }) => ({ resolved: false as const, code: error.code }),
      );
      await started;
      await expect(repository.withLock(async () => {
        throw new Error("the second lock must not run its work");
      })).resolves.toBe(false);
      await sleep(600);
      releaseWork();
      await expect(firstOutcome).resolves.toEqual({ resolved: true, value: true });
    } finally {
      await pool.end({ timeout: 2 });
    }
  }, 30_000);
});
