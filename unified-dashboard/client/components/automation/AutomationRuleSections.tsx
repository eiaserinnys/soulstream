import type { Dispatch, ReactElement, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { Checkbox, Input, Switch } from "@seosoyoung/soul-ui";
import type {
  AutomationAction,
  AutomationCatalog,
  AutomationPlane,
  AutomationTrigger,
  RuleDefinition,
} from "../../lib/automation-api";
import { AutomationPredicateEditor } from "./AutomationPredicateEditor";
import { ChoiceSelect } from "./automation-controls";
import {
  DEFAULT_PROCESS_STAGES,
  catalogActionLabel,
  catalogEventLabel,
  catalogRoleLabel,
  processStageLabel,
} from "./automation-labels";
import { numberFrom } from "./automation-rule-model";

const TRIGGER_FIELDS = [
  "definition.trigger.type",
  "definition.trigger.event",
  "definition.trigger.id",
  "definition.trigger.threshold",
  "definition.trigger.windowDays",
  "definition.trigger.distinctBy",
  "definition.trigger.everyDays",
  "definition.trigger.everySeconds",
  "definition.trigger.first",
];

const THEN_FIELDS = [
  "definition.then",
  "definition.then.0.type",
  "definition.then.0.linkType",
  "definition.then.0.assigneeBinding",
  "definition.then.0.folder",
  "definition.then.0.returnOn",
  "definition.then.0.terminal",
  "definition.then.0.guidance",
];

export function AutomationRuleSections({
  catalog,
  definition,
  action,
  setDefinition,
  advancedOpen,
  setAdvancedOpen,
  fieldError,
  errorsUnder,
}: {
  catalog: AutomationCatalog;
  definition: RuleDefinition;
  action: AutomationAction;
  setDefinition: Dispatch<SetStateAction<RuleDefinition>>;
  advancedOpen: boolean;
  setAdvancedOpen: (open: boolean) => void;
  fieldError: (path: string) => ReactElement | null;
  errorsUnder: (prefix: string, exclude?: string[]) => ReactElement[];
}) {
  const { t } = useTranslation();
  const eventOptions = catalog.events.map(item => ({ value: item.type, label: catalogEventLabel(t, item.type) }));
  const actionTypeOptions = catalog.actions.map(item => ({ value: item.type, label: catalogActionLabel(t, item.type) }));
  const roleOptions = catalog.roles.map(role => ({ value: role, label: catalogRoleLabel(t, role) }));
  const stageValues = catalog.processStages?.length ? catalog.processStages : DEFAULT_PROCESS_STAGES;
  const stageOptions = [
    { value: "__none", label: t("automation.editor.processStageNone") },
    ...stageValues.map(stage => ({ value: stage, label: processStageLabel(t, stage) ?? stage })),
  ];
  const triggerEvent = "event" in definition.trigger && typeof definition.trigger.event === "string"
    ? definition.trigger.event
    : catalog.events[0]?.type ?? "card.status_entered";

  const updateTrigger = (patch: Partial<AutomationTrigger>) => {
    setDefinition(current => ({ ...current, trigger: { ...current.trigger, ...patch } as AutomationTrigger }));
  };
  const changeTriggerType = (nextType: string) => {
    if (nextType === definition.trigger.type) return;
    const nextTrigger: AutomationTrigger = nextType === "threshold"
      ? { id: definition.trigger.id, type: "threshold", event: triggerEvent, threshold: 3, windowDays: 30, distinctBy: "terminationKey" }
      : nextType === "interval"
        ? { id: definition.trigger.id, type: "interval", everyDays: 1, first: "after_interval" }
        : { id: definition.trigger.id, type: "event", event: triggerEvent };
    setDefinition(current => ({ ...current, trigger: nextTrigger }));
  };
  const changeActionType = (type: string) => {
    setDefinition(current => {
      const next = { type, ...(action.terminal === undefined ? {} : { terminal: action.terminal }) } as AutomationAction;
      if (type === "create_linked_card") {
        next.linkType = action.linkType ?? "escalation";
        next.returnOn = action.returnOn;
        next.assigneeBinding = action.assigneeBinding;
        next.folder = action.folder ?? "source";
      } else if (type === "reassign_card") {
        if (action.assigneeBinding) next.assigneeBinding = action.assigneeBinding;
      } else if (type === "deny" || type === "intervene_session") {
        if (action.guidance !== undefined) next.guidance = action.guidance;
      }
      return { ...current, then: [next] as RuleDefinition["then"] };
    });
  };
  const updateAction = (patch: Partial<AutomationAction>) => {
    setDefinition(current => ({ ...current, then: [{ ...action, ...patch }] as RuleDefinition["then"] }));
  };
  const toggleReturnOn = (state: "done" | "cancelled", checked: boolean) => {
    const current = action.returnOn ?? [];
    const next = (["done", "cancelled"] as const).filter(value => value === state ? checked : current.includes(value));
    updateAction({ returnOn: [...next] });
  };

  return (
    <>
      <section className="automation-editor-section" data-field-path="definition.plane" tabIndex={-1}>
        <h4>{t("automation.editor.planeSection")}</h4>
        <div className="automation-field-row">
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.plane")}</span>
            <ChoiceSelect label={t("automation.editor.plane")} value={definition.plane} fieldPath="definition.plane"
              options={[
                { value: "automation", label: t("automation.editor.planeAutomation") },
                { value: "guard", label: t("automation.editor.planeGuard") },
              ]}
              onChange={value => setDefinition(current => ({ ...current, plane: value as AutomationPlane }))} />
            {fieldError("definition.plane")}
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.mode")}</span>
            <ChoiceSelect label={t("automation.editor.mode")} value={definition.mode ?? "live"} fieldPath="definition.mode"
              options={[
                { value: "live", label: t("automation.editor.modeLive") },
                { value: "shadow", label: t("automation.editor.modeShadow") },
              ]}
              onChange={value => setDefinition(current => ({ ...current, mode: value as "live" | "shadow" }))} />
            {fieldError("definition.mode")}
          </div>
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.processStage")}</span>
            <ChoiceSelect label={t("automation.editor.processStage")} value={definition.processStage ?? "__none"}
              fieldPath="definition.processStage" options={stageOptions}
              onChange={value => setDefinition(current => ({ ...current, processStage: value === "__none" ? undefined : value }))} />
            {fieldError("definition.processStage")}
          </div>
        </div>
        <div className="automation-switch-row" data-field-path="definition.requireApproval">
          <span className="automation-label">{t("automation.editor.requireApproval")}</span>
          <div className="automation-switch-control">
            <Switch aria-label={t("automation.editor.requireApproval")} checked={definition.requireApproval === true}
              onCheckedChange={checked => setDefinition(current => ({ ...current, requireApproval: checked }))} />
          </div>
        </div>
        {fieldError("definition.requireApproval")}
      </section>

      <section className="automation-editor-section" data-field-path="definition.trigger" tabIndex={-1}>
        <h4>{t("automation.editor.triggerSection")}</h4>
        <div className="automation-field-row">
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.triggerType")}</span>
            <ChoiceSelect label={t("automation.editor.triggerType")} value={definition.trigger.type} fieldPath="definition.trigger.type"
              options={[
                { value: "threshold", label: t("automation.editor.triggerThresholdType") },
                { value: "event", label: t("automation.editor.triggerEventType") },
                { value: "interval", label: t("automation.editor.triggerIntervalType") },
              ]} onChange={changeTriggerType} />
            {fieldError("definition.trigger.type")}
          </div>
          {definition.trigger.type !== "interval" ? (
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.triggerEvent")}</span>
              <ChoiceSelect label={t("automation.editor.triggerEvent")} value={triggerEvent} fieldPath="definition.trigger.event"
                options={eventOptions} onChange={event => updateTrigger({ event })} />
              {fieldError("definition.trigger.event")}
            </div>
          ) : null}
          <div className="automation-field">
            <label className="automation-label" htmlFor="automation-trigger-id">{t("automation.editor.triggerId")}</label>
            <Input id="automation-trigger-id" aria-label={t("automation.editor.triggerId")} value={definition.trigger.id}
              data-field-path="definition.trigger.id" onChange={event => updateTrigger({ id: event.target.value })} />
            {fieldError("definition.trigger.id")}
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
        {definition.trigger.type === "interval" ? (
          <div className="automation-field-row">
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.everyDays")}</span>
              <Input type="number" min={1} aria-label={t("automation.editor.everyDays")} data-field-path="definition.trigger.everyDays"
                value={definition.trigger.everyDays ?? 1}
                onChange={event => updateTrigger({ everyDays: numberFrom(event.target.value) })} />
              {fieldError("definition.trigger.everyDays")}
            </div>
          </div>
        ) : null}
        {errorsUnder("definition.trigger", TRIGGER_FIELDS)}
      </section>

      <section className="automation-editor-section" data-field-path="definition.when" tabIndex={-1}>
        <h4>{t("automation.editor.conditionsSection")}</h4>
        <AutomationPredicateEditor value={definition.when} facts={catalog.facts}
          onChange={when => setDefinition(current => ({ ...current, when }))} />
        {errorsUnder("definition.when")}
      </section>

      <section className="automation-editor-section" data-field-path="definition.then" tabIndex={-1}>
        <h4>{t("automation.editor.actionsSection")}</h4>
        <div className="automation-field-row">
          <div className="automation-field">
            <span className="automation-label">{t("automation.editor.actionType")}</span>
            <ChoiceSelect label={t("automation.editor.actionType")} value={action.type} fieldPath="definition.then.0.type"
              options={actionTypeOptions} onChange={changeActionType} />
            {fieldError("definition.then.0.type")}
          </div>
          {action.type === "create_linked_card" ? (
            <>
              <div className="automation-field">
                <span className="automation-label">{t("automation.editor.linkType")}</span>
                <Input aria-label={t("automation.editor.linkType")} data-field-path="definition.then.0.linkType"
                  value={action.linkType ?? ""} onChange={event => updateAction({ linkType: event.target.value })} />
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
                  onChange={folder => updateAction({ folder })} />
                {fieldError("definition.then.0.folder")}
              </div>
            </>
          ) : null}
          {action.type === "reassign_card" ? (
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.assigneeBinding")}</span>
              <ChoiceSelect label={t("automation.editor.assigneeBinding")} value={action.assigneeBinding ?? roleOptions[0]?.value ?? "triage"}
                fieldPath="definition.then.0.assigneeBinding" options={roleOptions} onChange={assigneeBinding => updateAction({ assigneeBinding })} />
              {fieldError("definition.then.0.assigneeBinding")}
            </div>
          ) : null}
          {action.type === "deny" || action.type === "intervene_session" ? (
            <div className="automation-field" data-field-path="definition.then.0.guidance">
              <span className="automation-label">{t("automation.editor.actionGuidance")}</span>
              <Input aria-label={t("automation.editor.actionGuidance")} data-field-path="definition.then.0.guidance"
                value={action.guidance ?? ""} placeholder={t("automation.editor.actionGuidancePlaceholder")}
                onChange={event => updateAction({ guidance: event.target.value })} />
              {fieldError("definition.then.0.guidance")}
            </div>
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
        <div className="automation-check-row" data-field-path="definition.then.0.terminal">
          <span className="automation-label">{t("automation.editor.terminal")}</span>
          <label className="automation-check">
            <Checkbox checked={action.terminal === true} onCheckedChange={checked => updateAction({ terminal: Boolean(checked) })} />
            <span>{t("automation.editor.terminal")}</span>
          </label>
        </div>
        {fieldError("definition.then.0.terminal")}
        {errorsUnder("definition.then", THEN_FIELDS)}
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
            {fieldError("definition.onUnknown")}
          </div>
        </div>
      </details>

      <section className="automation-editor-preview">
        <h4>{t("automation.editor.definitionPreview")}</h4>
        <pre data-testid="automation-json-preview" data-v3-selectable-content="true" tabIndex={0}>
          {JSON.stringify(definition, null, 2)}
        </pre>
      </section>
    </>
  );
}
