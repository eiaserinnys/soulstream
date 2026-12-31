import type { useTranslation } from "react-i18next";
import { ServerHttpError, readServerError } from "@seosoyoung/soul-ui/lib/server-http-error";

export type NodeResourceAlertMetricConfig = {
  enabled: boolean;
  usagePercentThreshold: number;
  sustainedSeconds: number;
  recoveryMarginPercent: number;
};

export type NodeResourceRecoveryConfig = {
  enabled: boolean;
};

export type NodeResourceLowLoadConfig = {
  enabled: boolean;
  cpuMaxUsagePercent: number;
  memoryMaxUsagePercent: number;
  diskMaxUsagePercent: number;
  sustainedSeconds: number;
  cooldownSeconds: number;
};

export type NodeResourceAlertConfig = {
  enabled: boolean;
  cooldownSeconds: number;
  recovery: NodeResourceRecoveryConfig;
  cpu: NodeResourceAlertMetricConfig & { loadPerCoreThreshold: number | null };
  memory: NodeResourceAlertMetricConfig & { minAvailableGib: number | null };
  disk: NodeResourceAlertMetricConfig & { minAvailableGib: number | null };
  lowLoad: NodeResourceLowLoadConfig;
};

export type NodeResourceAlertsPayload = {
  value: NodeResourceAlertConfig;
  version: number;
  source: "defaults" | "settings";
  updatedAt: string | null;
  updatedBy: string | null;
};

export const NODE_RESOURCE_ALERTS_ENDPOINT = "/api/admin/settings/node-resource-alerts";

export const NODE_RESOURCE_ALERTS_DEFAULTS: NodeResourceAlertConfig = {
  enabled: true,
  cooldownSeconds: 1800,
  recovery: { enabled: true },
  cpu: { enabled: true, usagePercentThreshold: 90, loadPerCoreThreshold: 2, sustainedSeconds: 180, recoveryMarginPercent: 5 },
  memory: { enabled: true, usagePercentThreshold: 90, minAvailableGib: 1, sustainedSeconds: 120, recoveryMarginPercent: 5 },
  disk: { enabled: true, usagePercentThreshold: 90, minAvailableGib: 5, sustainedSeconds: 60, recoveryMarginPercent: 5 },
  lowLoad: {
    enabled: true,
    cpuMaxUsagePercent: 35,
    memoryMaxUsagePercent: 70,
    diskMaxUsagePercent: 80,
    sustainedSeconds: 300,
    cooldownSeconds: 1800,
  },
};

export type MetricDraft = {
  enabled: boolean;
  usagePercentThreshold: string;
  secondary: string;
  sustainedSeconds: string;
  recoveryMarginPercent: string;
};

export type LowLoadDraft = {
  enabled: boolean;
  cpuMaxUsagePercent: string;
  memoryMaxUsagePercent: string;
  diskMaxUsagePercent: string;
  sustainedSeconds: string;
  cooldownMinutes: string;
};

export type AlertsDraft = {
  enabled: boolean;
  cooldownMinutes: string;
  recovery: { enabled: boolean };
  cpu: MetricDraft;
  memory: MetricDraft;
  disk: MetricDraft;
  lowLoad: LowLoadDraft;
};

type Translate = ReturnType<typeof useTranslation>["t"];
type MetricKey = "cpu" | "memory" | "disk";
type ValidationRule = { group: string; field: string; min: number; max: number; integer?: boolean };

