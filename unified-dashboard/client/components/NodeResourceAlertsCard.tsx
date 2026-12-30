import { useTranslation } from "react-i18next";
import { useEffect, useId, useRef, useState } from "react";
import { Button, FrameLoading, Input } from "@seosoyoung/soul-ui";
import { ServerHttpError, readServerError } from "@seosoyoung/soul-ui/lib/server-http-error";
import type { SetupAccess } from "../lib/claude-auth-api";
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
    cooldownSeconds: requiredNumber(draft.cooldownMinutes) * 60,
    cpu: { ...fromMetricDraft(draft.cpu), loadPerCoreThreshold: nullableNumber(draft.cpu.secondary) },
    memory: { ...fromMetricDraft(draft.memory), minAvailableGib: nullableNumber(draft.memory.secondary) },
    disk: { ...fromMetricDraft(draft.disk), minAvailableGib: nullableNumber(draft.disk.secondary) },
  };
}

function normalizeConfig(config: NodeResourceAlertConfig): NodeResourceAlertConfig {
  return {
    enabled: config.enabled,
    cooldownSeconds: config.cooldownSeconds,
    cpu: {
      enabled: config.cpu.enabled,
      usagePercentThreshold: config.cpu.usagePercentThreshold,
      loadPerCoreThreshold: config.cpu.loadPerCoreThreshold,
      sustainedSeconds: config.cpu.sustainedSeconds,
      recoveryMarginPercent: config.cpu.recoveryMarginPercent,
    },
    memory: {
      enabled: config.memory.enabled,
      usagePercentThreshold: config.memory.usagePercentThreshold,
      minAvailableGib: config.memory.minAvailableGib,
      sustainedSeconds: config.memory.sustainedSeconds,
      recoveryMarginPercent: config.memory.recoveryMarginPercent,
    },
    disk: {
      enabled: config.disk.enabled,
      usagePercentThreshold: config.disk.usagePercentThreshold,
      minAvailableGib: config.disk.minAvailableGib,
      sustainedSeconds: config.disk.sustainedSeconds,
      recoveryMarginPercent: config.disk.recoveryMarginPercent,
    },
  };
}

async function send<T>(fetcher: typeof fetch, init?: RequestInit): Promise<T> {
  const response = await fetcher(NODE_RESOURCE_ALERTS_ENDPOINT, { credentials: "same-origin", ...init });
  if (!response.ok) throw new ServerHttpError(response.status, readServerError(await response.json().catch(() => null)));
  return (await response.json()) as T;
}

function errorMessage(t: Translate, error: unknown, kind: "load" | "save"): string {
  if (error instanceof ServerHttpError) {
    if (kind === "save" && error.status === 422) return error.failure.message ?? t("settings.nodeResourceAlerts.invalid");
    if (error.failure.message) return error.failure.message;
    return t(kind === "load" ? "settings.nodeResourceAlerts.loadError" : "settings.nodeResourceAlerts.saveError", { status: error.status });
  }
  return t(kind === "load" ? "settings.nodeResourceAlerts.loadFailed" : "settings.nodeResourceAlerts.saveFailed");
}

function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange(value: boolean): void }) {
  const id = useId();
  const field: SettingField = {
    key: id,
    field_name: id,
    label,
    description: "",
    value: checked,
    value_type: "bool",
    sensitive: false,
    hot_reloadable: true,
    read_only: false,
  };
  return <SettingFieldWidget field={field} value={String(checked)} onChange={(next) => onChange(next === "true")} />;
}

function NumberRow({
  label,
  value,
  disabled,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  min: number;
  max?: number;
  step: number;
  onChange(value: string): void;
}) {
  const id = useId();
  const field: SettingField = {
    key: id,
    field_name: id,
    label,
    description: "",
    value,
    value_type: step < 1 ? "float" : "int",
    sensitive: false,
    hot_reloadable: true,
    read_only: disabled,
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
      step={step}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />}
  />;
}

