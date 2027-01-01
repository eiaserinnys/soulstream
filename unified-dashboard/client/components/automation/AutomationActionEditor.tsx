import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, Input } from "@seosoyoung/soul-ui";
import type {
  AutomationAction,
  AutomationActionOption,
  AutomationCatalog,
  AutomationPlane,
} from "../../lib/automation-api";
import { ChoiceSelect } from "./automation-controls";
import { catalogActionLabel, catalogLinkTypeLabel, catalogRoleLabel } from "./automation-labels";
import { BINDING_ROLES, defaultActionForType, numberFrom } from "./automation-rule-model";

const THEN_FIELDS = [
  "definition.then.0.type",
  "definition.then.0.linkType",
  "definition.then.0.assigneeBinding",
  "definition.then.0.folder",
  "definition.then.0.returnOn",
  "definition.then.0.terminal",
  "definition.then.0.guidance",
  "definition.then.0.targetBinding",
  "definition.then.0.messageTemplate",
  "definition.then.0.deliveryIntent",
  "definition.then.0.cardLimit",
  "definition.then.0.keepWorktree",
  "definition.then.0.keepReviewCount",
  "definition.then.0.handoffTemplate",
  "definition.then.0.to",
  "definition.then.0.deliverTo",
  "definition.then.0.questionTitleTemplate",
  "definition.then.0.questionTextTemplate",
  "definition.then.0.options",
];

export function requiredActionErrors(action: AutomationAction, message: string): Record<string, string> {
  const errors: Record<string, string> = {};
  if (action.type === "deny" && !(action.guidance ?? "").trim()) {
    errors["definition.then.0.guidance"] = message;
  }
  if (action.type === "intervene_session" && !(action.messageTemplate ?? "").trim()) {
    errors["definition.then.0.messageTemplate"] = message;
  }
  if (action.type === "ask_question") {
    if (!(action.questionTitleTemplate ?? "").trim()) errors["definition.then.0.questionTitleTemplate"] = message;
    if (!(action.questionTextTemplate ?? "").trim()) errors["definition.then.0.questionTextTemplate"] = message;
    const options = action.options ?? [];
    if (options.length < 1 || options.length > 3) errors["definition.then.0.options"] = message;
    options.forEach((option, index) => {
      if (!option.id.trim()) errors[`definition.then.0.options.${index}.id`] = message;
      if (!option.label.trim()) errors[`definition.then.0.options.${index}.label`] = message;
    });
  }
  return errors;
}

