import { strict as assert } from "node:assert";
import { test } from "node:test";
import { ARCHIVE_THAW_WAIT_MS, sessionTools } from "../src/index.ts";

test("session archive reads wait longer than the orchestrator thaw window", () => {
  assert.equal(ARCHIVE_THAW_WAIT_MS, 120_000);
  for (const name of ["list_session_events", "get_session_event", "expand_session_turn"] as const) {
    const { timeoutMs } = sessionTools[name];
    assert.equal(typeof timeoutMs, "number", name);
    assert.ok(timeoutMs! > ARCHIVE_THAW_WAIT_MS, name);
  }
});
