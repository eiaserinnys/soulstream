import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("uses the mark radius for the stack", () => {
  const css = readFileSync(new URL("./usage-stats.css", import.meta.url), "utf8");
  const rule = css.match(/\.config-dialog \.usage-stats-stack\s*\{([^}]*)\}/)?.[1];
  expect(rule).toMatch(/border-radius:\s*var\(--radius-mark\) var\(--radius-mark\) 0 0/);
  expect(rule).not.toContain("--radius-pill");
});