export function AutomationActionEditor({
  catalog,
  plane,
  action,
  onChange,
  fieldError,
  errorsUnder,
}: {
  catalog: AutomationCatalog;
  plane: AutomationPlane;
  action: AutomationAction;
  onChange: (action: AutomationAction) => void;
  fieldError: (path: string) => ReactElement | null;
  errorsUnder: (prefix: string, exclude?: string[]) => ReactElement[];
}) {
  const { t } = useTranslation();
  const actionTypes = catalog.actions
    .filter(item => plane === "guard" ? item.type === "deny" : item.type !== "deny")
    .map(item => ({ value: item.type, label: catalogActionLabel(t, item.type) }));
  if (!actionTypes.some(option => option.value === action.type)) {
    actionTypes.unshift({ value: action.type, label: catalogActionLabel(t, action.type) });
  }
  const roleValues = [...new Set([
    ...catalog.roles,
    ...BINDING_ROLES,
    ...(action.assigneeBinding ? [action.assigneeBinding] : []),
  ])];
  const roleOptions = roleValues.map(role => ({ value: role, label: catalogRoleLabel(t, role) }));
  const linkTypeOptions = ["escalation", "advise"].map(value => ({ value, label: catalogLinkTypeLabel(t, value) }));
  const updateAction = (patch: Partial<AutomationAction>) => onChange({ ...action, ...patch });
  const changeActionType = (type: string) => onChange(defaultActionForType(type, catalog));
  const toggleReturnOn = (state: "done" | "cancelled", checked: boolean) => {
    const current = action.returnOn ?? [];
    const next = (["done", "cancelled"] as const).filter(value => value === state ? checked : current.includes(value));
    updateAction({ returnOn: [...next] });
  };
  const updateOption = (index: number, patch: Partial<AutomationActionOption>) => {
    onChange({ ...action, options: (action.options ?? []).map((option, optionIndex) => optionIndex === index ? { ...option, ...patch } : option) });
  };
  const addOption = () => {
    const options = action.options ?? [];
    if (options.length >= 3) return;
    const ids = new Set(options.map(option => option.id));
    let index = 1;
    while (ids.has(`option-${index}`)) index += 1;
    onChange({ ...action, options: [...options, { id: `option-${index}`, label: "" }] });
  };
  const removeOption = (index: number) => {
    const options = action.options ?? [];
    if (options.length <= 1) return;
    onChange({ ...action, options: options.filter((_, optionIndex) => optionIndex !== index) });
  };

  return (
    <section className="automation-editor-section" data-field-path="definition.then" tabIndex={-1}>
      <h4>{t("automation.editor.actionsSection")}</h4>
      <div className="automation-field-row">
        <div className="automation-field">
          <span className="automation-label">{t("automation.editor.actionType")}</span>
          <ChoiceSelect label={t("automation.editor.actionType")} value={action.type} fieldPath="definition.then.0.type"
            options={actionTypes} onChange={changeActionType} />
          {fieldError("definition.then.0.type")}
        </div>
        {action.type === "create_linked_card" ? (
          <>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.linkType")}</span>
              <ChoiceSelect label={t("automation.editor.linkType")} value={action.linkType ?? "escalation"}
                fieldPath="definition.then.0.linkType" options={linkTypeOptions}
                onChange={linkType => updateAction({ linkType: linkType as AutomationAction["linkType"] })} />
              {fieldError("definition.then.0.linkType")}
            </div>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.assigneeBinding")}</span>
              <ChoiceSelect label={t("automation.editor.assigneeBinding")} value={action.assigneeBinding ?? roleOptions[0]?.value ?? "triage"}
                fieldPath="definition.then.0.assigneeBinding" options={roleOptions} onChange={assigneeBinding => updateAction({ assigneeBinding })} />
              {fieldError("definition.then.0.assigneeBinding")}
            </div>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.folderTarget")}</span>
              <ChoiceSelect label={t("automation.editor.folderTarget")} value={action.folder ?? "source"}
                fieldPath="definition.then.0.folder" options={[{ value: "source", label: t("automation.editor.folderSource") }]}
                onChange={folder => updateAction({ folder: folder as AutomationAction["folder"] })} />
              {fieldError("definition.then.0.folder")}
            </div>
          </>
        ) : null}
        {action.type === "intervene_session" ? (
          <>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.targetBinding")}</span>
              <ChoiceSelect label={t("automation.editor.targetBinding")} value={action.targetBinding ?? "card.assignee_session"}
                fieldPath="definition.then.0.targetBinding"
                options={[
                  { value: "card.assignee_session", label: t("automation.editor.targetBindingAssigneeSession") },
                  { value: "folder.advisor", label: t("automation.editor.targetBindingFolderAdvisor") },
                  { value: "librarian.team", label: t("automation.editor.targetBindingLibrarianTeam") },
                  { value: "pas.node_alerts", label: t("automation.editor.targetBindingNodeAlertsPas") },
                ]}
                onChange={targetBinding => updateAction({ targetBinding: targetBinding as AutomationAction["targetBinding"] })} />
              {fieldError("definition.then.0.targetBinding")}
            </div>
            <div className="automation-field" data-field-path="definition.then.0.messageTemplate">
              <span className="automation-label">{t("automation.editor.messageTemplate")}</span>
              <Input aria-label={t("automation.editor.messageTemplate")} data-field-path="definition.then.0.messageTemplate"
                value={action.messageTemplate ?? ""} onChange={event => updateAction({ messageTemplate: event.target.value })} />
              {fieldError("definition.then.0.messageTemplate")}
            </div>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.cardLimit")}</span>
              <Input type="number" min={1} aria-label={t("automation.editor.cardLimit")} data-field-path="definition.then.0.cardLimit"
                value={action.cardLimit ?? ""} onChange={event => updateAction({ cardLimit: event.target.value.trim() ? numberFrom(event.target.value) : undefined })} />
              {fieldError("definition.then.0.cardLimit")}
            </div>
          </>
        ) : null}
        {action.type === "reassign_card" ? (
          <>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.assigneeBinding")}</span>
              <ChoiceSelect label={t("automation.editor.assigneeBinding")} value={action.assigneeBinding ?? roleOptions[0]?.value ?? "triage"}
                fieldPath="definition.then.0.assigneeBinding" options={roleOptions} onChange={assigneeBinding => updateAction({ assigneeBinding })} />
              {fieldError("definition.then.0.assigneeBinding")}
            </div>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.handoffTemplate")}</span>
              <Input aria-label={t("automation.editor.handoffTemplate")} data-field-path="definition.then.0.handoffTemplate"
                value={action.handoffTemplate ?? ""} onChange={event => updateAction({ handoffTemplate: event.target.value || undefined })} />
              {fieldError("definition.then.0.handoffTemplate")}
            </div>
          </>
        ) : null}
        {action.type === "deny" ? (
          <div className="automation-field" data-field-path="definition.then.0.guidance">
            <span className="automation-label">{t("automation.editor.actionGuidanceRequired")}</span>
            <Input aria-label={t("automation.editor.actionGuidanceRequired")} data-field-path="definition.then.0.guidance"
              value={action.guidance ?? ""} placeholder={t("automation.editor.actionGuidancePlaceholder")}
              onChange={event => updateAction({ guidance: event.target.value })} />
            {fieldError("definition.then.0.guidance")}
          </div>
        ) : null}
        {action.type === "ask_question" ? (
          <>
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.to")}</span>
              <ChoiceSelect label={t("automation.editor.to")} value={action.to ?? "folder.owner"}
                fieldPath="definition.then.0.to" options={[{ value: "folder.owner", label: t("automation.editor.toFolderOwner") }]}
                onChange={to => updateAction({ to: to as AutomationAction["to"] })} />
              {fieldError("definition.then.0.to")}
            </div>
            <div className="automation-field" data-field-path="definition.then.0.questionTitleTemplate">
              <span className="automation-label">{t("automation.editor.questionTitleTemplate")}</span>
              <Input aria-label={t("automation.editor.questionTitleTemplate")} data-field-path="definition.then.0.questionTitleTemplate"
                value={action.questionTitleTemplate ?? ""} onChange={event => updateAction({ questionTitleTemplate: event.target.value })} />
              {fieldError("definition.then.0.questionTitleTemplate")}
            </div>
            <div className="automation-field" data-field-path="definition.then.0.questionTextTemplate">
              <span className="automation-label">{t("automation.editor.questionTextTemplate")}</span>
              <Input aria-label={t("automation.editor.questionTextTemplate")} data-field-path="definition.then.0.questionTextTemplate"
                value={action.questionTextTemplate ?? ""} onChange={event => updateAction({ questionTextTemplate: event.target.value })} />
              {fieldError("definition.then.0.questionTextTemplate")}
            </div>
          </>
        ) : null}
      </div>
      {action.type === "create_linked_card" ? (
        <>
          <div className="automation-check-row" data-field-path="definition.then.0.returnOn">
            <span className="automation-label">{t("automation.editor.returnOn")}</span>
            <label className="automation-check">
              <Checkbox checked={action.returnOn?.includes("done") ?? false} onCheckedChange={checked => toggleReturnOn("done", Boolean(checked))} />
              <span>{t("automation.editor.returnDone")}</span>
            </label>
            <label className="automation-check">
              <Checkbox checked={action.returnOn?.includes("cancelled") ?? false} onCheckedChange={checked => toggleReturnOn("cancelled", Boolean(checked))} />
              <span>{t("automation.editor.returnCancelled")}</span>
            </label>
          </div>
          {fieldError("definition.then.0.returnOn")}
        </>
      ) : null}
      {action.type === "intervene_session" ? (
        <div className="automation-check-row" data-field-path="definition.then.0.deliveryIntent">
          <label className="automation-check">
            <Checkbox checked={action.deliveryIntent === "durable_next_turn"}
              onCheckedChange={checked => updateAction({ deliveryIntent: checked ? "durable_next_turn" : undefined })} />
            <span>{t("automation.editor.deliveryIntentDurableNextTurn")}</span>
          </label>
        </div>
      ) : null}
      {action.type === "reassign_card" ? (
        <>
          <div className="automation-check-row" data-field-path="definition.then.0.keepWorktree">
            <label className="automation-check">
              <Checkbox checked={action.keepWorktree ?? true} onCheckedChange={checked => updateAction({ keepWorktree: Boolean(checked) })} />
              <span>{t("automation.editor.keepWorktree")}</span>
            </label>
            <label className="automation-check">
              <Checkbox checked={action.keepReviewCount ?? true} onCheckedChange={checked => updateAction({ keepReviewCount: Boolean(checked) })} />
              <span>{t("automation.editor.keepReviewCount")}</span>
            </label>
          </div>
        </>
      ) : null}
      {action.type === "ask_question" ? (
        <>
          <div className="automation-check-row" data-field-path="definition.then.0.deliverTo">
            <label className="automation-check">
              <Checkbox checked={action.deliverTo === "card.assignee_session"}
                onCheckedChange={checked => updateAction({ deliverTo: checked ? "card.assignee_session" : undefined })} />
              <span>{t("automation.editor.deliverToAssigneeSession")}</span>
            </label>
          </div>
          <div className="automation-option-list" role="group" aria-label={t("automation.editor.optionsRequired")} data-field-path="definition.then.0.options">
            <h5>{t("automation.editor.optionsRequired")}</h5>
            {(action.options ?? []).map((option, index) => (
              <div key={index} className="automation-field-row" data-field-path={`definition.then.0.options.${index}`}>
                <div className="automation-field">
                  <span className="automation-label">{t("automation.editor.optionLabelRequired")}</span>
                  <Input aria-label={t("automation.editor.optionLabelRequired")} data-field-path={`definition.then.0.options.${index}.label`}
                    value={option.label} onChange={event => updateOption(index, { label: event.target.value })} />
                  {fieldError(`definition.then.0.options.${index}.label`)}
                </div>
                <div className="automation-field">
                  <span className="automation-label">{t("automation.editor.optionIdRequired")}</span>
                  <Input aria-label={t("automation.editor.optionIdRequired")} data-field-path={`definition.then.0.options.${index}.id`}
                    value={option.id} onChange={event => updateOption(index, { id: event.target.value })} />
                  {fieldError(`definition.then.0.options.${index}.id`)}
                </div>
                <div className="automation-field">
                  <span className="automation-label">{t("automation.editor.optionDescription")}</span>
                  <Input aria-label={t("automation.editor.optionDescription")} data-field-path={`definition.then.0.options.${index}.description`}
                    value={option.description ?? ""} onChange={event => updateOption(index, { description: event.target.value || undefined })} />
                  {fieldError(`definition.then.0.options.${index}.description`)}
                </div>
                <div className="automation-field">
                  <span className="automation-label">{t("automation.editor.optionEffect")}</span>
                  <ChoiceSelect label={t("automation.editor.optionEffect")} value={option.effect ?? "__none"}
                    fieldPath={`definition.then.0.options.${index}.effect`}
                    options={[
                      { value: "__none", label: t("automation.editor.optionEffectNone") },
                      { value: "cancel_card", label: t("automation.editor.questionEffectCancelCard") },
                      { value: "accept_as_is", label: t("automation.editor.questionEffectAcceptAsIs") },
                      { value: "replay_run", label: t("automation.editor.questionEffectReplayRun") },
                    ]}
                    onChange={effect => updateOption(index, { effect: effect === "__none" ? undefined : effect as AutomationActionOption["effect"] })} />
                  {fieldError(`definition.then.0.options.${index}.effect`)}
                </div>
                <div className="automation-field">
                  <Button type="button" size="xs" variant="ghost" disabled={(action.options ?? []).length <= 1}
                    onClick={() => removeOption(index)}>{t("automation.editor.removeOption")}</Button>
                </div>
              </div>
            ))}
            <div className="automation-field">
              <Button type="button" size="sm" variant="outline" disabled={(action.options ?? []).length >= 3}
                onClick={addOption}>{t("automation.editor.addOption")}</Button>
              {fieldError("definition.then.0.options")}
            </div>
          </div>
        </>
      ) : null}
      {action.type !== "deny" ? (
        <>
          <div className="automation-check-row" data-field-path="definition.then.0.terminal">
            <span className="automation-label">{t("automation.editor.terminal")}</span>
            <label className="automation-check">
              <Checkbox checked={action.terminal === true} onCheckedChange={checked => updateAction({ terminal: Boolean(checked) })} />
              <span>{t("automation.editor.terminal")}</span>
            </label>
          </div>
          {fieldError("definition.then.0.terminal")}
        </>
      ) : null}
      {errorsUnder("definition.then", THEN_FIELDS)}
    </section>
  );
}
