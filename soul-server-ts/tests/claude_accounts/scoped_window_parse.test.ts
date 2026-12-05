import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseAnthropicOAuthUsagePayload } from "../../src/claude_accounts/usage.js";

const fixture = JSON.parse(readFileSync(
  new URL("../../../packages/wire-schema/fixtures/claude_scoped_usage.json", import.meta.url),
  "utf8",
)) as { payload: unknown; scoped: unknown[] };

describe("worker scoped usage windows", () => {
  it("keys and labels model scoped weekly windows from the provider response", () => {
    expect(parseAnthropicOAuthUsagePayload(fixture.payload).scoped).toEqual(fixture.scoped);
  });
});
