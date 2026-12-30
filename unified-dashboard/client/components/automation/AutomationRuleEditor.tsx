import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Checkbox, Input } from "@seosoyoung/soul-ui";
import {
  AutomationApiError,
  THREE_FAILURES_PRESET,
  automationErrorDetail,
  threeFailuresDefinition,
  type AutomationAction,
  type AutomationCatalog,
  type AutomationRule,
  type AutomationTrigger,
  type CreateRuleInput,
  type RuleDefinition,
  type UpdateRuleInput,
  type ValidationIssue,
} from "../../lib/automation-api";
import { AutomationPredicateEditor } from "./AutomationPredicateEditor";
import { ChoiceSelect } from "./automation-controls";
import type { AutomationMode } from "./useAutomationSettings";

const TOP_LEVEL_PATHS = new Set(["name", "description", "folderId", "preset", "scopeKind", "inheritToChildren", "enabled"]);
const ADVANCED_PATHS = ["definition.cooldownSeconds", "definition.maxPerDay", "definition.onUnknown"];

function newRuleDefinition(catalog: AutomationCatalog): RuleDefinition {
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

function initialDefinition(rule: AutomationRule | null | undefined, presetId: string | undefined, catalog: AutomationCatalog) {
  if (rule?.revision?.definition) return structuredClone(rule.revision.definition);
  if (presetId === THREE_FAILURES_PRESET || (presetId && catalog.presets.includes(presetId))) return threeFailuresDefinition();
  return newRuleDefinition(catalog);
}

function normalizeIssuePath(path: string): string {
  const value = path || "definition";
  if (value.startsWith("definition") || TOP_LEVEL_PATHS.has(value)) return value;
  return `definition.${value}`;
}

function numberFrom(value: string): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function AutomationRuleEditor({
  mode,
  folderId,
  folderName,
  rule,
  presetId,
  catalog,
  validateRule,
  onSave,
  onCancel,
}: {
  mode: AutomationMode;
  folderId?: string;
  folderName?: string;
  rule?: AutomationRule | null;
  presetId?: string;
  catalog: AutomationCatalog;
  validateRule(definition: RuleDefinition): Promise<{ valid: boolean; errors: ValidationIssue[] }>;
  onSave(payload: { kind: "create"; input: CreateRuleInput } | { kind: "update"; ruleId: string; input: UpdateRuleInput }): Promise<unknown>;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const editing = Boolean(rule);
  const presetBound = !editing && (presetId === THREE_FAILURES_PRESET || Boolean(presetId && catalog.presets.includes(presetId)));
  const [definition, setDefinition] = useState<RuleDefinition>(() => initialDefinition(rule, presetId, catalog));
  const initialJson = useRef(JSON.stringify(initialDefinition(rule, presetId, catalog)));
  const [name, setName] = useState(() => rule?.name ?? (presetBound ? t("automation.editor.presetRuleName") : ""));
  const [description, setDescription] = useState(() => rule?.description ?? (presetBound ? t("automation.editor.presetRuleDescription") : ""));
  const [scopeKind, setScopeKind] = useState<"system" | "folder">(() => rule?.scopeKind ?? (mode === "folder" ? "folder" : "system"));
  const [inherit, setInherit] = useState(() => rule?.inheritToChildren ?? (mode === "folder"));
  const [enabled, setEnabled] = useState(() => rule?.enabled ?? false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [summaryDetail, setSummaryDetail] = useState<string | null>(null);
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const rootRef = useRef<HTMLFormElement>(null);

  const hasErrors = Object.keys(fieldErrors).length > 0 || Boolean(summaryDetail);
  const errorFor = (path: string) => fieldErrors[path];

  useEffect(() => {
    if (!focusPath || !rootRef.current) return;
    const elements = Array.from(rootRef.current.querySelectorAll<HTMLElement>("[data-field-path]"));
    const exact = elements.find(element => element.getAttribute("data-field-path") === focusPath);
    const prefix = elements.find(element => {
      const attr = element.getAttribute("data-field-path");
      return Boolean(attr && focusPath.startsWith(`${attr}.`));
    });
    const target = exact ?? prefix;
    if (target) {
      target.focus();
      setFocusPath(null);
    }
  }, [focusPath, fieldErrors, advancedOpen]);

  const applyErrors = (issues: ValidationIssue[]) => {
    const mapped: Record<string, string> = {};
    for (const issue of issues) {
      const path = normalizeIssuePath(issue.path);
      if (!(path in mapped)) mapped[path] = issue.message;
    }
    setFieldErrors(mapped);
    setSummaryDetail(null);
    if (Object.keys(mapped).some(path => ADVANCED_PATHS.includes(path))) setAdvancedOpen(true);
    const first = issues[0] ? normalizeIssuePath(issues[0].path) : null;
    if (first) setFocusPath(first);
  };

  const updateTrigger = (patch: Partial<AutomationTrigger>) => {
    setDefinition(current => ({ ...current, trigger: { ...current.trigger, ...patch } as AutomationTrigger }));
  };
  const changeTriggerType = (nextType: string) => {
    if (nextType === definition.trigger.type) return;
    const nextTrigger: AutomationTrigger = nextType === "threshold"
      ? { id: definition.trigger.id, type: "threshold", event: definition.trigger.event, threshold: 3, windowDays: 30, distinctBy: "terminationKey" }
      : { id: definition.trigger.id, type: "event", event: definition.trigger.event };
    setDefinition(current => ({ ...current, trigger: nextTrigger }));
  };
  const action: AutomationAction = definition.then[0] ?? newRuleDefinition(catalog).then[0]!;
  const updateAction = (patch: Partial<AutomationAction>) => {
    setDefinition(current => ({ ...current, then: [{ ...action, ...patch }] as RuleDefinition["then"] }));
  };
  const toggleReturnOn = (state: "done" | "cancelled", checked: boolean) => {
    const current = action.returnOn ?? [];
    const next = (["done", "cancelled"] as const).filter(value => value === state ? checked : current.includes(value));
    updateAction({ returnOn: [...next] });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !name.trim()) return;
    setSaving(true);
    setFieldErrors({});
    setSummaryDetail(null);
    setFocusPath(null);
    try {
      const validation = await validateRule(definition);
      if (!validation.valid) {
        applyErrors(validation.errors);
        return;
      }
      if (rule) {
        const input: UpdateRuleInput = { expectedVersion: rule.version, name: name.trim(), description, definition };
        await onSave({ kind: "update", ruleId: rule.id, input });
      } else {
        const presetUnchanged = presetBound && JSON.stringify(definition) === initialJson.current;
        const input: CreateRuleInput = {
          name: name.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          scopeKind,
          ...(scopeKind === "folder" && folderId ? { folderId } : {}),
          inheritToChildren: scopeKind === "folder" ? inherit : false,
          ...(presetUnchanged ? { preset: THREE_FAILURES_PRESET } : { definition }),
          enabled,
        };
        await onSave({ kind: "create", input });
      }
    } catch (error) {
      if (error instanceof AutomationApiError && error.status === 422 && error.errors.length > 0) {
        applyErrors(error.errors);
      } else if (error instanceof AutomationApiError && error.status === 422) {
        setSummaryDetail(error.detail);
      } else if (error instanceof AutomationApiError && error.status === 409) {
        setSummaryDetail(t("automation.errors.conflict"));
      } else {
        setSummaryDetail(automationErrorDetail(error));
      }
    } finally {
      setSaving(false);
    }
  };

  const fieldError = (path: string) => {
    const message = errorFor(path);
    return message ? <p className="automation-field-error" role="alert" data-error-path={path} data-v3-selectable-content="true">{message}</p> : null;
  };

  const eventOptions = catalog.events.map(item => ({ value: item.type, label: item.type }));
  const actionTypeOptions = catalog.actions.map(item => ({ value: item.type, label: item.type }));
  const roleOptions = catalog.roles.map(role => ({ value: role, label: role }));

  return (
    <form ref={rootRef} className="automation-editor" onSubmit={submit} noValidate>
      <div className="automation-editor-head">
        <h3>{editing ? t("automation.editor.editTitle") : t("automation.editor.createTitle")}</h3>
        {rule?.presetId ? <p className="automation-hint">{t("automation.editor.presetManagedNote")}</p> : null}
      </div>
      {hasErrors ? (
        <div className="automation-form-errors" role="alert" data-testid="automation-form-errors" data-v3-selectable-content="true">
          <p>{t("automation.editor.formErrors")}</p>
          {summaryDetail ? <p data-v3-selectable-content="true">{summaryDetail}</p> : null}
        </div>
      ) : null}
      <div className="automation-field">
        <label className="automation-label" htmlFor="automation-rule-name">{t("automation.editor.name")}</label>
        <Input id="automation-rule-name" aria-label={t("automation.editor.name")} value={name}
          placeholder={t("automation.editor.namePlaceholder")} data-field-path="name"
          aria-invalid={Boolean(errorFor("name"))} onChange={event => setName(event.target.value)} />
        {fieldError("name")}
      </div>
      <div className="automation-field">
        <label className="automation-label" htmlFor="automation-rule-description">{t("automation.editor.description")}</label>
        <textarea id="automation-rule-description" className="automation-textarea" rows={2}
          aria-label={t("automation.editor.description")} value={description}
          placeholder={t("automation.editor.descriptionPlaceholder")} data-field-path="description"
          aria-invalid={Boolean(errorFor("description"))}
          onChange={event => setDescription(event.target.value)} />
        {fieldError("description")}
      </div>
      <div className="automation-field-row">
        <div className="automation-field">
          <span className="automation-label">{t("automation.editor.scope")}</span>
          {editing ? (
            <div className="automation-scope-static">
              <Badge variant="secondary">{rule?.scopeKind === "folder" ? t("automation.rules.scopeFolderBadge") : t("automation.rules.scopeSystemBadge")}</Badge>
              {rule?.scopeKind === "folder" && (rule.folderId ?? folderName) ? <span>{rule.folderId ?? folderName}</span> : null}
              {rule?.inheritToChildren ? <Badge variant="outline">{t("automation.rules.inheritBadge")}</Badge> : null}
            </div>
          ) : mode === "folder" ? (
            <ChoiceSelect label={t("automation.editor.scope")} value={scopeKind} fieldPath="scopeKind"
              options={[
                { value: "folder", label: t("automation.editor.scopeFolder") },
                { value: "system", label: t("automation.editor.scopeSystem") },
              ]} onChange={value => setScopeKind(value as "system" | "folder")} />
          ) : (
            <span className="automation-static-value">{t("automation.editor.scopeSystem")}</span>
          )}
          {!editing && scopeKind === "folder" && folderName ? <p className="automation-hint">{t("automation.rules.scopeFolderBadge")} · {folderName}</p> : null}
        </div>
        {!editing && mode === "folder" && scopeKind === "folder" ? (
          <label className="automation-check">
            <Checkbox checked={inherit} onCheckedChange={checked => setInherit(Boolean(checked))} />
            <span>{t("automation.editor.inherit")}</span>
          </label>
        ) : null}
        {!editing ? (
          <label className="automation-check">
            <Checkbox checked={enabled} onCheckedChange={checked => setEnabled(Boolean(checked))} />
            <span>{t("automation.editor.enabled")}</span>
          </label>
        ) : null}
      </div>

      <section className="automation-editor-section" data-field-path="definition.trigger" tabIndex={-1}>
        <h4>{t("automation.editor.triggerSection")}</h4>
        <div className="automation-field-row">
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.triggerType")}</span>
            <ChoiceSelect label={t("automation.editor.triggerType")} value={definition.trigger.type} fieldPath="definition.trigger.type"
              options={[
                { value: "threshold", label: t("automation.editor.triggerThresholdType") },
                { value: "event", label: t("automation.editor.triggerEventType") },
              ]} onChange={changeTriggerType} />
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.triggerEvent")}</span>
            <ChoiceSelect label={t("automation.editor.triggerEvent")} value={definition.trigger.event} fieldPath="definition.trigger.event"
              options={eventOptions} onChange={event => updateTrigger({ event })} />
          </div>
          <div className="automation-field">
            <label className="automation-label" htmlFor="automation-trigger-id">{t("automation.editor.triggerId")}</label>
            <Input id="automation-trigger-id" aria-label={t("automation.editor.triggerId")} value={definition.trigger.id}
              data-field-path="definition.trigger.id" onChange={event => updateTrigger({ id: event.target.value })} />
          </div>
        </div>
        {definition.trigger.type === "threshold" ? (
          <div className="automation-field-row">
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.threshold")}</span>
              <Input type="number" min={1} aria-label={t("automation.editor.threshold")} data-field-path="definition.trigger.threshold"
                value={definition.trigger.threshold} onChange={event => updateTrigger({ threshold: numberFrom(event.target.value) })} />
              {fieldError("definition.trigger.threshold")}
            </div>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.windowDays")}</span>
              <Input type="number" min={1} aria-label={t("automation.editor.windowDays")} data-field-path="definition.trigger.windowDays"
                value={definition.trigger.windowDays} onChange={event => updateTrigger({ windowDays: numberFrom(event.target.value) })} />
              {fieldError("definition.trigger.windowDays")}
            </div>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.distinctBy")}</span>
              <Input aria-label={t("automation.editor.distinctBy")} data-field-path="definition.trigger.distinctBy"
                value={definition.trigger.distinctBy} onChange={event => updateTrigger({ distinctBy: event.target.value })} />
              {fieldError("definition.trigger.distinctBy")}
            </div>
          </div>
        ) : null}
      </section>

      <section className="automation-editor-section" data-field-path="definition.when" tabIndex={-1}>
        <h4>{t("automation.editor.conditionsSection")}</h4>
        <AutomationPredicateEditor value={definition.when} facts={catalog.facts}
          onChange={when => setDefinition(current => ({ ...current, when }))} />
        {fieldError("definition.when")}
      </section>

      <section className="automation-editor-section" data-field-path="definition.then" tabIndex={-1}>
        <h4>{t("automation.editor.actionsSection")}</h4>
        <div className="automation-field-row">
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.actionType")}</span>
            <ChoiceSelect label={t("automation.editor.actionType")} value={action.type} fieldPath="definition.then"
              options={actionTypeOptions} onChange={type => updateAction({ type })} />
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.linkType")}</span>
            <Input aria-label={t("automation.editor.linkType")} data-field-path="definition.then"
              value={action.linkType ?? ""} onChange={event => updateAction({ linkType: event.target.value })} />
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.assigneeBinding")}</span>
            <ChoiceSelect label={t("automation.editor.assigneeBinding")} value={action.assigneeBinding ?? roleOptions[0]?.value ?? "triage"}
              fieldPath="definition.then" options={roleOptions} onChange={assigneeBinding => updateAction({ assigneeBinding })} />
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.folderTarget")}</span>
            <ChoiceSelect label={t("automation.editor.folderTarget")} value={action.folder ?? "source"}
              fieldPath="definition.then" options={[{ value: "source", label: t("automation.editor.folderSource") }]}
              onChange={folder => updateAction({ folder })} />
          </div>
        </div>
        <div className="automation-check-row">
          <span className="automation-label">{t("automation.editor.returnOn")}</span>
          <label className="automation-check">
            <Checkbox checked={action.returnOn?.includes("done") ?? false} onCheckedChange={checked => toggleReturnOn("done", Boolean(checked))} />
            <span>{t("automation.editor.returnDone")}</span>
          </label>
          <label className="automation-check">
            <Checkbox checked={action.returnOn?.includes("cancelled") ?? false} onCheckedChange={checked => toggleReturnOn("cancelled", Boolean(checked))} />
            <span>{t("automation.editor.returnCancelled")}</span>
          </label>
          <label className="automation-check">
            <Checkbox checked={action.terminal === true} onCheckedChange={checked => updateAction({ terminal: Boolean(checked) })} />
            <span>{t("automation.editor.terminal")}</span>
          </label>
        </div>
      </section>

      <details className="automation-advanced" data-testid="automation-advanced" open={advancedOpen}
        onToggle={event => setAdvancedOpen(event.currentTarget.open)}>
        <summary>{t("automation.editor.advancedSummary")}</summary>
        <div className="automation-field-row">
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.cooldownSeconds")}</span>
            <Input type="number" min={0} aria-label={t("automation.editor.cooldownSeconds")} data-field-path="definition.cooldownSeconds"
              value={definition.cooldownSeconds} onChange={event => setDefinition(current => ({ ...current, cooldownSeconds: numberFrom(event.target.value) }))} />
            {fieldError("definition.cooldownSeconds")}
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.maxPerDay")}</span>
            <Input type="number" min={1} aria-label={t("automation.editor.maxPerDay")} data-field-path="definition.maxPerDay"
              value={definition.maxPerDay} onChange={event => setDefinition(current => ({ ...current, maxPerDay: numberFrom(event.target.value) }))} />
            {fieldError("definition.maxPerDay")}
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.onUnknown")}</span>
            <ChoiceSelect label={t("automation.editor.onUnknown")} value={definition.onUnknown ?? "deny"} fieldPath="definition.onUnknown"
              options={[
                { value: "deny", label: t("automation.editor.onUnknownDeny") },
                { value: "allow", label: t("automation.editor.onUnknownAllow") },
              ]} onChange={value => setDefinition(current => ({ ...current, onUnknown: value as "deny" | "allow" }))} />
          </div>
        </div>
      </details>

      <section className="automation-editor-preview">
        <h4>{t("automation.editor.definitionPreview")}</h4>
        <pre data-testid="automation-json-preview" data-v3-selectable-content="true" tabIndex={0}>
          {JSON.stringify(definition, null, 2)}
        </pre>
      </section>

      <div className="automation-editor-actions">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>{t("automation.common.cancel")}</Button>
        <Button type="submit" disabled={saving || !name.trim()}>
          {saving ? t("automation.common.saving") : editing ? t("automation.editor.saveUpdate") : t("automation.editor.saveCreate")}
        </Button>
      </div>
    </form>
  );
}
