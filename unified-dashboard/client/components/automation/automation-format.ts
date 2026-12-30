import type { AutomationAction } from "../../lib/automation-api";
import {
  catalogActionLabel,
  catalogEventLabel,
  catalogLinkTypeLabel,
  catalogRoleLabel,
  factLabel,
  editorPlaneLabel,
  predicateOperatorLabel,
  processStageLabel,
  triggerTypeLabel,
} from "./automation-labels";

type Translate = (key: string, options?: Record<string, unknown>) => string;

function rawValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value, null, 2) ?? "";
}

export function booleanLabel(t: Translate, value: boolean): string {
  return value ? t("automation.revisions.booleanTrue") : t("automation.revisions.booleanFalse");
}

export function predicateValueLabel(t: Translate, value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return booleanLabel(t, value);
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return rawValue(value);
}

export function formatPredicate(t: Translate, predicate: unknown): string {
  if (!predicate || typeof predicate !== "object") return rawValue(predicate);
  const node = predicate as Record<string, unknown>;
  if (Array.isArray(node.and)) return `${t("automation.editor.matchAnd")}: ${node.and.map(item => formatPredicate(t, item)).join(", ")}`;
  if (Array.isArray(node.or)) return `${t("automation.editor.matchOr")}: ${node.or.map(item => formatPredicate(t, item)).join(", ")}`;
  if (node.not !== undefined) return `${t("automation.editor.matchNot")}: ${formatPredicate(t, node.not)}`;
  if (typeof node.fact === "string" && typeof node.op === "string") {
    const left = factLabel(t, node.fact);
    const op = predicateOperatorLabel(t, node.op);
    if (node.op === "exists") return `${left} ${op} (${booleanLabel(t, node.value !== false)})`;
    if (Array.isArray(node.value)) return `${left} ${op} ${node.value.map(item => predicateValueLabel(t, item)).join(", ")}`;
    return `${left} ${op} ${predicateValueLabel(t, node.value)}`;
  }
  return rawValue(predicate);
}

function actionValue(t: Translate, action: AutomationAction, includeGuidance = true): string {
  const parts: string[] = [catalogActionLabel(t, action.type)];
  if (includeGuidance && typeof action.guidance === "string" && action.guidance) parts.push(`${t("automation.editor.actionGuidance")}: ${action.guidance}`);
  if (typeof action.linkType === "string") parts.push(`${t("automation.editor.linkType")}: ${catalogLinkTypeLabel(t, action.linkType)}`);
  if (typeof action.assigneeBinding === "string") parts.push(`${t("automation.editor.assigneeBinding")}: ${catalogRoleLabel(t, action.assigneeBinding)}`);
  if (typeof action.folder === "string") {
    parts.push(`${t("automation.editor.folderTarget")}: ${action.folder === "source" ? t("automation.editor.folderSource") : action.folder}`);
  }
  if (Array.isArray(action.returnOn) && action.returnOn.length > 0) {
    const states = action.returnOn.map(state => state === "done" ? t("automation.editor.returnDone") : t("automation.editor.returnCancelled"));
    parts.push(`${t("automation.editor.returnOn")}: ${states.join(", ")}`);
  }
  if (typeof action.terminal === "boolean") parts.push(`${t("automation.editor.terminal")}: ${booleanLabel(t, action.terminal)}`);
  return parts.join(" · ");
}

export function formatAction(t: Translate, action: AutomationAction | null | undefined, includeGuidance = true): string {
  if (!action) return t("automation.simulation.noAction");
  return actionValue(t, action, includeGuidance);
}

export function formatActionList(t: Translate, value: unknown): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return t("automation.simulation.noAction");
    return value.map(item => item && typeof item === "object" ? actionValue(t, item as AutomationAction) : rawValue(item)).join("\n");
  }
  if (value && typeof value === "object") return actionValue(t, value as AutomationAction);
  return rawValue(value);
}

