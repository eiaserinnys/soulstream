import { describe, expect, it } from "vitest";

import { detachedExecutionDenial } from "../../../src/engine/shell_rules/detached_execution_denial.js";

describe("detached execution denial", () => {
  it.each([
    "nohup x &",
    "setsid x",
    "x & disown",
    "ls; nohup y",
  ])("denies %j", (command) => {
    expect(detachedExecutionDenial(command)).toContain("PID");
  });

  it.each([
    'echo "nohup"',
    "grep nohup file",
  ])("allows %j", (command) => {
    expect(detachedExecutionDenial(command)).toBeUndefined();
  });
});
