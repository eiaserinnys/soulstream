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
};

const PRESET_KEYS: Record<string, string> = {
  "three-failures@1": "threeFailures",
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
