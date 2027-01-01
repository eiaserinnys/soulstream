import type { AutomationAction } from "../../lib/automation-api";
import {
  catalogActionLabel,
  catalogEventLabel,
  catalogLinkTypeLabel,
  catalogRoleLabel,
  factLabel,
  editorPlaneLabel,
  nodeResourceConditionLabel,
  nodeResourceMetricLabel,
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

function targetBindingLabel(t: Translate, value: string): string {
  if (value === "card.assignee_session") return t("automation.editor.targetBindingAssigneeSession");
  if (value === "folder.advisor") return t("automation.editor.targetBindingFolderAdvisor");
  if (value === "librarian.team") return t("automation.editor.targetBindingLibrarianTeam");
  if (value === "pas.node_alerts") return t("automation.editor.targetBindingNodeAlertsPas");
  return value;
}

function questionEffectLabel(t: Translate, value: string): string {
  if (value === "cancel_card") return t("automation.editor.questionEffectCancelCard");
  if (value === "accept_as_is") return t("automation.editor.questionEffectAcceptAsIs");
  if (value === "replay_run") return t("automation.editor.questionEffectReplayRun");
  return value;
}

function formatOption(t: Translate, option: unknown): string {
  if (!option || typeof option !== "object") return rawValue(option);
  const record = option as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof record.label === "string") parts.push(record.label);
  if (typeof record.id === "string") parts.push(`${t("automation.editor.optionId")}: ${record.id}`);
  if (typeof record.description === "string" && record.description) {
    parts.push(`${t("automation.editor.optionDescription")}: ${record.description}`);
  }
  if (typeof record.effect === "string") {
    parts.push(`${t("automation.editor.optionEffect")}: ${questionEffectLabel(t, record.effect)}`);
  }
  return parts.join(" · ") || rawValue(option);
}

