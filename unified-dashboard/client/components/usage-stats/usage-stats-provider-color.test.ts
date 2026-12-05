import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { usageStatsProviderColor } from "./usage-stats-provider-color";

const css = readFileSync(new URL("./usage-stats.css", import.meta.url), "utf8");
const definitions = new Map([...css.matchAll(/(--usage-stats-provider-[\w-]+):\s*([^;]+);/g)]
  .map(match => [`var(${match[1]})`, match[2]!.trim()]));

it("gives every listed provider a defined palette color in list order", () => {
  const ids = ["claude", "codex", "antigravity", "provider-a", "provider-b", "provider-c", "unknown"];
  const providers = ids.map(provider => ({ provider, label: provider }));
  const colors = ids.map(id => definitions.get(usageStatsProviderColor(id, providers)));
  expect(colors.slice(0, 5)).toEqual([
    "var(--node-intervention)", "var(--node-response)", "var(--node-user)", "var(--node-thinking)", "var(--node-plan)",
  ]);
  expect(colors[5]).toBe("var(--node-intervention)");
  expect(usageStatsProviderColor("unknown", providers)).toBe("var(--v3-text-tertiary)");
});