const METRIC_KEYS: MetricKey[] = ["cpu", "memory", "disk"];
const GROUP_KEYS = {
  general: "settings.nodeResourceAlerts.generalTitle",
  cpu: "settings.nodeResourceAlerts.cpuTitle",
  memory: "settings.nodeResourceAlerts.memoryTitle",
  disk: "settings.nodeResourceAlerts.diskTitle",
  lowLoad: "settings.nodeResourceAlerts.lowLoadTitle",
} as const;
const FIELD_KEYS = {
  cooldown: "settings.nodeResourceAlerts.cooldownMinutes",
  usage: "settings.nodeResourceAlerts.usagePercentThreshold",
  load: "settings.nodeResourceAlerts.loadPerCoreThreshold",
  minAvailable: "settings.nodeResourceAlerts.minAvailableGib",
  sustained: "settings.nodeResourceAlerts.sustainedSeconds",
  recovery: "settings.nodeResourceAlerts.recoveryMarginPercent",
  lowLoadCpu: "settings.nodeResourceAlerts.lowLoadCpuMaxUsagePercent",
  lowLoadMemory: "settings.nodeResourceAlerts.lowLoadMemoryMaxUsagePercent",
  lowLoadDisk: "settings.nodeResourceAlerts.lowLoadDiskMaxUsagePercent",
  lowLoadSustained: "settings.nodeResourceAlerts.lowLoadSustainedSeconds",
  lowLoadCooldown: "settings.nodeResourceAlerts.lowLoadCooldownMinutes",
} as const;
const METRIC_FIELDS: Record<MetricKey, { group: string; secondary: string; secondaryMin: number; secondaryMax: number }> = {
  cpu: { group: GROUP_KEYS.cpu, secondary: FIELD_KEYS.load, secondaryMin: 0.1, secondaryMax: 100 },
  memory: { group: GROUP_KEYS.memory, secondary: FIELD_KEYS.minAvailable, secondaryMin: 0.1, secondaryMax: 1024 },
  disk: { group: GROUP_KEYS.disk, secondary: FIELD_KEYS.minAvailable, secondaryMin: 0.1, secondaryMax: 10240 },
};
const COOLDOWN_RULE: ValidationRule = { group: GROUP_KEYS.general, field: FIELD_KEYS.cooldown, min: 1, max: 1440 };
const LOW_LOAD_RULES = {
  cpu: { group: GROUP_KEYS.lowLoad, field: FIELD_KEYS.lowLoadCpu, min: 1, max: 100 },
  memory: { group: GROUP_KEYS.lowLoad, field: FIELD_KEYS.lowLoadMemory, min: 1, max: 100 },
  disk: { group: GROUP_KEYS.lowLoad, field: FIELD_KEYS.lowLoadDisk, min: 1, max: 100 },
  sustained: { group: GROUP_KEYS.lowLoad, field: FIELD_KEYS.lowLoadSustained, min: 0, max: 3600, integer: true },
  cooldown: { group: GROUP_KEYS.lowLoad, field: FIELD_KEYS.lowLoadCooldown, min: 1, max: 1440 },
} satisfies Record<string, ValidationRule>;

function metricRules(metric: MetricKey): { usage: ValidationRule; secondary: ValidationRule; sustained: ValidationRule; recovery: ValidationRule } {
  const meta = METRIC_FIELDS[metric];
  return {
    usage: { group: meta.group, field: FIELD_KEYS.usage, min: 1, max: 100 },
    secondary: { group: meta.group, field: meta.secondary, min: meta.secondaryMin, max: meta.secondaryMax },
    sustained: { group: meta.group, field: FIELD_KEYS.sustained, min: 0, max: 3600, integer: true },
    recovery: { group: meta.group, field: FIELD_KEYS.recovery, min: 0, max: 50 },
  };
}

const SERVER_RULES: Record<string, ValidationRule> = {
  cooldownSeconds: COOLDOWN_RULE,
  "lowLoad.cpuMaxUsagePercent": LOW_LOAD_RULES.cpu,
  "lowLoad.memoryMaxUsagePercent": LOW_LOAD_RULES.memory,
  "lowLoad.diskMaxUsagePercent": LOW_LOAD_RULES.disk,
  "lowLoad.sustainedSeconds": LOW_LOAD_RULES.sustained,
  "lowLoad.cooldownSeconds": LOW_LOAD_RULES.cooldown,
};
for (const metric of METRIC_KEYS) {
  const rules = metricRules(metric);
  const secondaryPath = metric === "cpu" ? "loadPerCoreThreshold" : "minAvailableGib";
  SERVER_RULES[`${metric}.usagePercentThreshold`] = rules.usage;
  SERVER_RULES[`${metric}.${secondaryPath}`] = rules.secondary;
  SERVER_RULES[`${metric}.sustainedSeconds`] = rules.sustained;
  SERVER_RULES[`${metric}.recoveryMarginPercent`] = rules.recovery;
}

const nullableText = (value: number | null) => (value === null ? "" : String(value));
const requiredNumber = (text: string) => (text.trim() === "" ? Number.NaN : Number(text));
const nullableNumber = (text: string) => (text.trim() === "" ? null : Number(text));

function toMetricDraft(metric: NodeResourceAlertMetricConfig, secondary: number | null): MetricDraft {
  return {
    enabled: metric.enabled,
    usagePercentThreshold: String(metric.usagePercentThreshold),
    secondary: nullableText(secondary),
    sustainedSeconds: String(metric.sustainedSeconds),
    recoveryMarginPercent: String(metric.recoveryMarginPercent),
  };
}

