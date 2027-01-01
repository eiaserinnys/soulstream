import { test, expect } from "vitest";
import type { Predicate } from "../../src/automation/types.js";
import {
  buildThreeFailures,
  buildLibrarian,
  buildRequireReviewPass,
  buildPublishGate,
  buildSpawnPublishCard,
  buildCardSubjectKey,
  parseCardSubjectKey,
  validateRuleDefinition,
  evaluate,
  evaluateWithOnUnknown,
  matches,
  renderTemplate,
  advance,
  reset,
  type WindowState,
  nextContext,
  canReplay,
  actions,
  bindingRoles,
  allPresets,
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
    { plane: "other" },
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
test("phase 1b librarian preset and extended validation", () => {
  expect(validateRuleDefinition(buildThreeFailures()).success).toBe(true);
  const librarian = buildLibrarian();
  expect(librarian.mode).toBe("shadow");
  expect(librarian.trigger).toMatchObject({ type: "interval", id: "regular" });
  expect(librarian.additionalTriggers?.[0]).toMatchObject({
    id: "extra",
    type: "event",
    event: "librarian.reply_recorded",
    onSuppressed: "coalesce",
  });
  expect(librarian.then[0]).toMatchObject({ type: "intervene_session", targetBinding: "librarian.team" });
  expect(validateRuleDefinition(librarian).success).toBe(true);

  expect(
    validateRuleDefinition({ ...librarian, trigger: { id: "regular", type: "interval" } }).success,
  ).toBe(false);
  expect(
    validateRuleDefinition({
      ...librarian,
      additionalTriggers: [{ ...librarian.additionalTriggers![0]!, id: "regular" }],
    }).success,
  ).toBe(false);
});

test("card subject keys round trip with unit key isolation", () => {
  expect(buildCardSubjectKey("card-1", null)).toBe("card-1");
  expect(buildCardSubjectKey("card-1", "   ")).toBe("card-1");
  expect(buildCardSubjectKey("card-1", " unit-a ")).toBe("card-1:unit-a");
  expect(parseCardSubjectKey("card-1")).toEqual({ cardId: "card-1", unitKey: "" });
  expect(parseCardSubjectKey("card-1:unit-a")).toEqual({ cardId: "card-1", unitKey: "unit-a" });
  expect(parseCardSubjectKey("card-1:unit-a:extra")).toEqual({ cardId: "card-1", unitKey: "unit-a:extra" });
  for (const [cardId, unitKey] of [["card-1", ""], ["card-1", "u1"], ["card-2", "part:2"]] as const) {
    expect(parseCardSubjectKey(buildCardSubjectKey(cardId, unitKey))).toEqual({
      cardId,
      unitKey: unitKey.trim(),
    });
  }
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

test("phase 2 operators and onUnknown", () => {
  const p = (value: unknown) => value as Predicate;
  const predicate = p({
    and: [
      { fact: "score", op: "gte", value: 10 },
      { fact: "score", op: "lte", value: 20 },
      { fact: "flag", op: "exists", value: true },
    ],
  });
  expect(evaluate(predicate, { score: 10, flag: false })).toBe(true);
  expect(evaluate(predicate, { score: 20, flag: false })).toBe(true);
  expect(evaluate(predicate, { score: 21, flag: false })).toBe(false);
  expect(evaluate(predicate, { score: 9, flag: false })).toBe(false);
  expect(evaluate(p({ fact: "flag", op: "exists", value: false }), {})).toBe(true);
  expect(evaluate(p({ fact: "flag", op: "exists", value: true }), { flag: null })).toBe(false);
  expect(evaluate(p({ fact: "score", op: "gte", value: 1 }), {})).toBe("unknown");
  expect(evaluateWithOnUnknown(p({ fact: "score", op: "gte", value: 1 }), {}, "deny")).toBe(true);
  expect(evaluateWithOnUnknown(p({ fact: "score", op: "gte", value: 1 }), {}, "allow")).toBe(false);
  expect(evaluateWithOnUnknown(p({ fact: "score", op: "gte", value: 1 }), { score: 2 }, "deny")).toBe(true);
});

test("phase 2 guard and automation catalog rules", () => {
  const guard = buildRequireReviewPass();
  expect(validateRuleDefinition(guard).success).toBe(true);
  expect(guard.plane).toBe("guard");
  expect(guard.trigger.type).toBe("event");
  expect(guard.then[0].type).toBe("deny");
  expect(validateRuleDefinition(buildPublishGate()).success).toBe(true);
  expect(validateRuleDefinition(buildSpawnPublishCard()).success).toBe(true);

  expect(validateRuleDefinition({
    ...guard,
    trigger: { id: "interval", type: "interval", everyDays: 1 },
  }).success).toBe(false);
  expect(validateRuleDefinition({
    ...guard,
    then: [{ type: "create_linked_card", linkType: "escalation", returnOn: ["done"],
      assigneeBinding: "triage", folder: "source" }],
  }).success).toBe(false);
  expect(validateRuleDefinition({
    ...buildThreeFailures(),
    then: [{ type: "deny", guidance: "blocked" }],
  }).success).toBe(false);

  const reassign = {
    ...buildSpawnPublishCard(),
    then: [{
      type: "reassign_card",
      assigneeBinding: "implementer",
      keepWorktree: true,
      keepReviewCount: true,
      handoffTemplate: "담당 변경: {{cardTitle}}",
    }],
  };
  expect(validateRuleDefinition(reassign).success).toBe(true);
  expect(validateRuleDefinition({
    ...reassign,
    then: [{ ...reassign.then[0], assigneeBinding: "unknown" }],
  }).success).toBe(false);
  expect(validateRuleDefinition({
    ...buildSpawnPublishCard(),
    then: [{
      type: "ask_question",
      to: "folder.owner",
      deliverTo: "card.assignee_session",
      questionTitleTemplate: "질문",
      questionTextTemplate: "내용 {{cardTitle}}",
      options: [{ id: "accept", label: "수락", effect: "accept_as_is" }],
    }],
  }).success).toBe(true);
  expect(validateRuleDefinition({
    ...buildSpawnPublishCard(),
    trigger: { id: "review_passed", type: "event", event: "card.review_passed" },
    when: { fact: "card.hasUnpushedCommits", op: "eq", value: true },
    then: [{
      type: "ask_question",
      to: "folder.owner",
      questionTitleTemplate: "질문",
      questionTextTemplate: "내용",
      options: Array.from({ length: 4 }, (_, i) => ({ id: `o${i}`, label: `옵션 ${i}` })),
    }],
  }).success).toBe(false);
  expect(validateRuleDefinition({
    ...buildSpawnPublishCard(),
    requireApproval: true,
    processStage: "publish",
  }).success).toBe(true);
  expect(validateRuleDefinition({
    ...buildSpawnPublishCard(),
    processStage: "x".repeat(65),
  }).success).toBe(false);

  expect(bindingRoles).toEqual(["triage", "advisor", "implementer", "repoPusher"]);
  expect(allPresets).toEqual([
    "three-failures@1",
    "librarian@1",
    "require-review-pass@1",
    "publish-gate@1",
    "spawn-publish-card@1",
    "node-resource-cpu-alert@1",
    "node-resource-memory-alert@1",
    "node-resource-disk-alert@1",
    "node-resource-recovered@1",
    "node-resource-low-load@1",
  ]);
  expect(actions.deny.terminal).toBe(true);
  expect(actions.reassign_card.terminal).toBe(false);
  expect(actions.ask_question.terminal).toBe(true);
});
