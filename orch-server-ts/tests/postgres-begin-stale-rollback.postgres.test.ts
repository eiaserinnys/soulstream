import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type RawConnectionOptions = {
  host: string[];
  port: number[];
  user: string;
  pass: string;
  database: string;
  connection: { search_path?: string };
};

describe("postgres.js stale transaction scope after the lock connection is killed", () => {
  let harness: PagePostgresHarness;
  beforeAll(async () => { harness = await createPagePostgresHarness(); }, 60_000);
  afterAll(async () => await harness?.cleanup());

  function createPool(idleInTransactionTimeoutMs: number, extra: Record<string, unknown> = {}) {
    const options = harness.sql.options as unknown as RawConnectionOptions;
    return postgres({
      host: options.host[0]!, port: options.port[0]!, user: options.user,
      pass: options.pass, database: options.database,
      max: 1,                 // victim이 반드시 같은 연결 객체를 받는다
      max_pipeline: 1,        // 운영 값(live_db_sql.ts)
      onnotice: () => {},
      connection: { idle_in_transaction_session_timeout: idleInTransactionTimeoutMs },
      ...extra,
    } as postgres.Options<{}>);
  }

  it("does not let the dead transaction's ROLLBACK reach the next transaction while a query is in flight", async () => {
    const pool = createPool(200);
    let releaseStale!: () => void;
    const gate = new Promise<void>((resolve) => { releaseStale = resolve; });
    try {
      // 1) 통계 잠금 자리: 트랜잭션을 열고 놀리다 서버에게 끊긴다. 콜백은 계속 산다.
      const stale = pool.begin(async (tx) => {
        await tx`SELECT 1`;
        await gate;
        throw new Error("work failed");
      });
      await expect(stale).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });

      // 2) 저장 트랜잭션 자리: 다시 붙은 같은 연결을 받는다.
      let beforeXid = "";
      let afterXid = "";
      const victim = pool.begin(async (tx) => {
        const [before] = await tx<{ xid: string }[]>`SELECT pg_current_xact_id()::text AS xid`;
        beforeXid = before!.xid;
        const inflight = tx`SELECT pg_sleep(0.3)`.execute();
        await sleep(50);
        releaseStale();        // 낡은 scope가 rollback을 이 연결로 보낸다
        await inflight;
        const [after] = await tx<{ xid: string }[]>`SELECT pg_current_xact_id()::text AS xid`;
        afterXid = after!.xid;
      });
      const outcome = await Promise.race([
        victim.then(() => "resolved", (error: { code?: string }) => `rejected ${error.code}`),
        sleep(3_000).then(() => "HUNG"),
      ]);
      expect(outcome).toBe("resolved");
      expect(afterXid).not.toBe("");
      expect(afterXid).toBe(beforeXid);
    } finally {
      await pool.end({ timeout: 1 });
    }
  }, 30_000);

  it("keeps the next transaction in one transaction when the dead ROLLBACK arrives between queries", async () => {
    const pool = createPool(400);
    let releaseStale!: () => void;
    const gate = new Promise<void>((resolve) => { releaseStale = resolve; });
    let firstQueryDone!: () => void;
    const firstDone = new Promise<void>((resolve) => { firstQueryDone = resolve; });
    let proceed!: () => void;
    const secondGate = new Promise<void>((resolve) => { proceed = resolve; });
    try {
      const stale = pool.begin(async (tx) => {
        await tx`SELECT 1`;
        await gate;
        throw new Error("work failed");
      });
      await expect(stale).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });

      let beforeXid = "";
      let afterXid = "";
      const victim = pool.begin(async (tx) => {
        const [before] = await tx<{ xid: string }[]>`SELECT pg_current_xact_id()::text AS xid`;
        beforeXid = before!.xid;
        firstQueryDone();
        await secondGate;
        const [after] = await tx<{ xid: string }[]>`SELECT pg_current_xact_id()::text AS xid`;
        afterXid = after!.xid;
      });
      const outcome = victim.then(() => "resolved", (error: { code?: string }) => `rejected ${error.code}`);
      await firstDone;
      releaseStale();
      await sleep(150);
      proceed();
      expect(await outcome).toBe("resolved");
      expect(afterXid).not.toBe("");
      expect(afterXid).toBe(beforeXid);
    } finally {
      await pool.end({ timeout: 1 });
    }
  }, 30_000);

  it("rejects a query queued in the begin scope with CONNECTION_CLOSED when the connection closes", async () => {
    const options = harness.sql.options as unknown as RawConnectionOptions;
    const applicationName = "stale-rollback-queued-test";
    const pool = postgres({
      host: options.host[0]!, port: options.port[0]!, user: options.user,
      pass: options.pass, database: options.database,
      max: 1, max_pipeline: 1, onnotice: () => {},
      connection: { application_name: applicationName },
    } as postgres.Options<{}>);
    let callbackFinished!: () => void;
    const finished = new Promise<void>((resolve) => { callbackFinished = resolve; });
    let queuedError: { code?: string } | undefined;
    try {
      const tx = pool.begin(async (sql) => {
        try {
          const first = sql`SELECT pg_sleep(1)`.execute();
          const second = sql`SELECT pg_sleep(1)`.execute();
          const third = sql`SELECT 1`.execute();
          try {
            await third;
          } catch (error) {
            queuedError = error as { code?: string };
            throw error;
          }
          await Promise.all([first, second, third]);
        } finally {
          callbackFinished();
        }
      });
      const txOutcome = tx.then(
        () => ({ resolved: true as const }),
        (error: { code?: string }) => ({ resolved: false as const, code: error.code }),
      );
      await sleep(100);
      await harness.peerSql`
        SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE application_name = ${applicationName} AND pid <> pg_backend_pid()
      `;
      const settled = await Promise.race([
        finished.then(() => "finished"),
        sleep(3_000).then(() => "HUNG"),
      ]);
      expect(settled).toBe("finished");
      expect(queuedError?.code).toBe("CONNECTION_CLOSED");
      await expect(txOutcome).resolves.toEqual({ resolved: false, code: "CONNECTION_CLOSED" });
    } finally {
      await pool.end({ timeout: 1 });
    }
  }, 30_000);
});
