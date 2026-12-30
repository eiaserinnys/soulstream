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
};

const ROLE_KEYS: Record<string, string> = {
  triage: "triage",
};

const PRESET_KEYS: Record<string, string> = {
  "three-failures@1": "threeFailures",
};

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