function MetricSection({
  title,
  secondaryLabel,
  secondaryStep,
  draft,
  disabled,
  onChange,
}: {
  title: string;
  secondaryLabel: string;
  secondaryStep: number;
  draft: MetricDraft;
  disabled: boolean;
  onChange(patch: Partial<MetricDraft>): void;
}) {
  const { t } = useTranslation();
  const numbersDisabled = disabled || !draft.enabled;
  return <section aria-label={title}>
    <SettingsGroupBox title={title}>
      <div className="config-box-rows">
        <SwitchRow
          label={t("settings.nodeResourceAlerts.metricEnabled", { metric: title })}
          checked={draft.enabled}
          onChange={(enabled) => onChange({ enabled })}
        />
        <NumberRow
          label={t("settings.nodeResourceAlerts.usagePercentThreshold")}
          value={draft.usagePercentThreshold}
          disabled={numbersDisabled}
          min={0}
          max={100}
          step={1}
          onChange={(value) => onChange({ usagePercentThreshold: value })}
        />
        <NumberRow
          label={secondaryLabel}
          value={draft.secondary}
          disabled={numbersDisabled}
          min={0}
          step={secondaryStep}
          onChange={(value) => onChange({ secondary: value })}
        />
        <NumberRow
          label={t("settings.nodeResourceAlerts.sustainedSeconds")}
          value={draft.sustainedSeconds}
          disabled={numbersDisabled}
          min={0}
          max={3600}
          step={1}
          onChange={(value) => onChange({ sustainedSeconds: value })}
        />
        <NumberRow
          label={t("settings.nodeResourceAlerts.recoveryMarginPercent")}
          value={draft.recoveryMarginPercent}
          disabled={numbersDisabled}
          min={0}
          max={50}
          step={1}
          onChange={(value) => onChange({ recoveryMarginPercent: value })}
        />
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
    if (!canRead) return;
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
    setMessage(null);
    setDraft(toDraft(NODE_RESOURCE_ALERTS_DEFAULTS));
  }

  async function save() {
    if (!draft || !payload || pending || loading || conflict) return;
    const value = fromDraft(draft);
    if (JSON.stringify(normalizeConfig(value)) === JSON.stringify(normalizeConfig(payload.value))) return;
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      const next = await send<NodeResourceAlertsPayload>(request ?? fetch, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value, expectedVersion: payload.version }),
      });
      setPayload(next);
      setDraft(toDraft(next.value));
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
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {loadError ? <SettingsAlert><span data-v3-selectable-content="true">{loadError}</span></SettingsAlert> : null}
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
                  step={1}
                  onChange={(value) => edit((current) => ({ ...current, cooldownMinutes: value }))}
                />
              </div>
            </SettingsGroupBox>
          </section>
          <MetricSection
            title={t("settings.nodeResourceAlerts.cpuTitle")}
            secondaryLabel={t("settings.nodeResourceAlerts.loadPerCoreThreshold")}
            secondaryStep={0.1}
            draft={draft.cpu}
            disabled={!draft.enabled}
            onChange={(patch) => edit((current) => ({ ...current, cpu: { ...current.cpu, ...patch } }))}
          />
          <MetricSection
            title={t("settings.nodeResourceAlerts.memoryTitle")}
            secondaryLabel={t("settings.nodeResourceAlerts.minAvailableGib")}
            secondaryStep={0.1}
            draft={draft.memory}
            disabled={!draft.enabled}
            onChange={(patch) => edit((current) => ({ ...current, memory: { ...current.memory, ...patch } }))}
          />
          <MetricSection
            title={t("settings.nodeResourceAlerts.diskTitle")}
            secondaryLabel={t("settings.nodeResourceAlerts.minAvailableGib")}
            secondaryStep={0.1}
            draft={draft.disk}
            disabled={!draft.enabled}
            onChange={(patch) => edit((current) => ({ ...current, disk: { ...current.disk, ...patch } }))}
          />
          {conflict || error ? <SettingsAlert scrollIntoView>
            <span data-v3-selectable-content="true">{conflict ? t("jobs.common.conflict") : error}</span>
          </SettingsAlert> : null}
          {message ? <p role="status">{message}</p> : null}
        </>}
        {loading && draft === null ? null : <div data-testid="node-resource-alerts-actions" className="flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="outline" disabled={!draft || pending || loading} onClick={restoreDefaults}>
            {t("settings.nodeResourceAlerts.restoreDefaults")}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={pending || loading} onClick={() => void load()}>
            {t("jobs.common.reload")}
          </Button>
          <Button type="submit" size="sm" disabled={!canSave}>
            {pending ? t("jobs.common.saving") : t("jobs.common.save")}
          </Button>
        </div>}
      </form>
    </NodeCardBody> : null}
  </NodeCardFrame>;
}
