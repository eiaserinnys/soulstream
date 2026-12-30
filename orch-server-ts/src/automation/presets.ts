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
export function buildRequireReviewPass({
  cooldownSeconds = 0,
  maxPerDay = 1000,
} = {}): RuleDefinition {
  return {
    plane: "guard",
    processStage: "review",
    trigger: {
      id: "transition_attempted",
      type: "event",
      event: "card.transition_attempted",
    },
    when: {
      and: [
        { fact: "event.toStatus", op: "in", value: ["review", "done"] },
        { fact: "card.hasUnpassedCommits", op: "eq", value: true },
        { fact: "card.ownerAcceptedAsIs", op: "eq", value: false },
      ],
    },
    onUnknown: "deny",
    then: [{
      type: "deny",
      guidance: "미통과 검수가 있습니다. 검수를 통과하거나 담당자가 그대로 진행을 승인해야 합니다.",
    }],
    cooldownSeconds,
    maxPerDay,
  };
}
export function buildPublishGate({
  cooldownSeconds = 0,
  maxPerDay = 1000,
} = {}): RuleDefinition {
  return {
    plane: "guard",
    processStage: "publish",
    trigger: {
      id: "publish_gate",
      type: "event",
      event: "publish.gate_evaluated",
    },
    when: {
      and: [
        { fact: "card.publishReviewVerdict", op: "neq", value: "pass" },
        { fact: "card.hasStandingPublishApproval", op: "eq", value: false },
        { fact: "event.overrideKind", op: "neq", value: "publish_approval" },
      ],
    },
    onUnknown: "deny",
    then: [{
      type: "deny",
      guidance: "외부 게시 전 게시 검수 통과, 상시 승인, 또는 담당자 승인이 필요합니다.",
    }],
    cooldownSeconds,
    maxPerDay,
  };
}
export function buildSpawnPublishCard({
  cooldownSeconds = 0,
  maxPerDay = 50,
} = {}): RuleDefinition {
  return {
    plane: "automation",
    processStage: "publish",
    trigger: {
      id: "review_passed",
      type: "event",
      event: "card.review_passed",
    },
    when: { fact: "card.hasUnpushedCommits", op: "eq", value: true },
    then: [{
      type: "create_linked_card",
      terminal: false,
      linkType: "escalation",
      returnOn: ["done", "cancelled"],
      assigneeBinding: "repoPusher",
      folder: "source",
    }],
    cooldownSeconds,
    maxPerDay,
  };
}