export function toDraft(input: NodeResourceAlertConfig): AlertsDraft {
  const config = normalizeConfig(input);
  return {
    enabled: config.enabled,
    cooldownMinutes: String(config.cooldownSeconds / 60),
    recovery: { enabled: config.recovery.enabled },
    cpu: toMetricDraft(config.cpu, config.cpu.loadPerCoreThreshold),
    memory: toMetricDraft(config.memory, config.memory.minAvailableGib),
    disk: toMetricDraft(config.disk, config.disk.minAvailableGib),
    lowLoad: {
      enabled: config.lowLoad.enabled,
      cpuMaxUsagePercent: String(config.lowLoad.cpuMaxUsagePercent),
      memoryMaxUsagePercent: String(config.lowLoad.memoryMaxUsagePercent),
      diskMaxUsagePercent: String(config.lowLoad.diskMaxUsagePercent),
      sustainedSeconds: String(config.lowLoad.sustainedSeconds),
      cooldownMinutes: String(config.lowLoad.cooldownSeconds / 60),
    },
  };
}

function fromMetricDraft(metric: MetricDraft) {
  return {
    enabled: metric.enabled,
    usagePercentThreshold: requiredNumber(metric.usagePercentThreshold),
    sustainedSeconds: requiredNumber(metric.sustainedSeconds),
    recoveryMarginPercent: requiredNumber(metric.recoveryMarginPercent),
  };
}

export function fromDraft(draft: AlertsDraft): NodeResourceAlertConfig {
  return {
    enabled: draft.enabled,
    cooldownSeconds: Math.round(requiredNumber(draft.cooldownMinutes) * 60),
    recovery: { enabled: draft.recovery.enabled },
    cpu: { ...fromMetricDraft(draft.cpu), loadPerCoreThreshold: nullableNumber(draft.cpu.secondary) },
    memory: { ...fromMetricDraft(draft.memory), minAvailableGib: nullableNumber(draft.memory.secondary) },
    disk: { ...fromMetricDraft(draft.disk), minAvailableGib: nullableNumber(draft.disk.secondary) },
    lowLoad: {
      enabled: draft.lowLoad.enabled,
      cpuMaxUsagePercent: requiredNumber(draft.lowLoad.cpuMaxUsagePercent),
      memoryMaxUsagePercent: requiredNumber(draft.lowLoad.memoryMaxUsagePercent),
      diskMaxUsagePercent: requiredNumber(draft.lowLoad.diskMaxUsagePercent),
      sustainedSeconds: requiredNumber(draft.lowLoad.sustainedSeconds),
      cooldownSeconds: Math.round(requiredNumber(draft.lowLoad.cooldownMinutes) * 60),
    },
  };
}

export function normalizeConfig(config: NodeResourceAlertConfig): NodeResourceAlertConfig {
  const defaults = NODE_RESOURCE_ALERTS_DEFAULTS;
  const metric = (value: NodeResourceAlertMetricConfig) => ({
    enabled: value.enabled,
    usagePercentThreshold: value.usagePercentThreshold,
    sustainedSeconds: value.sustainedSeconds,
    recoveryMarginPercent: value.recoveryMarginPercent,
  });
  const recovery = { ...defaults.recovery, ...config.recovery };
  const lowLoad = { ...defaults.lowLoad, ...config.lowLoad };
  return {
    enabled: config.enabled,
    cooldownSeconds: config.cooldownSeconds,
    recovery: { enabled: recovery.enabled },
    cpu: { ...metric(config.cpu), loadPerCoreThreshold: config.cpu.loadPerCoreThreshold },
    memory: { ...metric(config.memory), minAvailableGib: config.memory.minAvailableGib },
    disk: { ...metric(config.disk), minAvailableGib: config.disk.minAvailableGib },
    lowLoad: {
      enabled: lowLoad.enabled,
      cpuMaxUsagePercent: lowLoad.cpuMaxUsagePercent,
      memoryMaxUsagePercent: lowLoad.memoryMaxUsagePercent,
      diskMaxUsagePercent: lowLoad.diskMaxUsagePercent,
      sustainedSeconds: lowLoad.sustainedSeconds,
      cooldownSeconds: lowLoad.cooldownSeconds,
    },
  };
}

export async function send<T>(fetcher: typeof fetch, init?: RequestInit): Promise<T> {
  const response = await fetcher(NODE_RESOURCE_ALERTS_ENDPOINT, { credentials: "same-origin", ...init });
  if (!response.ok) throw new ServerHttpError(response.status, readServerError(await response.json().catch(() => null)));
  return (await response.json()) as T;
}

