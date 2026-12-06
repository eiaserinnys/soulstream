import { describe, expect, it } from "vitest";
import { currentTableDdl } from "./helpers/schema_test_setup.js";

describe("session_digests schema contract", () => {
  it("defines the digest table keyed by its session", () => {
    const table = currentTableDdl("session_digests");
    expect(table).toMatch(
      /session_id\s+TEXT PRIMARY KEY REFERENCES sessions\(session_id\) ON DELETE CASCADE/,
    );
    expect(table).toMatch(/narrative\s+TEXT NOT NULL/);
    expect(table).toMatch(/highlight\s+TEXT NOT NULL/);
    expect(table).toMatch(/narrative_through_event_id\s+INTEGER NOT NULL/);
    expect(table).toMatch(/fold_count\s+INTEGER NOT NULL DEFAULT 0/);
    expect(table).toMatch(/version\s+INTEGER NOT NULL DEFAULT 1/);
    expect(table).toMatch(/updated_at\s+TIMESTAMPTZ NOT NULL DEFAULT NOW\(\)/);
  });
});
