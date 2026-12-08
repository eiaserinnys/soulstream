import { describe, expect, it } from "vitest";

import { bashWaitBudgetDenial } from "../../../src/engine/shell_rules/bash_wait_budget.js";

describe("bash wait budget denial", () => {
  it.each([
    ["python3 a.py --timeout 400 -- x && python3 a.py --timeout 400 -- y", 800],
    ["python3 a.py --timeout 200 -- x; python3 a.py --timeout 540 -- y", 740],
    ["for i in 1 2 3; do timeout 300 y; done", 600],
    ['bash -c "python3 a.py --timeout 400 -- x && python3 a.py --timeout 400 -- y"', 800],
  ])("denies %j", (command, total) => {
    expect(bashWaitBudgetDenial(command)).toContain(`합계 ${total}초가 한 호출 한도 570초`);
  });

  it.each([
    ["python3 a.py --timeout 540 -- x", 570000],
    ["python3 a.py --timeout 30000 -- x && timeout 300 y", undefined],
    ["python3 - <<'EOF'\ntimeout 900 x\nEOF", undefined],
    ["timeout 330 python3 a.py --timeout 300 -- x | tail -4", undefined],
  ])("allows %j", (command, toolTimeoutMs) => {
    expect(bashWaitBudgetDenial(command, toolTimeoutMs)).toBeUndefined();
  });
});
