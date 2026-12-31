import {
  THREE_FAILURES_PRESET,
  threeFailuresDefinition,
  type AutomationAction,
  type AutomationCatalog,
  type AutomationRule,
  type NodeResourceCondition,
  type NodeResourceMetric,
  type NodeResourceTrigger,
  type RuleDefinition,
  type ValidationIssue,
} from "../../lib/automation-api";

export const TOP_LEVEL_PATHS = new Set([
  "name",
  "description",
  "folderId",
  "preset",
  "scopeKind",
  "inheritToChildren",
  "enabled",
]);

export const ADVANCED_PATHS = [
  "definition.cooldownSeconds",
  "definition.maxPerDay",
  "definition.onUnknown",
];

export const BINDING_ROLES = ["triage", "advisor", "implementer", "repoPusher"] as const;

export function defaultActionForType(type: string, catalog: AutomationCatalog): AutomationAction {
  if (type === "deny") return { type: "deny", guidance: "" };
  const terminal = catalog.actions.find(item => item.type === type)?.terminal ?? false;
  const role = catalog.roles[0] ?? "triage";
  if (type === "create_linked_card") {
    return {
      type, terminal, linkType: "escalation", returnOn: ["done", "cancelled"], assigneeBinding: role, folder: "source",
    };
  }
  if (type === "intervene_session") {
    return { type, terminal, targetBinding: "card.assignee_session", messageTemplate: "" };
  }
  if (type === "reassign_card") {
    return { type, terminal, assigneeBinding: "triage", keepWorktree: true, keepReviewCount: true };
  }
  if (type === "ask_question") {
    return {
      type, terminal, to: "folder.owner", questionTitleTemplate: "", questionTextTemplate: "",
      options: [{ id: "option-1", label: "" }],
    };
  }
  return { type, terminal };
}

export function defaultRuleWhen(catalog: AutomationCatalog): RuleDefinition["when"] {
  return { fact: catalog.facts[0] ?? "card.status", op: "eq", value: "" };
}

export function newRuleDefinition(catalog: AutomationCatalog): RuleDefinition {
  const event = catalog.events[0]?.type ?? "card.status_entered";
  const actionType = catalog.actions.find(item => item.type !== "deny")?.type ?? "create_linked_card";
  return {
    plane: "automation",
    trigger: { id: "event", type: "event", event },
    when: defaultRuleWhen(catalog),
    then: [defaultActionForType(actionType, catalog)],
    cooldownSeconds: 60,
    maxPerDay: 10,
  };
}

export function initialDefinition(
  rule: AutomationRule | null | undefined,
  presetId: string | undefined,
  catalog: AutomationCatalog,
): RuleDefinition {
  if (rule?.revision?.definition) return structuredClone(rule.revision.definition);
  if (presetId === THREE_FAILURES_PRESET || (presetId && catalog.presets.includes(presetId))) {
    return threeFailuresDefinition();
  }
  return newRuleDefinition(catalog);
}

export function normalizeIssuePath(path: string): string {
  const value = path || "definition";
  if (value.startsWith("definition") || TOP_LEVEL_PATHS.has(value)) return value;
  return `definition.${value}`;
}

export type MappedIssue = {
  rawPath: string;
  normalizedPath: string;
  message: string;
};

export function mapValidationIssues(issues: ValidationIssue[]): {
  fieldErrors: Record<string, string>;
  issues: MappedIssue[];
} {
  const fieldErrors: Record<string, string> = {};
  const mapped: MappedIssue[] = [];
  for (const issue of issues) {
    const normalizedPath = normalizeIssuePath(issue.path);
    mapped.push({ rawPath: issue.path, normalizedPath, message: issue.message });
    if (!(normalizedPath in fieldErrors)) fieldErrors[normalizedPath] = issue.message;
  }
  return { fieldErrors, issues: mapped };
}

export function isAdvancedPath(path: string): boolean {
  return ADVANCED_PATHS.some(prefix => path === prefix || path.startsWith(`${prefix}.`));
}

export function numberFrom(value: string): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function optionalNumberFrom(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number.parseFloat(trimmed);
  return Number.isNaN(parsed) ? undefined : parsed;
}

export function nullableNumberFrom(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number.parseFloat(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

export const NODE_RESOURCE_METRICS: NodeResourceMetric[] = ["any", "cpu", "memory", "disk"];

export function nodeResourceTriggerFor(
  id: string,
  condition: NodeResourceCondition,
  cooldownSeconds?: number,
): NodeResourceTrigger {
  const cooldown = cooldownSeconds !== undefined ? { cooldownSeconds } : {};
  if (condition === "low_load") {
    return {
      id, type: "node_resource", condition, cpuMaxUsagePercent: 30, memoryMaxUsagePercent: 50,
      diskMaxUsagePercent: 80, sustainedSeconds: 600, ...cooldown,
    };
  }
  if (condition === "recovered") {
    return { id, type: "node_resource", condition, metric: "any", sustainedSeconds: 0, ...cooldown };
  }
  return {
    id, type: "node_resource", condition: "threshold_exceeded", metric: "cpu",
    usagePercentThreshold: 90, loadPerCoreThreshold: 2, sustainedSeconds: 180, recoveryMarginPercent: 5, ...cooldown,
  };
}

export function withNodeResourceCondition(
  current: NodeResourceTrigger,
  condition: NodeResourceCondition,
): NodeResourceTrigger {
  if (current.condition === condition) return current;
  return nodeResourceTriggerFor(current.id, condition, current.cooldownSeconds);
}

export function withNodeResourceMetric(
  current: NodeResourceTrigger,
  metric: NodeResourceMetric,
): NodeResourceTrigger {
  if (current.condition === "low_load") return current;
  const cooldown = current.cooldownSeconds !== undefined ? { cooldownSeconds: current.cooldownSeconds } : {};
  if (metric === "any") {
    return {
      id: current.id, type: "node_resource", condition: current.condition, metric: "any",
      sustainedSeconds: current.sustainedSeconds ?? 0, ...cooldown,
    };
  }
  const next: NodeResourceTrigger = {
    id: current.id, type: "node_resource", condition: current.condition, metric,
    usagePercentThreshold: current.usagePercentThreshold ?? 90,
    sustainedSeconds: current.sustainedSeconds ?? 0,
    recoveryMarginPercent: current.recoveryMarginPercent ?? 5,
    ...cooldown,
  };
  if (metric === "cpu") {
    next.loadPerCoreThreshold = current.metric === "cpu" && current.loadPerCoreThreshold !== undefined
      ? current.loadPerCoreThreshold
      : 2;
  } else {
    next.minAvailableGib = current.metric === metric && current.minAvailableGib !== undefined
      ? current.minAvailableGib
      : null;
  }
  return next;
}