function validationText(t: Translate, rule: ValidationRule): string {
  return t(rule.integer ? "settings.nodeResourceAlerts.validationIntegerRange" : "settings.nodeResourceAlerts.validationRange", {
    group: t(rule.group),
    field: t(rule.field),
    min: rule.min,
    max: rule.max,
  });
}

export function draftInvalidMessage(t: Translate, draft: AlertsDraft): string | null {
  const messages: string[] = [];
  const add = (rule: ValidationRule) => {
    const text = validationText(t, rule);
    if (!messages.includes(text)) messages.push(text);
  };
  const cooldown = requiredNumber(draft.cooldownMinutes);
  const cooldownSeconds = Math.round(cooldown * 60);
  if (!Number.isFinite(cooldown) || cooldownSeconds < 60 || cooldownSeconds > 86400) add(COOLDOWN_RULE);
  for (const metricKey of METRIC_KEYS) {
    const metric = draft[metricKey];
    const rules = metricRules(metricKey);
    const usage = requiredNumber(metric.usagePercentThreshold);
    if (!Number.isFinite(usage) || usage < rules.usage.min || usage > rules.usage.max) add(rules.usage);
    if (metric.secondary.trim() !== "") {
      const secondary = Number(metric.secondary);
      if (!Number.isFinite(secondary) || secondary < rules.secondary.min || secondary > rules.secondary.max) add(rules.secondary);
    }
    const sustained = requiredNumber(metric.sustainedSeconds);
    if (!Number.isFinite(sustained) || !Number.isInteger(sustained) || sustained < rules.sustained.min || sustained > rules.sustained.max) add(rules.sustained);
    const recovery = requiredNumber(metric.recoveryMarginPercent);
    if (!Number.isFinite(recovery) || recovery < rules.recovery.min || recovery > rules.recovery.max) add(rules.recovery);
  }
  const lowCpu = requiredNumber(draft.lowLoad.cpuMaxUsagePercent);
  if (!Number.isFinite(lowCpu) || lowCpu < LOW_LOAD_RULES.cpu.min || lowCpu > LOW_LOAD_RULES.cpu.max) add(LOW_LOAD_RULES.cpu);
  const lowMemory = requiredNumber(draft.lowLoad.memoryMaxUsagePercent);
  if (!Number.isFinite(lowMemory) || lowMemory < LOW_LOAD_RULES.memory.min || lowMemory > LOW_LOAD_RULES.memory.max) add(LOW_LOAD_RULES.memory);
  const lowDisk = requiredNumber(draft.lowLoad.diskMaxUsagePercent);
  if (!Number.isFinite(lowDisk) || lowDisk < LOW_LOAD_RULES.disk.min || lowDisk > LOW_LOAD_RULES.disk.max) add(LOW_LOAD_RULES.disk);
  const lowSustained = requiredNumber(draft.lowLoad.sustainedSeconds);
  if (!Number.isFinite(lowSustained) || !Number.isInteger(lowSustained) || lowSustained < LOW_LOAD_RULES.sustained.min || lowSustained > LOW_LOAD_RULES.sustained.max) add(LOW_LOAD_RULES.sustained);
  const lowCooldown = requiredNumber(draft.lowLoad.cooldownMinutes);
  const lowCooldownSeconds = Math.round(lowCooldown * 60);
  if (!Number.isFinite(lowCooldown) || lowCooldownSeconds < 60 || lowCooldownSeconds > 86400) add(LOW_LOAD_RULES.cooldown);
  return messages.length ? messages.join(" ") : null;
}

function invalidFromServerMessage(t: Translate, message?: string): string {
  const fallback = t("settings.nodeResourceAlerts.invalid");
  if (!message) return fallback;
  const messages: string[] = [];
  for (const part of message.split(";")) {
    const separator = part.indexOf(":");
    if (separator < 0) return fallback;
    const rule = SERVER_RULES[part.slice(0, separator).trim()];
    if (!rule) return fallback;
    const text = validationText(t, rule);
    if (!messages.includes(text)) messages.push(text);
  }
  return messages.length ? messages.join(" ") : fallback;
}

export function errorMessage(t: Translate, error: unknown, kind: "load" | "save"): string {
  if (error instanceof ServerHttpError) {
    if (kind === "save" && error.status === 422) return invalidFromServerMessage(t, error.failure.message);
    if (error.failure.message) return error.failure.message;
    return t(kind === "load" ? "settings.nodeResourceAlerts.loadError" : "settings.nodeResourceAlerts.saveError", { status: error.status });
  }
  return t(kind === "load" ? "settings.nodeResourceAlerts.loadFailed" : "settings.nodeResourceAlerts.saveFailed");
}
