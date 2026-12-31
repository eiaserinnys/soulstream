import type {
  ProcessPlane,
  ProcessRuleHealthState,
  ProcessStageHealth,
  ProcessStageRule,
  ProcessStageView,
  ProcessView,
  RecurringFacadeHealthState,
  RecurringScheduleKind,
} from "../../lib/process-view-api";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export type BadgeVariant = "default" | "destructive" | "error" | "info" | "outline" | "secondary" | "success" | "warning";
export type KillBadgeState = "inactive" | "protected" | "paused";

const PREFIX = "automation.processControl";

export function planeLabel(t: Translate, plane: ProcessPlane): string {
  return t(`${PREFIX}.rule.${plane === "guard" ? "planeGuard" : "planeAutomation"}`);
}

const RULE_HEALTH_KEYS: Record<ProcessRuleHealthState, string> = {
  healthy: "healthHealthy",
  tripped: "healthTripped",
  setup_required: "healthSetupRequired",
  needs_review: "healthNeedsReview",
};

export function ruleHealthLabel(t: Translate, health: ProcessRuleHealthState): string {
  return t(`${PREFIX}.rule.${RULE_HEALTH_KEYS[health]}`);
}

export function ruleHealthVariant(health: ProcessRuleHealthState): BadgeVariant {
  if (health === "healthy") return "success";
  if (health === "tripped") return "error";
  return "warning";
}

export function healthGuidance(t: Translate, health: ProcessRuleHealthState): string {
  return t(`${PREFIX}.detail.healthGuidance.${health}`);
}

export function stageLaneLabel(t: Translate, lane: ProcessPlane): string {
  return t(`${PREFIX}.flow.${lane === "guard" ? "laneGuard" : "laneAutomation"}`);
}

export function stageHealthLabel(t: Translate, health: ProcessStageHealth): string {
  const key = health === "healthy" ? "stageHealthy" : health === "unhealthy" ? "stageUnhealthy" : "stageEmpty";
  return t(`${PREFIX}.flow.${key}`);
}

export function stageHealthVariant(health: ProcessStageHealth): BadgeVariant {
  if (health === "healthy") return "success";
  if (health === "unhealthy") return "error";
  return "outline";
}

export function ruleKillBadge(rule: Pick<ProcessStageRule, "enabled" | "plane">, killSwitchActive: boolean): KillBadgeState | null {
  if (!rule.enabled) return "inactive";
  if (!killSwitchActive) return null;
  return rule.plane === "guard" ? "protected" : "paused";
}

export function killBadgeLabel(t: Translate, state: KillBadgeState): string {
  if (state === "inactive") return t(`${PREFIX}.killSwitch.inactive`);
  if (state === "protected") return t(`${PREFIX}.killSwitch.protected`);
  return t(`${PREFIX}.killSwitch.paused`);
}

export function killBadgeVariant(state: KillBadgeState): BadgeVariant {
  if (state === "inactive") return "secondary";
  if (state === "protected") return "info";
  return "warning";
}

export function scheduleKindLabel(t: Translate, kind: RecurringScheduleKind): string {
  const key = kind === "cron" ? "scheduleCron" : kind === "once" ? "scheduleOnce" : "scheduleEvent";
  return t(`${PREFIX}.facade.${key}`);
}

export function facadeHealthLabel(t: Translate, health: RecurringFacadeHealthState): string {
  return t(`${PREFIX}.facade.${health === "healthy" ? "healthHealthy" : "healthError"}`);
}

export function orderStages(stages: ProcessStageView[]): ProcessStageView[] {
  return [...stages].sort((a, b) => a.order - b.order);
}

export function collectProblemRules(view: ProcessView): ProcessStageRule[] {
  const seen = new Set<string>();
  const result: ProcessStageRule[] = [];
  for (const stage of orderStages(view.stages)) {
    for (const rule of stage.rules) {
      if (rule.healthState === "healthy" || seen.has(rule.ruleId)) continue;
      seen.add(rule.ruleId);
      result.push(rule);
    }
  }
  for (const rule of view.unassignedRules) {
    if (rule.healthState === "healthy" || seen.has(rule.ruleId)) continue;
    seen.add(rule.ruleId);
    result.push(rule);
  }
  return result;
}
