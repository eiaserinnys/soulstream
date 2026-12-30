import {
  THREE_FAILURES_PRESET,
  threeFailuresDefinition,
  type AutomationCatalog,
  type AutomationRule,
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

export function newRuleDefinition(catalog: AutomationCatalog): RuleDefinition {
  const event = catalog.events[0]?.type ?? "card.status_entered";
  const actionType = catalog.actions[0]?.type ?? "create_linked_card";
  const role = catalog.roles[0] ?? "triage";
  return {
    plane: "automation",
    trigger: { id: "event", type: "event", event },
    when: { fact: catalog.facts[0] ?? "card.status", op: "eq", value: "" },
    then: [{
      type: actionType,
      terminal: catalog.actions[0]?.terminal ?? false,
      linkType: "escalation",
      returnOn: ["done", "cancelled"],
      assigneeBinding: role,
      folder: "source",
    }],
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
