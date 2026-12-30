import type { AutomationExecutionMode, RuleDefinition } from "./types.js";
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
export function buildLibrarian({
  intervalDays = 30,
  extraCooldownSeconds = 86400,
  cardLimit = 50,
  mode = "shadow",
}: {
  intervalDays?: number;
  extraCooldownSeconds?: number;
  cardLimit?: number;
  mode?: AutomationExecutionMode;
} = {}): RuleDefinition {
  return {
    plane: "automation",
    trigger: {
      id: "regular",
      type: "interval",
      everyDays: intervalDays,
      first: "immediate",
      anchor: "last_regular_claim",
      misfire: "coalesce",
    },
    additionalTriggers: [
      {
        id: "extra",
        type: "event",
        event: "librarian.reply_recorded",
        cooldownSeconds: extraCooldownSeconds,
        onSuppressed: "coalesce",
      },
    ],
    when: {
      and: [
        { fact: "capability.librarian.eligible", op: "eq", value: true },
        {
          or: [
            { fact: "trigger.id", op: "eq", value: "regular" },
            { fact: "librarian.has_pending_reply", op: "eq", value: true },
          ],
        },
      ],
    },
    then: [
      {
        type: "intervene_session",
        terminal: false,
        targetBinding: "librarian.team",
        messageTemplate: "librarian.run@1",
        deliveryIntent: "durable_next_turn",
        cardLimit,
      },
    ],
    mode,
    cooldownSeconds: 0,
    maxPerDay: 20,
  };
}
