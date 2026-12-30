import { useTranslation } from "react-i18next";
import { useEffect, useId, useRef, useState } from "react";
import { Button, FrameLoading, Input } from "@seosoyoung/soul-ui";
import { ServerHttpError, readServerError } from "@seosoyoung/soul-ui/lib/server-http-error";
import type { SetupAccess } from "../lib/claude-auth-api";
import { busyButtonClassName } from "./config/busy-button";
import { SettingFieldWidget, type SettingField } from "./config/SettingFieldWidget";
import { SettingsAlert, SettingsGroupBox } from "./config/SettingsListDetail";
import { NodeCardBody, NodeCardFrame, NodeCardHeader } from "./NodePanelFrame";

export type NodeResourceAlertMetricConfig = {
  enabled: boolean;
  usagePercentThreshold: number;
  sustainedSeconds: number;
  recoveryMarginPercent: number;
};

export type NodeResourceAlertConfig = {
  enabled: boolean;
  cooldownSeconds: number;
  cpu: NodeResourceAlertMetricConfig & { loadPerCoreThreshold: number | null };
  memory: NodeResourceAlertMetricConfig & { minAvailableGib: number | null };
  disk: NodeResourceAlertMetricConfig & { minAvailableGib: number | null };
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
  cpu: { enabled: true, usagePercentThreshold: 90, loadPerCoreThreshold: 2, sustainedSeconds: 180, recoveryMarginPercent: 5 },
  memory: { enabled: true, usagePercentThreshold: 90, minAvailableGib: 1, sustainedSeconds: 120, recoveryMarginPercent: 5 },
  disk: { enabled: true, usagePercentThreshold: 90, minAvailableGib: 5, sustainedSeconds: 60, recoveryMarginPercent: 5 },
};

type MetricDraft = {
  enabled: boolean;
  usagePercentThreshold: string;
  secondary: string;
  sustainedSeconds: string;
  recoveryMarginPercent: string;
};

type AlertsDraft = {
  enabled: boolean;
  cooldownMinutes: string;
  cpu: MetricDraft;
  memory: MetricDraft;
  disk: MetricDraft;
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
} as const;
const FIELD_KEYS = {
  cooldown: "settings.nodeResourceAlerts.cooldownMinutes",
  usage: "settings.nodeResourceAlerts.usagePercentThreshold",
  load: "settings.nodeResourceAlerts.loadPerCoreThreshold",
  minAvailable: "settings.nodeResourceAlerts.minAvailableGib",
  sustained: "settings.nodeResourceAlerts.sustainedSeconds",
  recovery: "settings.nodeResourceAlerts.recoveryMarginPercent",
} as const;
const METRIC_FIELDS: Record<MetricKey, { group: string; secondary: string; secondaryMin: number; secondaryMax: number }> = {
  cpu: { group: GROUP_KEYS.cpu, secondary: FIELD_KEYS.load, secondaryMin: 0.1, secondaryMax: 100 },
  memory: { group: GROUP_KEYS.memory, secondary: FIELD_KEYS.minAvailable, secondaryMin: 0.1, secondaryMax: 1024 },
  disk: { group: GROUP_KEYS.disk, secondary: FIELD_KEYS.minAvailable, secondaryMin: 0.1, secondaryMax: 10240 },
};
const COOLDOWN_RULE: ValidationRule = { group: GROUP_KEYS.general, field: FIELD_KEYS.cooldown, min: 1, max: 1440 };

function metricRules(metric: MetricKey): { usage: ValidationRule; secondary: ValidationRule; sustained: ValidationRule; recovery: ValidationRule } {
  const meta = METRIC_FIELDS[metric];
  return {
    usage: { group: meta.group, field: FIELD_KEYS.usage, min: 1, max: 100 },
    secondary: { group: meta.group, field: meta.secondary, min: meta.secondaryMin, max: meta.secondaryMax },
    sustained: { group: meta.group, field: FIELD_KEYS.sustained, min: 0, max: 3600, integer: true },
    recovery: { group: meta.group, field: FIELD_KEYS.recovery, min: 0, max: 50 },
  };
}

