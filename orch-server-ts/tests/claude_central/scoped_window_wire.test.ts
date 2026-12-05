import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseCentralUsagePayload } from "../../src/claude_central/usage_projection.js";

const fixture = JSON.parse(readFileSync(
  new URL("../../../packages/wire-schema/fixtures/claude_scoped_usage.json", import.meta.url),
  "utf8",
)) as { payload: unknown; scoped: unknown[] };

describe("central scoped usage windows", () => {
  it("keys and labels model scoped weekly windows from the provider response", () => {
    expect(parseCentralUsagePayload(fixture.payload).scoped).toEqual(fixture.scoped);
  });
});
