import type { RuleDefinition } from "./types.js";
export function buildThreeFailures({
  threshold = 3,
  windowDays = 30,
  cooldownSeconds = 3600,
  maxPerDay = 10,
} = {}) {
  return {
    plane: "automation",
    trigger: {
      id: "failures",
      type: "threshold",
      event: "card.work_failed",
      distinctBy: "terminationKey",
      threshold,
      windowDays,
    },
    when: { fact: "card.linkedAs", op: "in", value: [null, "ci_fix"] },
    then: [
      {
        type: "create_linked_card",
        terminal: false,
        linkType: "escalation",
        returnOn: ["done", "cancelled"],
        assigneeBinding: "triage",
        folder: "source",
      },
    ],
    cooldownSeconds,
    maxPerDay,
  } satisfies RuleDefinition;
}
