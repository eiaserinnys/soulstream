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
type NodeResourceAlertParameters = {
  cooldownSeconds?: number;
  maxPerDay?: number;
};

function nodeResourceAlertRule(input: {
  trigger: Record<string, unknown>;
  messageTemplate: string;
  cooldownSeconds: number;
  maxPerDay: number;
}): RuleDefinition {
  return {
    plane: "automation",
    trigger: input.trigger as never,
    when: { fact: "node.id", op: "exists", value: true },
    then: [{
      type: "intervene_session",
      terminal: false,
      targetBinding: "pas.node_alerts",
      messageTemplate: input.messageTemplate,
    }],
    cooldownSeconds: input.cooldownSeconds,
    maxPerDay: input.maxPerDay,
  };
}

export function buildNodeResourceCpuAlert({
  cooldownSeconds = 1800,
  maxPerDay = 480,
}: NodeResourceAlertParameters = {}): RuleDefinition {
  return nodeResourceAlertRule({
    trigger: {
      id: "cpu",
      type: "node_resource",
      condition: "threshold_exceeded",
      metric: "cpu",
      usagePercentThreshold: 90,
      loadPerCoreThreshold: 2,
      sustainedSeconds: 180,
      recoveryMarginPercent: 5,
    },
    messageTemplate: "[노드 자원 경고] {{nodeLabel}} 노드의 CPU {{reasonSummary}} (현재 {{currentValue}}, 임계치 {{thresholdValue}}, 지속 {{sustainedText}})\n할 일이 없으면 [SILENT]만 답하세요.",
    cooldownSeconds,
    maxPerDay,
  });
}

export function buildNodeResourceMemoryAlert({
  cooldownSeconds = 1800,
  maxPerDay = 480,
}: NodeResourceAlertParameters = {}): RuleDefinition {
  return nodeResourceAlertRule({
    trigger: {
      id: "memory",
      type: "node_resource",
      condition: "threshold_exceeded",
      metric: "memory",
      usagePercentThreshold: 90,
      minAvailableGib: 1,
      sustainedSeconds: 120,
      recoveryMarginPercent: 5,
    },
    messageTemplate: "[노드 자원 경고] {{nodeLabel}} 노드의 RAM {{reasonSummary}} (현재 {{currentValue}}, 임계치 {{thresholdValue}}, 지속 {{sustainedText}})\n할 일이 없으면 [SILENT]만 답하세요.",
    cooldownSeconds,
    maxPerDay,
  });
}

export function buildNodeResourceDiskAlert({
  cooldownSeconds = 1800,
  maxPerDay = 480,
}: NodeResourceAlertParameters = {}): RuleDefinition {
  return nodeResourceAlertRule({
    trigger: {
      id: "disk",
      type: "node_resource",
      condition: "threshold_exceeded",
      metric: "disk",
      usagePercentThreshold: 90,
      minAvailableGib: 5,
      sustainedSeconds: 60,
      recoveryMarginPercent: 5,
    },
    messageTemplate: "[노드 자원 경고] {{nodeLabel}} 노드의 DISK {{reasonSummary}} (현재 {{currentValue}}, 임계치 {{thresholdValue}}, 지속 {{sustainedText}})\n할 일이 없으면 [SILENT]만 답하세요.",
    cooldownSeconds,
    maxPerDay,
  });
}

export function buildNodeResourceRecovered({
  cooldownSeconds = 0,
  maxPerDay = 480,
}: NodeResourceAlertParameters = {}): RuleDefinition {
  return nodeResourceAlertRule({
    trigger: {
      id: "recovered",
      type: "node_resource",
      condition: "recovered",
      metric: "any",
      sustainedSeconds: 0,
    },
    messageTemplate: "[노드 자원 회복] {{nodeLabel}} 노드의 {{metricLabel}} 자원이 정상 범위로 회복했습니다 ({{resourcesSummary}})\n보류 또는 대기 작업 재개를 검토할 수 있습니다. 할 일이 없으면 [SILENT]만 답하세요.",
    cooldownSeconds,
    maxPerDay,
  });
}

export function buildNodeResourceLowLoad({
  cooldownSeconds = 1800,
  maxPerDay = 480,
}: NodeResourceAlertParameters = {}): RuleDefinition {
  return nodeResourceAlertRule({
    trigger: {
      id: "low_load",
      type: "node_resource",
      condition: "low_load",
      cpuMaxUsagePercent: 35,
      memoryMaxUsagePercent: 70,
      diskMaxUsagePercent: 80,
      sustainedSeconds: 300,
    },
    messageTemplate: "[노드 자원 여유] {{nodeLabel}} 노드가 {{sustainedText}} 이상 저부하 상태입니다 ({{resourcesSummary}}).{{resumableSummaryBlock}}\n보류 또는 대기 작업의 자동 재개 여부를 검토해 주세요. 할 일이 없으면 [SILENT]만 답하세요.",
    cooldownSeconds,
    maxPerDay,
  });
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
