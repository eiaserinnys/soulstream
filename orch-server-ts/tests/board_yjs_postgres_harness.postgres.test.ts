import { expect, it } from "vitest";
import { startPostgresTestContainer } from "../../packages/db-schema/scripts/postgres-test-container.mjs";
import { createFullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";

it("holds a second harness with the same serial key until the first one cleans up", async () => {
  const savedUrl = process.env.TEST_DATABASE_URL;
  const container = savedUrl
    ? undefined
    : startPostgresTestContainer({
      user: "harness_serial_test",
      password: "harness_serial_test",
      database: "harness_serial_test_db",
    });
  if (container) {
    process.env.TEST_DATABASE_URL =
      `postgres://harness_serial_test:harness_serial_test@127.0.0.1:${container.port}/harness_serial_test_db`;
  }
  try {
    const serialKey = "harness-serial-test";
    const first = await createFullSchemaPostgresHarness({ serialKey });
    let secondReady = false;
    const secondPromise = createFullSchemaPostgresHarness({ serialKey }).then((harness) => {
      secondReady = true;
      return harness;
    });
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const blocked = !secondReady;
    await first.cleanup();
    const second = await secondPromise;
    await second.cleanup();
    expect(blocked).toBe(true);
    expect(secondReady).toBe(true);
  } finally {
    if (savedUrl === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = savedUrl;
    container?.stop();
  }
}, 120_000);
