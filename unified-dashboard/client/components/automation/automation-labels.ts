import type { AutomationRule } from "../../lib/automation-api";

type Translate = (key: string, options?: Record<string, unknown>) => string;

const EVENT_KEYS: Record<string, string> = {
  "card.status_entered": "statusEntered",
  "card.work_failed": "workFailed",
  "card.attempt_succeeded": "attemptSucceeded",
  "card.completed": "completed",
  "card.cancelled": "cancelled",
  "card.reopened": "reopened",
  "card.manual_reset": "manualReset",
  "automation.run_suppressed": "runSuppressed",
  "node.resource_threshold_exceeded": "nodeResourceThresholdExceeded",
  "node.resource_recovered": "nodeResourceRecovered",
  "node.resource_low_load": "nodeResourceLowLoad",
};

const ACTION_KEYS: Record<string, string> = {
  create_linked_card: "createLinkedCard",
  intervene_session: "interveneSession",
  deny: "deny",
  reassign_card: "reassignCard",
  ask_question: "askQuestion",
};

const ROLE_KEYS: Record<string, string> = {
  triage: "triage",
  advisor: "advisor",
  implementer: "implementer",
  repoPusher: "repoPusher",
};

const PRESET_KEYS: Record<string, string> = {
  "three-failures@1": "threeFailures",
  "node-resource-cpu-alert@1": "nodeResourceCpuAlert",
  "node-resource-memory-alert@1": "nodeResourceMemoryAlert",
  "node-resource-disk-alert@1": "nodeResourceDiskAlert",
  "node-resource-recovered@1": "nodeResourceRecovered",
  "node-resource-low-load@1": "nodeResourceLowLoad",
};

const FACT_KEYS: Record<string, string> = {
  "card.linkedAs": "linkedAs",
  "card.status": "status",
  "card.folderId": "folderId",
  "card.archived": "archived",
  "actor.kind": "actorKind",
  "node.id": "nodeId",
  "node.metric": "nodeMetric",
  "node.triggerReason": "nodeTriggerReason",
};

const OP_KEYS: Record<string, string> = {
  eq: "opEq",
  neq: "opNeq",
  in: "opIn",
  not_in: "opNotIn",
  gte: "opGte",
  lte: "opLte",
  exists: "opExists",
};

const LINK_TYPE_KEYS: Record<string, string> = {
  escalation: "escalation",
  advise: "advise",
};

const TRIGGER_TYPE_KEYS: Record<string, string> = {
  threshold: "triggerThresholdType",
  event: "triggerEventType",
  interval: "triggerIntervalType",
  node_resource: "triggerNodeResourceType",
};

const CONDITION_KEYS: Record<string, string> = {
  threshold_exceeded: "triggerConditionThresholdExceeded",
  recovered: "triggerConditionRecovered",
  low_load: "triggerConditionLowLoad",
};

const METRIC_KEYS: Record<string, string> = {
  any: "triggerMetricAny",
  cpu: "triggerMetricCpu",
  memory: "triggerMetricMemory",
  disk: "triggerMetricDisk",
};

const PROCESS_STAGE_KEYS: Record<string, string> = {
  failure_response: "failureResponse",
  review: "review",
  publish: "publish",
  closing: "closing",
  recurring_report: "recurringReport",
  session_assignment: "sessionAssignment",
  deploy: "deploy",
};

export const DEFAULT_PROCESS_STAGES = Object.keys(PROCESS_STAGE_KEYS);

function catalogLabel(t: Translate, section: string, keys: Record<string, string>, value: string): string {
  const suffix = keys[value];
  if (!suffix) return value;
  const key = `automation.catalog.${section}.${suffix}`;
  const label = t(key);
  return label === key ? value : label;
}

export function catalogEventLabel(t: Translate, eventType: string): string {
  return catalogLabel(t, "events", EVENT_KEYS, eventType);
}

export function catalogActionLabel(t: Translate, actionType: string): string {
  return catalogLabel(t, "actions", ACTION_KEYS, actionType);
}

export function catalogRoleLabel(t: Translate, role: string): string {
  return catalogLabel(t, "roles", ROLE_KEYS, role);
}

export function catalogPresetLabel(t: Translate, presetId: string): string {
  return catalogLabel(t, "presets", PRESET_KEYS, presetId);
}

export function catalogLinkTypeLabel(t: Translate, linkType: string): string {
  return catalogLabel(t, "linkTypes", LINK_TYPE_KEYS, linkType);
}

export function factLabel(t: Translate, fact: string): string {
  const suffix = FACT_KEYS[fact];
  if (!suffix) return fact;
  const key = `automation.predicate.facts.${suffix}`;
  const label = t(key);
  return label === key ? fact : label;
}

export function predicateOperatorLabel(t: Translate, op: string): string {
  const suffix = OP_KEYS[op];
  if (!suffix) return op;
  const key = `automation.editor.${suffix}`;
  const label = t(key);
  return label === key ? op : label;
}

export function triggerTypeLabel(t: Translate, triggerType: string): string {
  const suffix = TRIGGER_TYPE_KEYS[triggerType];
  if (!suffix) return triggerType;
  const key = `automation.editor.${suffix}`;
  const label = t(key);
  return label === key ? triggerType : label;
}

export function nodeResourceConditionLabel(t: Translate, condition: string): string {
  const suffix = CONDITION_KEYS[condition];
  if (!suffix) return condition;
  const key = `automation.editor.${suffix}`;
  const label = t(key);
  return label === key ? condition : label;
}

export function nodeResourceMetricLabel(t: Translate, metric: string): string {
  const suffix = METRIC_KEYS[metric];
  if (!suffix) return metric;
  const key = `automation.editor.${suffix}`;
  const label = t(key);
  return label === key ? metric : label;
}

export function processStageLabel(t: Translate, stage: string | null | undefined): string | null {
  if (!stage) return null;
  const suffix = PROCESS_STAGE_KEYS[stage];
  if (!suffix) return stage;
  const key = `automation.processStages.${suffix}`;
  const label = t(key);
  return label === key ? stage : label;
}

export function planeLabel(t: Translate, plane: string | null | undefined): string {
  return plane === "guard" ? t("automation.rules.planeGuard") : t("automation.rules.planeAutomation");
}

export function editorPlaneLabel(t: Translate, plane: string | null | undefined): string {
  return plane === "guard" ? t("automation.editor.planeGuard") : plane === "automation" ? t("automation.editor.planeAutomation") : plane ?? "";
}


export function killStateForRule(rule: AutomationRule, effectiveEnabled: boolean): "protected" | "paused" | null {
  if (!effectiveEnabled) return null;
  return (rule.plane ?? "automation") === "guard" ? "protected" : "paused";
}
