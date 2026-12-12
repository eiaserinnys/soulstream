import { describe, expect, it } from "vitest";

import { parseArchiveCliArgs } from "../scripts/archive-run.js";

describe("archive CLI arguments", () => {
  it("collects repeated --session values", () => {
    expect(parseArchiveCliArgs(["--session", "a", "--session", "b"])).toEqual({ options: { sessionIds: ["a", "b"] } });
  });

  it("rejects --session without a value", () => {
    expect(parseArchiveCliArgs(["--session"])).toEqual({ error: "--session requires a session ID" });
  });
});
