import { describe, expect, it } from "vitest";

import { inlinePythonDenial } from "../../../src/engine/shell_rules/inline_python_denial.js";

describe("inline python denial", () => {
  it.each([
    `python3 -c "print(1)\nprint(2)"`,
    `python3 -c "import re; re.match(r'\\d', s)"`,
  ])("denies %j", (command) => {
    expect(inlinePythonDenial(command)).toContain("heredoc");
  });

  it.each([
    `python3 -c "print(1)"`,
    "python3 - <<'EOF'\nprint(1)\nEOF",
  ])("allows %j", (command) => {
    expect(inlinePythonDenial(command)).toBeUndefined();
  });
});
