import { useTranslation } from "react-i18next";
import { useEffect, useId, useRef, useState } from "react";
import { Button, FrameLoading, Input } from "@seosoyoung/soul-ui";
import { ServerHttpError } from "@seosoyoung/soul-ui/lib/server-http-error";
import type { SetupAccess } from "../lib/claude-auth-api";
import { busyButtonClassName } from "./config/busy-button";
import { SettingFieldWidget, type SettingField } from "./config/SettingFieldWidget";
import { SettingsAlert, SettingsGroupBox } from "./config/SettingsListDetail";
import { NodeCardBody, NodeCardFrame, NodeCardHeader } from "./NodePanelFrame";
import {
  NODE_RESOURCE_ALERTS_DEFAULTS,
  draftInvalidMessage,
  errorMessage,
  fromDraft,
  normalizeConfig,
  send,
  toDraft,
  type AlertsDraft,
  type LowLoadDraft,
  type MetricDraft,
  type NodeResourceAlertsPayload,
} from "./node-resource-alerts-model";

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

  function editLowLoad(patch: Partial<LowLoadDraft>) {
    edit((current) => ({ ...current, lowLoad: { ...current.lowLoad, ...patch } }));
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
  const lowLoadDisabled = !draft || !draft.enabled || !draft.lowLoad.enabled;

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
                <SwitchRow
                  label={t("settings.nodeResourceAlerts.recoveryEnabled")}
                  checked={draft.recovery.enabled}
                  disabled={!draft.enabled}
                  onChange={(enabled) => edit((current) => ({ ...current, recovery: { enabled } }))}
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
          <section aria-label={t("settings.nodeResourceAlerts.lowLoadTitle")}>
            <SettingsGroupBox title={t("settings.nodeResourceAlerts.lowLoadTitle")}>
              <div className="config-box-rows">
                <SwitchRow
                  label={t("settings.nodeResourceAlerts.lowLoadEnabled")}
                  checked={draft.lowLoad.enabled}
                  disabled={!draft.enabled}
                  onChange={(enabled) => editLowLoad({ enabled })}
                />
                <NumberRow
                  label={t("settings.nodeResourceAlerts.lowLoadCpuMaxUsagePercent")}
                  value={draft.lowLoad.cpuMaxUsagePercent}
                  disabled={lowLoadDisabled}
                  min={1}
                  max={100}
                  onChange={(value) => editLowLoad({ cpuMaxUsagePercent: value })}
                />
                <NumberRow
                  label={t("settings.nodeResourceAlerts.lowLoadMemoryMaxUsagePercent")}
                  value={draft.lowLoad.memoryMaxUsagePercent}
                  disabled={lowLoadDisabled}
                  min={1}
                  max={100}
                  onChange={(value) => editLowLoad({ memoryMaxUsagePercent: value })}
                />
                <NumberRow
                  label={t("settings.nodeResourceAlerts.lowLoadDiskMaxUsagePercent")}
                  value={draft.lowLoad.diskMaxUsagePercent}
                  disabled={lowLoadDisabled}
                  min={1}
                  max={100}
                  onChange={(value) => editLowLoad({ diskMaxUsagePercent: value })}
                />
                <NumberRow
                  label={t("settings.nodeResourceAlerts.lowLoadSustainedSeconds")}
                  value={draft.lowLoad.sustainedSeconds}
                  disabled={lowLoadDisabled}
                  min={0}
                  max={3600}
                  onChange={(value) => editLowLoad({ sustainedSeconds: value })}
                />
                <NumberRow
                  label={t("settings.nodeResourceAlerts.lowLoadCooldownMinutes")}
                  value={draft.lowLoad.cooldownMinutes}
                  disabled={lowLoadDisabled}
                  min={1}
                  max={1440}
                  onChange={(value) => editLowLoad({ cooldownMinutes: value })}
                />
              </div>
            </SettingsGroupBox>
          </section>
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
