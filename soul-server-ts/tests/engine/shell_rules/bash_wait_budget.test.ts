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
    ["timeout 280 x", 300000],
    ["timeout 570 x", 590000],
    ["timeout 20 a; timeout 20 b", 60000],
    ["sleep 2", 30000],
    ["python3 a.py --timeout 300 -- x", 310000],
  ])("allows %j", (command, toolTimeoutMs) => {
    expect(bashWaitBudgetDenial(command, toolTimeoutMs)).toBeUndefined();
  });

  it("names the Bash timeout limit when it is the smaller one", () => {
    const denial = bashWaitBudgetDenial("timeout 295 x", 300000);
    expect(denial).toContain("Bash timeout 300초");
    expect(denial).toContain("여유 10초");
  });

  it("denies a wait above the Bash timeout limit", () => {
    expect(bashWaitBudgetDenial("timeout 540 x", 300000)).toContain("합계 540초가 Bash timeout 300초");
  });

  it("names the per-call limit when no Bash timeout is given", () => {
    expect(bashWaitBudgetDenial("timeout 580 x")).toContain("한 호출 한도 570초");
  });
});
