import { expect, it } from "vitest";
import { createFullSchemaPostgresHarness } from "./board_yjs_postgres_harness.js";

it("holds a second harness with the same serial key until the first one cleans up", async () => {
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
}, 120_000);
