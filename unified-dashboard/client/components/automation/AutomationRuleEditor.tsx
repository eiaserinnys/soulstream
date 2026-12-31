import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Checkbox, Input } from "@seosoyoung/soul-ui";
import {
  AutomationApiError,
  THREE_FAILURES_PRESET,
  automationErrorDetail,
  type AutomationCatalog,
  type AutomationRule,
  type CreateRuleInput,
  type RuleDefinition,
  type UpdateRuleInput,
  type ValidationIssue,
} from "../../lib/automation-api";
import { SettingsMultilineField } from "../config/SettingsListDetail";
import { usePublishSettingsDraft, type SettingsDraft } from "../config/settings-draft";
import { ChoiceSelect } from "./automation-controls";
import {
  initialDefinition,
  isAdvancedPath,
  mapValidationIssues,
  newRuleDefinition,
  type MappedIssue,
} from "./automation-rule-model";
import { requiredActionErrors } from "./AutomationActionEditor";
import { AutomationRuleSections } from "./AutomationRuleSections";
import type { AutomationMode } from "./useAutomationSettings";

type EditorValues = {
  name: string;
  description: string;
  scopeKind: "system" | "folder";
  inherit: boolean;
  enabled: boolean;
  definition: RuleDefinition;
};

function snapshotValues(values: EditorValues): EditorValues {
  return { ...values, definition: structuredClone(values.definition) };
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
  onCancel?(): void;
}) {
  const { t } = useTranslation();
  const editing = Boolean(rule);
  const presetBound = !editing && (presetId === THREE_FAILURES_PRESET || Boolean(presetId && catalog.presets.includes(presetId)));
  const [initial] = useState<EditorValues>(() => {
    const definition = initialDefinition(rule, presetId, catalog);
    return {
      name: rule?.name ?? (presetBound ? t("automation.editor.presetRuleName") : ""),
      description: rule?.description ?? (presetBound ? t("automation.editor.presetRuleDescription") : ""),
      scopeKind: rule?.scopeKind ?? (mode === "folder" ? "folder" : "system"),
      inherit: rule?.inheritToChildren ?? (mode === "folder"),
      enabled: rule?.enabled ?? false,
      definition,
    };
  });
  const [definition, setDefinition] = useState<RuleDefinition>(() => snapshotValues(initial).definition);
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [scopeKind, setScopeKind] = useState(initial.scopeKind);
  const [inherit, setInherit] = useState(initial.inherit);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [baseline, setBaseline] = useState<EditorValues>(() => snapshotValues(initial));
  const [advancedOpen, setAdvancedOpen] = useState(() => initial.definition.trigger.type === "node_resource");
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [issues, setIssues] = useState<MappedIssue[]>([]);
  const [summaryDetail, setSummaryDetail] = useState<string | null>(null);
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const rootRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<() => Promise<boolean>>(async () => false);
  const discardRef = useRef<() => void>(() => undefined);
  const ruleKey = rule ? `${rule.id}:${rule.version}:${rule.activeRevisionId ?? ""}` : "";
  const lastRuleKeyRef = useRef(ruleKey);

  const definitionJson = JSON.stringify(definition);
  const changeCount = [
    name !== baseline.name,
    description !== baseline.description,
    scopeKind !== baseline.scopeKind,
    inherit !== baseline.inherit,
    enabled !== baseline.enabled,
    definitionJson !== JSON.stringify(baseline.definition),
  ].filter(Boolean).length;
  const dirty = changeCount > 0;

  const hasErrors = Object.keys(fieldErrors).length > 0 || issues.length > 0 || Boolean(summaryDetail);
  const errorFor = (path: string) => fieldErrors[path];

  const resetValues = (values: EditorValues) => {
    const next = snapshotValues(values);
    setDefinition(next.definition);
    setName(next.name);
    setDescription(next.description);
    setScopeKind(next.scopeKind);
    setInherit(next.inherit);
    setEnabled(next.enabled);
  };

  const discard = () => {
    resetValues(baseline);
    setFieldErrors({});
    setIssues([]);
    setSummaryDetail(null);
    setAdvancedOpen(false);
    setFocusPath(null);
  };

  useEffect(() => {
    if (!rule || lastRuleKeyRef.current === ruleKey) return;
    lastRuleKeyRef.current = ruleKey;
    const next = snapshotValues({
      name: rule.name,
      description: rule.description,
      scopeKind: rule.scopeKind,
      inherit: rule.inheritToChildren,
      enabled: rule.enabled,
      definition: rule.revision?.definition ?? definition,
    });
    setBaseline(next);
    if (dirty || saving) return;
    resetValues(next);
    setFieldErrors({});
    setIssues([]);
    setSummaryDetail(null);
  }, [rule, ruleKey, dirty, saving, definition]);

  useEffect(() => {
    if (!focusPath || !rootRef.current) return;
    const elements = Array.from(rootRef.current.querySelectorAll<HTMLElement>("[data-field-path]"));
    const exact = elements.find(element => element.getAttribute("data-field-path") === focusPath);
    const prefixes = elements
      .filter(element => {
        const attr = element.getAttribute("data-field-path");
        return Boolean(attr && (focusPath === attr || focusPath.startsWith(`${attr}.`)));
      })
      .sort((left, right) => (right.getAttribute("data-field-path")?.length ?? 0) - (left.getAttribute("data-field-path")?.length ?? 0));
    const target = exact ?? prefixes[0];
    if (target) {
      const focusable = target.matches("input, textarea, select, button, [role='combobox'], [tabindex]")
        ? target
        : target.querySelector<HTMLElement>("input, textarea, select, button, [role='combobox'], [tabindex]");
      (focusable ?? target).focus();
    } else {
      summaryRef.current?.focus();
    }
    setFocusPath(null);
  }, [focusPath, fieldErrors, issues, advancedOpen]);

  const applyErrors = (nextIssues: ValidationIssue[]) => {
    const mapped = mapValidationIssues(nextIssues);
    setFieldErrors(mapped.fieldErrors);
    setIssues(mapped.issues);
    setSummaryDetail(null);
    if (Object.keys(mapped.fieldErrors).some(isAdvancedPath)) setAdvancedOpen(true);
    if (mapped.issues[0]) setFocusPath(mapped.issues[0].normalizedPath);
  };

  const action = definition.then[0] ?? newRuleDefinition(catalog).then[0]!;

  const performSave = async (): Promise<boolean> => {
    if (saving || !name.trim()) return false;
    const actionErrors = requiredActionErrors(action, t("automation.editor.requiredField"));
    const actionErrorPaths = Object.keys(actionErrors);
    if (actionErrorPaths.length > 0) {
      setFieldErrors(actionErrors);
      setIssues([]);
      setSummaryDetail(null);
      setFocusPath(actionErrorPaths[0] ?? null);
      return false;
    }
    setSaving(true);
    setFieldErrors({});
    setIssues([]);
    setSummaryDetail(null);
    setFocusPath(null);
    try {
      const validation = await validateRule(definition);
      if (!validation.valid) {
        applyErrors(validation.errors);
        return false;
      }
      if (rule) {
        const input: UpdateRuleInput = { expectedVersion: rule.version, name: name.trim(), description, definition };
        await onSave({ kind: "update", ruleId: rule.id, input });
        setBaseline(snapshotValues({ name, description, scopeKind, inherit, enabled, definition }));
        return true;
      }
      const presetUnchanged = presetBound && JSON.stringify(definition) === JSON.stringify(initial.definition);
      const input: CreateRuleInput = {
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        scopeKind,
        ...(scopeKind === "folder" && folderId ? { folderId } : {}),
        inheritToChildren: scopeKind === "folder" ? inherit : false,
        ...(presetUnchanged ? { preset: presetId } : { definition }),
        enabled,
      };
      await onSave({ kind: "create", input });
      setBaseline(snapshotValues({ name, description, scopeKind, inherit, enabled, definition }));
      return true;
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
      return false;
    } finally {
      setSaving(false);
    }
  };

  saveRef.current = performSave;
  discardRef.current = discard;

  const draft: SettingsDraft | null = dirty ? {
    changeCount,
    summary: t("automation.editor.draftSummary", { name: name.trim() || t("automation.editor.createTitle") }),
    busy: saving,
    saveBlocked: !name.trim(),
    notice: null,
    save: () => saveRef.current(),
    discard: () => discardRef.current(),
  } : null;
  usePublishSettingsDraft(draft);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void performSave();
  };

  const fieldError = (path: string) => {
    const message = errorFor(path);
    return message ? <p className="automation-field-error" role="alert" data-error-path={path} data-v3-selectable-content="true">{message}</p> : null;
  };

  const errorsUnder = (prefix: string, exclude: string[] = []) => Object.entries(fieldErrors)
    .filter(([path]) => (path === prefix || path.startsWith(`${prefix}.`))
      && !exclude.some(excluded => path === excluded || path.startsWith(`${excluded}.`)))
    .map(([path, message]) => (
      <p key={path} className="automation-field-error" role="alert" data-error-path={path} data-v3-selectable-content="true">{message}</p>
    ));

  return (
    <form ref={rootRef} className="automation-editor" onSubmit={submit} noValidate>
      {!editing ? <div className="automation-editor-head"><h3>{t("automation.editor.createTitle")}</h3></div> : null}
      {hasErrors ? (
        <div ref={summaryRef} tabIndex={-1} className="automation-form-errors" role="alert" data-testid="automation-form-errors" data-v3-selectable-content="true">
          <p>{t("automation.editor.formErrors")}</p>
          {issues.length > 0 ? (
            <ul className="automation-form-error-list">
              {issues.map((issue, index) => (
                <li key={`${issue.rawPath}-${index}`} data-v3-selectable-content="true">
                  <code>{issue.rawPath}</code> {issue.message}
                </li>
              ))}
            </ul>
          ) : null}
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
        <span className="automation-label">{t("automation.editor.description")}</span>
        <div className="automation-multiline-field" data-field-path="description">
          <SettingsMultilineField label={t("automation.editor.description")} labelHidden value={description}
            rows={2} placeholder={t("automation.editor.descriptionPlaceholder")}
            ariaInvalid={Boolean(errorFor("description"))} onChange={setDescription} />
        </div>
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
          {fieldError("scopeKind")}
        </div>
        {!editing && mode === "folder" && scopeKind === "folder" ? (
          <>
            <label className="automation-check" data-field-path="inheritToChildren">
              <Checkbox checked={inherit} onCheckedChange={checked => setInherit(Boolean(checked))} />
              <span>{t("automation.editor.inherit")}</span>
            </label>
            {fieldError("inheritToChildren")}
          </>
        ) : null}
        {!editing ? (
          <>
            <label className="automation-check" data-field-path="enabled">
              <Checkbox checked={enabled} onCheckedChange={checked => setEnabled(Boolean(checked))} />
              <span>{t("automation.editor.enabled")}</span>
            </label>
            {fieldError("enabled")}
          </>
        ) : null}
      </div>

      <AutomationRuleSections
        catalog={catalog}
        definition={definition}
        action={action}
        scopeKind={scopeKind}
        setDefinition={setDefinition}
        advancedOpen={advancedOpen}
        setAdvancedOpen={setAdvancedOpen}
        fieldError={fieldError}
        errorsUnder={errorsUnder}
      />

      <div className="automation-editor-actions">
        <Button type="button" variant="ghost" onClick={() => editing ? discard() : onCancel?.()} disabled={saving}>{t("automation.common.cancel")}</Button>
        <Button type="submit" disabled={saving || !name.trim()}>
          {saving ? t("automation.common.saving") : editing ? t("automation.editor.saveUpdate") : t("automation.editor.saveCreate")}
        </Button>
      </div>
    </form>
  );
}