export function formatScope(t: Translate, value: unknown, folderName?: string): string {
  if (typeof value === "string") {
    if (value === "system") return t("automation.editor.scopeSystem");
    if (value === "folder") return t("automation.editor.scopeFolder");
    return value;
  }
  if (!value || typeof value !== "object") return rawValue(value);
  const scope = value as Record<string, unknown>;
  if (scope.scopeKind === "system") return t("automation.editor.scopeSystem");
  if (scope.scopeKind === "folder") {
    const id = typeof scope.folderId === "string" ? scope.folderId : typeof scope.scopeTargetId === "string" ? scope.scopeTargetId : null;
    if (folderName) return `${t("automation.editor.scopeFolder")} · ${folderName}`;
    return id ? `${t("automation.editor.scopeFolder")} · ${id}` : t("automation.editor.scopeFolder");
  }
  return rawValue(value);
}

export function formatChangeValue(t: Translate, field: string, value: unknown, folderName?: string): string {
  if (value === undefined || value === null) return t("automation.revisions.noValue");
  const normalized = field.replace(/^definition\./, "");
  if (normalized === "scope" || normalized === "scopeKind" || normalized === "scopeTargetId" || normalized === "folderId") {
    return formatScope(t, value, folderName);
  }
  if (normalized === "plane") {
    if (value === "guard" || value === "automation") return editorPlaneLabel(t, value);
    return rawValue(value);
  }
  if (normalized === "mode") {
    if (value === "live") return t("automation.editor.modeLive");
    if (value === "shadow") return t("automation.editor.modeShadow");
    return rawValue(value);
  }
  if (normalized === "processStage") return processStageLabel(t, typeof value === "string" ? value : null) ?? rawValue(value);
  if (normalized === "requireApproval" || normalized === "enabled" || normalized === "terminal" || normalized === "inheritToChildren") {
    return typeof value === "boolean" ? booleanLabel(t, value) : rawValue(value);
  }
  if (normalized === "trigger.event" || normalized === "event" || normalized === "eventType") return catalogEventLabel(t, String(value));
  if (normalized === "trigger.type") return triggerTypeLabel(t, String(value));
  if (normalized === "trigger.id") return rawValue(value);
  if (normalized === "when" || normalized.startsWith("when.")) return formatPredicate(t, value);
  if (normalized === "then" || normalized.startsWith("then.")) return formatActionList(t, value);
  if (normalized === "trigger") {
    if (value && typeof value === "object") {
      const trigger = value as Record<string, unknown>;
      const type = typeof trigger.type === "string" ? triggerTypeLabel(t, trigger.type) : "";
      const event = typeof trigger.event === "string" ? catalogEventLabel(t, trigger.event) : "";
      return [type, event].filter(Boolean).join(" · ") || rawValue(value);
    }
    return rawValue(value);
  }
  if (typeof value === "boolean") return booleanLabel(t, value);
  if (typeof value === "string") return value;
  return rawValue(value);
}

export function suppressReasonLabel(t: Translate, reason: string): string {
  if (reason === "hop_limit") return t("automation.simulation.suppressHopLimit");
  if (reason === "kill_switch") return t("automation.simulation.suppressKillSwitch");
  return reason;
}

const SHADOW_FIELD_KEYS: Record<string, string> = {
  decision: "shadowFieldDecision",
  plannedAction: "shadowFieldPlannedAction",
  guidance: "shadowFieldGuidance",
  matched: "shadowFieldMatched",
  plane: "shadowFieldPlane",
  factsEvaluated: "shadowFieldFacts",
  predicateTrace: "shadowFieldPredicateTrace",
  safety: "shadowFieldSafety",
  ruleName: "shadowFieldRuleName",
  automationDecision: "shadowFieldAutomationDecision",
  legacyDecision: "shadowFieldLegacyDecision",
};

export function shadowFieldLabel(t: Translate, field: string): string {
  const suffix = SHADOW_FIELD_KEYS[field];
  if (!suffix) return field;
  const key = `automation.runs.${suffix}`;
  const label = t(key);
  return label === key ? field : label;
}

export function shadowMismatchLabel(t: Translate, fields: string[]): string {
  return fields.map(field => shadowFieldLabel(t, field)).join(", ");
}
