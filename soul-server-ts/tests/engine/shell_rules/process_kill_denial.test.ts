import { describe, expect, it } from "vitest";

import { processKillDenial } from "../../../src/engine/shell_rules/process_kill_denial.js";

describe("process kill denial", () => {
  it.each([
    "pkill -f node",
    "killall node",
    "kill $(pgrep -f server)",
    "kill `pgrep node`",
    "pgrep node | xargs kill",
    "cd /tmp && pkill node",
    "sudo pkill x",
    "taskkill /IM node.exe /F",
  ])("denies %j", (command) => {
    expect(processKillDenial(command)).toContain("kill <PID>");
  });

  it.each([
    "kill 12345",
    "kill -9 12345",
    "kill %1",
    "rg pkill src",
    'echo "pkill"',
    "grep -n killall README.md",
    "git log --grep=pkill",
  ])("allows %j", (command) => {
    expect(processKillDenial(command)).toBeUndefined();
  });
});