function actionValue(t: Translate, action: AutomationAction, includeGuidance = true): string {
  const parts: string[] = [catalogActionLabel(t, action.type)];
  if (includeGuidance && typeof action.guidance === "string" && action.guidance) {
    parts.push(`${t("automation.editor.actionGuidance")}: ${action.guidance}`);
  }
  if (typeof action.linkType === "string") parts.push(`${t("automation.editor.linkType")}: ${catalogLinkTypeLabel(t, action.linkType)}`);
  if (Array.isArray(action.returnOn)) {
    const states = action.returnOn.map(state => state === "done" ? t("automation.editor.returnDone") : t("automation.editor.returnCancelled"));
    parts.push(`${t("automation.editor.returnOn")}: ${states.length ? states.join(", ") : t("automation.revisions.noneValue")}`);
  }
  if (typeof action.assigneeBinding === "string") parts.push(`${t("automation.editor.assigneeBinding")}: ${catalogRoleLabel(t, action.assigneeBinding)}`);
  if (typeof action.folder === "string") {
    parts.push(`${t("automation.editor.folderTarget")}: ${action.folder === "source" ? t("automation.editor.folderSource") : action.folder}`);
  }
  if (typeof action.targetBinding === "string") {
    parts.push(`${t("automation.editor.targetBinding")}: ${targetBindingLabel(t, action.targetBinding)}`);
  }
  if (typeof action.messageTemplate === "string") {
    parts.push(`${t("automation.editor.messageTemplate")}: ${action.messageTemplate || t("automation.revisions.noneValue")}`);
  }
  if (action.deliveryIntent === "durable_next_turn") {
    parts.push(`${t("automation.editor.deliveryIntent")}: ${t("automation.editor.deliveryIntentDurableNextTurn")}`);
  }
  if (typeof action.cardLimit === "number") parts.push(`${t("automation.editor.cardLimit")}: ${action.cardLimit}`);
  if (typeof action.keepWorktree === "boolean") {
    parts.push(`${t("automation.editor.keepWorktree")}: ${booleanLabel(t, action.keepWorktree)}`);
  }
  if (typeof action.keepReviewCount === "boolean") {
    parts.push(`${t("automation.editor.keepReviewCount")}: ${booleanLabel(t, action.keepReviewCount)}`);
  }
  if (typeof action.handoffTemplate === "string") {
    parts.push(`${t("automation.editor.handoffTemplate")}: ${action.handoffTemplate || t("automation.revisions.noneValue")}`);
  }
  if (typeof action.to === "string") {
    parts.push(`${t("automation.editor.to")}: ${action.to === "folder.owner" ? t("automation.editor.toFolderOwner") : action.to}`);
  }
  if (typeof action.deliverTo === "string") {
    parts.push(`${t("automation.editor.deliverTo")}: ${action.deliverTo === "card.assignee_session" ? t("automation.editor.deliverToAssigneeSession") : action.deliverTo}`);
  }
  if (typeof action.questionTitleTemplate === "string") {
    parts.push(`${t("automation.editor.questionTitleTemplate")}: ${action.questionTitleTemplate || t("automation.revisions.noneValue")}`);
  }
  if (typeof action.questionTextTemplate === "string") {
    parts.push(`${t("automation.editor.questionTextTemplate")}: ${action.questionTextTemplate || t("automation.revisions.noneValue")}`);
  }
  if (Array.isArray(action.options)) {
    const options = action.options.map(option => formatOption(t, option)).join(" / ");
    parts.push(`${t("automation.editor.options")}: ${options || t("automation.revisions.noneValue")}`);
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

export function formatTrigger(t: Translate, value: unknown): string {
  if (!value || typeof value !== "object") return rawValue(value);
  const trigger = value as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof trigger.type === "string") parts.push(triggerTypeLabel(t, trigger.type));
  if (typeof trigger.event === "string") parts.push(catalogEventLabel(t, trigger.event));
  if (typeof trigger.condition === "string") {
    parts.push(t("automation.revisions.triggerCondition", { value: nodeResourceConditionLabel(t, trigger.condition) }));
  }
  if (typeof trigger.metric === "string") {
    parts.push(t("automation.revisions.triggerMetric", { value: nodeResourceMetricLabel(t, trigger.metric) }));
  }
  if (typeof trigger.id === "string" && trigger.id) parts.push(`${t("automation.editor.triggerId")}: ${trigger.id}`);
  if (typeof trigger.threshold === "number") parts.push(`${t("automation.editor.threshold")}: ${trigger.threshold}`);
  if (typeof trigger.windowDays === "number") {
    parts.push(t("automation.revisions.triggerWindowDays", { value: trigger.windowDays }));
  }
  if (typeof trigger.distinctBy === "string" && trigger.distinctBy) {
    parts.push(t("automation.revisions.triggerDistinctBy", { value: trigger.distinctBy }));
  }
  if (typeof trigger.usagePercentThreshold === "number") {
    parts.push(t("automation.revisions.triggerUsagePercentThreshold", { value: trigger.usagePercentThreshold }));
  }
  if (typeof trigger.loadPerCoreThreshold === "number") {
    parts.push(t("automation.revisions.triggerLoadPerCoreThreshold", { value: trigger.loadPerCoreThreshold }));
  }
  if (typeof trigger.minAvailableGib === "number") {
    parts.push(t("automation.revisions.triggerMinAvailableGib", { value: trigger.minAvailableGib }));
  }
  if (typeof trigger.cpuMaxUsagePercent === "number") {
    parts.push(t("automation.revisions.triggerCpuMaxUsagePercent", { value: trigger.cpuMaxUsagePercent }));
  }
  if (typeof trigger.memoryMaxUsagePercent === "number") {
    parts.push(t("automation.revisions.triggerMemoryMaxUsagePercent", { value: trigger.memoryMaxUsagePercent }));
  }
  if (typeof trigger.diskMaxUsagePercent === "number") {
    parts.push(t("automation.revisions.triggerDiskMaxUsagePercent", { value: trigger.diskMaxUsagePercent }));
  }
  if (typeof trigger.sustainedSeconds === "number") {
    parts.push(t("automation.revisions.triggerSustainedSeconds", { value: trigger.sustainedSeconds }));
  }
  if (typeof trigger.recoveryMarginPercent === "number") {
    parts.push(t("automation.revisions.triggerRecoveryMarginPercent", { value: trigger.recoveryMarginPercent }));
  }
  if (typeof trigger.everyDays === "number") {
    parts.push(t("automation.revisions.triggerEveryDays", { value: trigger.everyDays }));
  }
  if (typeof trigger.everySeconds === "number") {
    parts.push(t("automation.revisions.triggerEverySeconds", { value: trigger.everySeconds }));
  }
  if (trigger.first === "immediate") parts.push(`${t("automation.revisions.triggerFirst")}: ${t("automation.revisions.triggerFirstImmediate")}`);
  if (trigger.first === "after_interval") parts.push(`${t("automation.revisions.triggerFirst")}: ${t("automation.revisions.triggerFirstAfterInterval")}`);
  if (trigger.anchor === "last_regular_claim") parts.push(`${t("automation.revisions.triggerAnchor")}: ${t("automation.revisions.triggerAnchorLastRegularClaim")}`);
  if (trigger.anchor === "last_fired") parts.push(`${t("automation.revisions.triggerAnchor")}: ${t("automation.revisions.triggerAnchorLastFired")}`);
  if (trigger.misfire === "coalesce") parts.push(`${t("automation.revisions.triggerMisfire")}: ${t("automation.revisions.triggerMisfireCoalesce")}`);
  if (typeof trigger.cooldownSeconds === "number") {
    parts.push(t("automation.revisions.triggerCooldown", { value: trigger.cooldownSeconds }));
  }
  if (trigger.onSuppressed === "drop") parts.push(`${t("automation.revisions.triggerOnSuppressed")}: ${t("automation.revisions.triggerOnSuppressedDrop")}`);
  if (trigger.onSuppressed === "coalesce") parts.push(`${t("automation.revisions.triggerOnSuppressed")}: ${t("automation.revisions.triggerOnSuppressedCoalesce")}`);
  return parts.join(" · ") || rawValue(value);
}

function formatAdditionalTriggers(t: Translate, value: unknown): string {
  if (!Array.isArray(value)) return rawValue(value);
  if (value.length === 0) return t("automation.revisions.noneValue");
  return value.map(item => formatTrigger(t, item)).join("\n");
}

export function formatChangeValue(t: Translate, field: string, value: unknown, folderName?: string): string {
  const normalized = field.replace(/^definition\./, "");
  const root = normalized.split(".")[0];
  if (value === undefined || value === null) {
    if (root === "mode") return t("automation.editor.modeLive");
    if (root === "requireApproval") return booleanLabel(t, false);
    if (root === "onUnknown") return t("automation.revisions.onUnknownDefaultAllow");
    if (root === "processStage") return t("automation.editor.processStageNone");
    if (root === "additionalTriggers") return t("automation.revisions.noneValue");
    return t("automation.revisions.noValue");
  }
  if (root === "scope" || root === "scopeKind" || root === "scopeTargetId" || root === "folderId") {
    return formatScope(t, value, folderName);
  }
  if (root === "plane") {
    if (value === "guard" || value === "automation") return editorPlaneLabel(t, value);
    return rawValue(value);
  }
  if (root === "mode") {
    if (value === "live") return t("automation.editor.modeLive");
    if (value === "shadow") return t("automation.editor.modeShadow");
    return rawValue(value);
  }
  if (root === "processStage") return processStageLabel(t, typeof value === "string" ? value : null) ?? rawValue(value);
  if (root === "onUnknown") {
    if (value === "deny") return t("automation.editor.onUnknownDeny");
    if (value === "allow") return t("automation.editor.onUnknownAllow");
    return rawValue(value);
  }
  if (root === "requireApproval" || root === "enabled" || root === "terminal" || root === "inheritToChildren") {
    return typeof value === "boolean" ? booleanLabel(t, value) : rawValue(value);
  }
  if (root === "cooldownSeconds") {
    return typeof value === "number" ? t("automation.revisions.valueSeconds", { value }) : rawValue(value);
  }
  if (root === "maxPerDay") {
    return typeof value === "number" ? t("automation.revisions.valuePerDay", { value }) : rawValue(value);
  }
  if (normalized === "trigger.event" || normalized === "event" || normalized === "eventType") return catalogEventLabel(t, String(value));
  if (normalized === "trigger.type") return triggerTypeLabel(t, String(value));
  if (normalized === "trigger.id") return rawValue(value);
  if (root === "when") return formatPredicate(t, value);
  if (root === "then") return formatActionList(t, value);
  if (root === "trigger") return formatTrigger(t, value);
  if (root === "additionalTriggers") return formatAdditionalTriggers(t, value);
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
  triggerId: "shadowFieldTriggerId",
  wouldFire: "shadowFieldWouldFire",
  reason: "shadowFieldReason",
  targetSessionId: "shadowFieldTargetSessionId",
  nextRunAt: "shadowFieldNextRunAt",
  triggerKind: "shadowFieldTriggerKind",
  sessionId: "shadowFieldSessionId",
  regularAt: "shadowFieldRegularAt",
  extraAt: "shadowFieldExtraAt",
  hasPendingReply: "shadowFieldHasPendingReply",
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