const SERVER_RULES: Record<string, ValidationRule> = { cooldownSeconds: COOLDOWN_RULE };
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

function toDraft(config: NodeResourceAlertConfig): AlertsDraft {
  return {
    enabled: config.enabled,
    cooldownMinutes: String(config.cooldownSeconds / 60),
    cpu: toMetricDraft(config.cpu, config.cpu.loadPerCoreThreshold),
    memory: toMetricDraft(config.memory, config.memory.minAvailableGib),
    disk: toMetricDraft(config.disk, config.disk.minAvailableGib),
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

function fromDraft(draft: AlertsDraft): NodeResourceAlertConfig {
  return {
    enabled: draft.enabled,
    cooldownSeconds: Math.round(requiredNumber(draft.cooldownMinutes) * 60),
    cpu: { ...fromMetricDraft(draft.cpu), loadPerCoreThreshold: nullableNumber(draft.cpu.secondary) },
    memory: { ...fromMetricDraft(draft.memory), minAvailableGib: nullableNumber(draft.memory.secondary) },
    disk: { ...fromMetricDraft(draft.disk), minAvailableGib: nullableNumber(draft.disk.secondary) },
  };
}

function normalizeConfig(config: NodeResourceAlertConfig): NodeResourceAlertConfig {
  const metric = (value: NodeResourceAlertMetricConfig) => ({
    enabled: value.enabled,
    usagePercentThreshold: value.usagePercentThreshold,
    sustainedSeconds: value.sustainedSeconds,
    recoveryMarginPercent: value.recoveryMarginPercent,
  });
  return {
    enabled: config.enabled,
    cooldownSeconds: config.cooldownSeconds,
    cpu: { ...metric(config.cpu), loadPerCoreThreshold: config.cpu.loadPerCoreThreshold },
    memory: { ...metric(config.memory), minAvailableGib: config.memory.minAvailableGib },
    disk: { ...metric(config.disk), minAvailableGib: config.disk.minAvailableGib },
  };
}

async function send<T>(fetcher: typeof fetch, init?: RequestInit): Promise<T> {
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

function draftInvalidMessage(t: Translate, draft: AlertsDraft): string | null {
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

function errorMessage(t: Translate, error: unknown, kind: "load" | "save"): string {
  if (error instanceof ServerHttpError) {
    if (kind === "save" && error.status === 422) return invalidFromServerMessage(t, error.failure.message);
    if (error.failure.message) return error.failure.message;
    return t(kind === "load" ? "settings.nodeResourceAlerts.loadError" : "settings.nodeResourceAlerts.saveError", { status: error.status });
  }
  return t(kind === "load" ? "settings.nodeResourceAlerts.loadFailed" : "settings.nodeResourceAlerts.saveFailed");
}

function SwitchRow({ label, checked, disabled = false, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange(value: boolean): void }) {
  const id = useId();
  const field: SettingField = {
    key: id, field_name: id, label, description: "", value: checked,
    value_type: "bool", sensitive: false, hot_reloadable: true, read_only: disabled,
  };
  return <SettingFieldWidget field={field} value={String(checked)} onChange={(next) => onChange(next === "true")} />;
}

function NumberRow({
  label, value, disabled, min, max, placeholder, onChange,
}: {
  label: string; value: string; disabled: boolean; min: number; max: number; placeholder?: string;
  onChange(value: string): void;
}) {
  const id = useId();
  const field: SettingField = {
    key: id, field_name: id, label, description: "", value,
    value_type: "float", sensitive: false, hot_reloadable: true, read_only: disabled,
  };
  return <SettingFieldWidget
    field={field}
    value={value}
    onChange={onChange}
    controlId={id}
    controlSlot={<Input
      id={id}
      type="number"
      nativeInput
      aria-label={label}
      min={min}
      max={max}
      step="any"
      placeholder={placeholder}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />}
  />;
}

function MetricSection({
  title,
  secondaryLabel,
  secondaryMin,
  secondaryMax,
  draft,
  disabled,
  onChange,
}: {
  title: string;
  secondaryLabel: string;
  secondaryMin: number;
  secondaryMax: number;
  draft: MetricDraft;
  disabled: boolean;
  onChange(patch: Partial<MetricDraft>): void;
}) {
  const { t } = useTranslation();
  const numbersDisabled = disabled || !draft.enabled;
  return <section aria-label={title}>
    <SettingsGroupBox title={title}>
      <div className="config-box-rows">
        <SwitchRow label={t("settings.nodeResourceAlerts.metricEnabled", { metric: title })} checked={draft.enabled}
          disabled={disabled} onChange={(enabled) => onChange({ enabled })} />
        <NumberRow label={t("settings.nodeResourceAlerts.usagePercentThreshold")} value={draft.usagePercentThreshold}
          disabled={numbersDisabled} min={1} max={100} onChange={(value) => onChange({ usagePercentThreshold: value })} />
        <NumberRow label={secondaryLabel} value={draft.secondary} disabled={numbersDisabled} min={secondaryMin}
          max={secondaryMax} placeholder={t("settings.nodeResourceAlerts.unused")} onChange={(value) => onChange({ secondary: value })} />
        <NumberRow label={t("settings.nodeResourceAlerts.sustainedSeconds")} value={draft.sustainedSeconds}
          disabled={numbersDisabled} min={0} max={3600} onChange={(value) => onChange({ sustainedSeconds: value })} />
        <NumberRow label={t("settings.nodeResourceAlerts.recoveryMarginPercent")} value={draft.recoveryMarginPercent}
          disabled={numbersDisabled} min={0} max={50} onChange={(value) => onChange({ recoveryMarginPercent: value })} />
      </div>
    </SettingsGroupBox>
  </section>;
}

export function NodeResourceAlertsCard({ access, request }: { access?: SetupAccess; request?: typeof fetch } = {}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [payload, setPayload] = useState<NodeResourceAlertsPayload | null>(null);
  const [draft, setDraft] = useState<AlertsDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const loadedRef = useRef(false);
  const seqRef = useRef(0);
  const canRead = !access || access.admin;

  useEffect(() => () => {
    seqRef.current += 1;
  }, []);

  async function load() {
    if (!canRead || loading || pending) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const next = await send<NodeResourceAlertsPayload>(request ?? fetch);
      if (seq !== seqRef.current) return;
      loadedRef.current = true;
      setPayload(next);
      setDraft(toDraft(next.value));
      setConflict(false);
      setError(null);
      setMessage(null);
    } catch (caught) {
      if (seq !== seqRef.current) return;
      setConflict(false);
      setError(null);
      setMessage(null);
      setLoadError(errorMessage(t, caught, "load"));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }

  function toggle() {
    if (!expanded && !loadedRef.current) void load();
    setExpanded((current) => !current);
  }

  function edit(change: (current: AlertsDraft) => AlertsDraft) {
    setMessage(null);
    setDraft((current) => (current ? change(current) : current));
  }

  function restoreDefaults() {
    if (!draft || pending || loading) return;
    setMessage(null);
    setDraft(toDraft(NODE_RESOURCE_ALERTS_DEFAULTS));
  }

  async function save() {
    if (!draft || !payload || pending || loading || conflict) return;
    const value = fromDraft(draft);
    if (JSON.stringify(normalizeConfig(value)) === JSON.stringify(normalizeConfig(payload.value))) return;
    setLoadError(null);
    setError(null);
    setMessage(null);
    const invalid = draftInvalidMessage(t, draft);
    if (invalid) {
      setError(invalid);
      return;
    }
    setPending(true);
    try {
      const next = await send<NodeResourceAlertsPayload>(request ?? fetch, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value, expectedVersion: payload.version }),
      });
      setPayload(next);
      setDraft(toDraft(next.value));
      setConflict(false);
      setMessage(t("jobs.common.saved"));
    } catch (caught) {
      if (caught instanceof ServerHttpError && caught.status === 409) setConflict(true);
      else setError(errorMessage(t, caught, "save"));
    } finally {
      setPending(false);
    }
  }

  if (!canRead) return null;

  const title = t("settings.nodeResourceAlerts.title");
  const changed = Boolean(draft && payload && JSON.stringify(normalizeConfig(fromDraft(draft))) !== JSON.stringify(normalizeConfig(payload.value)));
  const canSave = Boolean(draft && payload && changed && !pending && !loading && !conflict);

  return <NodeCardFrame testId="node-resource-alerts-card">
    <NodeCardHeader testId="node-resource-alerts-header" expanded={expanded} onClick={toggle}>
      <span className="text-sm font-medium text-foreground truncate flex-auto min-w-0">{title}</span>
    </NodeCardHeader>
    {expanded ? <NodeCardBody>
      <form
        className="space-y-3"
        aria-label={title}
        aria-busy={loading || pending}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {loadError && draft === null ? <SettingsAlert><span data-v3-selectable-content="true">{loadError}</span></SettingsAlert> : null}
        {draft === null ? (loading ? <FrameLoading inline label={t("jobs.common.loading")} /> : null) : <>
          <section aria-label={t("settings.nodeResourceAlerts.generalTitle")}>
            <SettingsGroupBox title={t("settings.nodeResourceAlerts.generalTitle")}>
              <div className="config-box-rows">
                <SwitchRow
                  label={t("settings.nodeResourceAlerts.enabled")}
                  checked={draft.enabled}
                  onChange={(enabled) => edit((current) => ({ ...current, enabled }))}
                />
                <NumberRow
                  label={t("settings.nodeResourceAlerts.cooldownMinutes")}
                  value={draft.cooldownMinutes}
                  disabled={!draft.enabled}
                  min={1}
                  max={1440}
                  onChange={(value) => edit((current) => ({ ...current, cooldownMinutes: value }))}
                />
              </div>
            </SettingsGroupBox>
          </section>
          <MetricSection
            title={t("settings.nodeResourceAlerts.cpuTitle")}
            secondaryLabel={t("settings.nodeResourceAlerts.loadPerCoreThreshold")}
            secondaryMin={0.1}
            secondaryMax={100}
            draft={draft.cpu}
            disabled={!draft.enabled}
            onChange={(patch) => edit((current) => ({ ...current, cpu: { ...current.cpu, ...patch } }))}
          />
          <MetricSection
            title={t("settings.nodeResourceAlerts.memoryTitle")}
            secondaryLabel={t("settings.nodeResourceAlerts.minAvailableGib")}
            secondaryMin={0.1}
            secondaryMax={1024}
            draft={draft.memory}
            disabled={!draft.enabled}
            onChange={(patch) => edit((current) => ({ ...current, memory: { ...current.memory, ...patch } }))}
          />
          <MetricSection
            title={t("settings.nodeResourceAlerts.diskTitle")}
            secondaryLabel={t("settings.nodeResourceAlerts.minAvailableGib")}
            secondaryMin={0.1}
            secondaryMax={10240}
            draft={draft.disk}
            disabled={!draft.enabled}
            onChange={(patch) => edit((current) => ({ ...current, disk: { ...current.disk, ...patch } }))}
          />
          {loadError || conflict || error ? <SettingsAlert scrollIntoView>
            <span data-v3-selectable-content="true">{conflict ? t("jobs.common.conflict") : (error ?? loadError)}</span>
          </SettingsAlert> : null}
          {message ? <p role="status">{message}</p> : null}
        </>}
        {loading && draft === null ? null : <div data-testid="node-resource-alerts-actions" className="flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="outline" className={busyButtonClassName} aria-disabled={(!draft || pending || loading) || undefined} onClick={restoreDefaults}>
            {t("settings.nodeResourceAlerts.restoreDefaults")}
          </Button>
          <Button type="button" size="sm" variant="outline" className={busyButtonClassName} aria-disabled={(pending || loading) || undefined} onClick={() => void load()}>
            {t("jobs.common.reload")}
          </Button>
          <Button type="submit" size="sm" className={busyButtonClassName} aria-disabled={!canSave || undefined}>
            {pending ? t("jobs.common.saving") : t("jobs.common.save")}
          </Button>
        </div>}
      </form>
    </NodeCardBody> : null}
  </NodeCardFrame>;
}
