import { test, expect } from "vitest";
import {
  buildThreeFailures,
  validateRuleDefinition,
  evaluate,
  matches,
  renderTemplate,
  advance,
  reset,
  type WindowState,
  nextContext,
  canReplay,
} from "../../src/automation/wiring.js";
const def = buildThreeFailures();
test("catalog", () => {
  expect(validateRuleDefinition(def).success).toBe(true);
  for (const patch of [
    { when: { ...def.when, fact: "other" } },
    { trigger: { ...def.trigger, event: "other" } },
    { then: [{ ...def.then[0], type: "other" }] },
    { when: { not: { not: { not: def.when } } } },
    { then: [...def.then, ...def.then] },
    { plane: "guard" },
  ]) {
    expect(validateRuleDefinition({ ...def, ...patch })).toMatchObject({
      success: false,
      error: { issues: expect.any(Array) },
    });
  }
});
test("facts and rendering", () => {
  for (const value of [null, "ci_fix", "escalation"])
    expect(evaluate(def.when, { "card.linkedAs": value })).toBe(value !== "escalation");
  expect(evaluate(def.when, {})).toBe("unknown");
  expect(matches(def.when, {})).toBe(false);
  const output = renderTemplate("{{title}}", { title: "글".repeat(17000) });
  expect(output).toMatch(/^<untrusted_event_data>글+<\/untrusted_event_data>$/);
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(16384);
});
test("distinct crossings", () => {
  let state: WindowState = { generation: 1, attempts: [] };
  function add(key: string, day = 0) {
    const result = advance(state, key, day * 86400000, def.trigger);
    state = result.state;
    return result.fire;
  }
  expect(["a", "b", "b", "c", "d"].map((k) => add(k))).toEqual([false, false, false, true, false]);
  expect(["e", "f", "g"].map((k) => add(k, 31))).toEqual([false, false, true]);
  expect(reset(state)).toEqual({ generation: 2, attempts: [] });
});
test("lineage", () => {
  const ctx = { rootEventId: "r", hop: 2, ruleLineage: [] };
  const entry = { ruleId: "a", subjectKey: "s", generation: 1 };
  const third = nextContext(ctx, entry)!;
  expect(third.hop).toBe(3);
  expect(nextContext(third)).toEqual(third);
  expect(nextContext(third, { ...entry, generation: 2 })).toBeNull();
  expect(nextContext(third, { ...entry, generation: 2 }, 3, true)).toBeTruthy();
  expect(nextContext(third, entry, 5)).toBeNull();
  expect(canReplay(ctx, "r")).toBe(false);
  expect(canReplay(ctx, "other", third)).toBe(false);
  expect(canReplay(ctx, "other")).toBe(true);
});
