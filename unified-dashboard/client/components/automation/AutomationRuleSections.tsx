import { useRef, type Dispatch, type ReactElement, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { Input, Switch } from "@seosoyoung/soul-ui";
import type {
  AutomationAction, AutomationCatalog, AutomationPlane, AutomationPredicate, AutomationTrigger,
  NodeResourceCondition, NodeResourceMetric, RuleDefinition,
} from "../../lib/automation-api";
import { AutomationActionEditor } from "./AutomationActionEditor";
import { AutomationPredicateEditor } from "./AutomationPredicateEditor";
import { ChoiceSelect } from "./automation-controls";
import {
  DEFAULT_PROCESS_STAGES, catalogEventLabel, nodeResourceConditionLabel, nodeResourceMetricLabel,
  processStageLabel, triggerTypeLabel,
} from "./automation-labels";
import {
  NODE_RESOURCE_METRICS, defaultActionForType, defaultRuleWhen, nodeResourceTriggerFor, nullableNumberFrom,
  numberFrom, optionalNumberFrom, withNodeResourceCondition, withNodeResourceMetric,
} from "./automation-rule-model";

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
  "definition.trigger.condition",
  "definition.trigger.metric",
  "definition.trigger.usagePercentThreshold",
  "definition.trigger.loadPerCoreThreshold",
  "definition.trigger.minAvailableGib",
  "definition.trigger.recoveryMarginPercent",
  "definition.trigger.cpuMaxUsagePercent",
  "definition.trigger.memoryMaxUsagePercent",
  "definition.trigger.diskMaxUsagePercent",
  "definition.trigger.sustainedSeconds",
  "definition.trigger.cooldownSeconds",
];

const NODE_RESOURCE_CONDITIONS: NodeResourceCondition[] = ["threshold_exceeded", "recovered", "low_load"];

const NODE_RESOURCE_AUTO_WHEN: AutomationPredicate = { fact: "node.id", op: "exists", value: true };

const NODE_RESOURCE_DEFAULT_COOLDOWN: Record<NodeResourceCondition, number> = {
  threshold_exceeded: 1800,
  recovered: 0,
  low_load: 1800,
};

function isNodeResourceAutoWhen(when: AutomationPredicate): boolean {
  return "fact" in when && when.fact === "node.id" && when.op === "exists" && when.value === true;
}

export function AutomationRuleSections({
  catalog,
  definition,
  action,
  scopeKind,
  setDefinition,
  advancedOpen,
  setAdvancedOpen,
  fieldError,
  errorsUnder,
}: {
  catalog: AutomationCatalog;
  definition: RuleDefinition;
  action: AutomationAction;
  scopeKind: "system" | "folder";
  setDefinition: Dispatch<SetStateAction<RuleDefinition>>;
  advancedOpen: boolean;
  setAdvancedOpen: (open: boolean) => void;
  fieldError: (path: string) => ReactElement | null;
  errorsUnder: (prefix: string, exclude?: string[]) => ReactElement[];
}) {
  const { t } = useTranslation();
  const eventOptions = catalog.events.map(item => ({ value: item.type, label: catalogEventLabel(t, item.type) }));
  const triggerTypes = definition.plane === "guard"
    ? ["event"]
    : scopeKind === "folder"
      ? ["threshold", "event", "interval"]
      : ["threshold", "event", "interval", "node_resource"];
  if (!triggerTypes.includes(definition.trigger.type)) triggerTypes.unshift(definition.trigger.type);
  const triggerTypeOptions = triggerTypes.map(value => ({ value, label: triggerTypeLabel(t, value) }));
  const stageValues = catalog.processStages?.length ? catalog.processStages : DEFAULT_PROCESS_STAGES;
  const stageOptions = [
    { value: "__none", label: t("automation.editor.processStageNone") },
    ...stageValues.map(stage => ({ value: stage, label: processStageLabel(t, stage) ?? stage })),
  ];
  const triggerEvent = "event" in definition.trigger && typeof definition.trigger.event === "string"
    ? definition.trigger.event
    : catalog.events[0]?.type ?? "card.status_entered";
  const nodeResource = definition.trigger.type === "node_resource" ? definition.trigger : null;
  const nodeResourceThresholdFields = nodeResource !== null
    && nodeResource.condition !== "low_load"
    && (nodeResource.condition === "threshold_exceeded" || (nodeResource.metric ?? "any") !== "any");
  const nodeResourceMetricOptions = (nodeResource?.condition === "recovered"
    ? NODE_RESOURCE_METRICS
    : NODE_RESOURCE_METRICS.filter(value => value !== "any"))
    .map(value => ({ value, label: nodeResourceMetricLabel(t, value) }));

  const nodeResourceRevert = useRef<{ when: AutomationPredicate; cooldownSeconds: number } | null>(null);
  const updateTrigger = (patch: Partial<AutomationTrigger>) => {
    setDefinition(current => ({ ...current, trigger: { ...current.trigger, ...patch } as AutomationTrigger }));
  };
  const replaceTrigger = (next: AutomationTrigger) => {
    setDefinition(current => ({ ...current, trigger: next }));
  };
  const changeNodeResourceCondition = (next: NodeResourceCondition) => {
    setDefinition(current => {
      if (current.trigger.type !== "node_resource") return current;
      const previousCondition = current.trigger.condition;
      const cooldownSeconds = current.cooldownSeconds === NODE_RESOURCE_DEFAULT_COOLDOWN[previousCondition]
        ? NODE_RESOURCE_DEFAULT_COOLDOWN[next]
        : current.cooldownSeconds;
      return {
        ...current,
        trigger: withNodeResourceCondition(current.trigger, next),
        cooldownSeconds,
      };
    });
  };
  const restoreAfterNodeResource = (): { when: AutomationPredicate; cooldownSeconds: number } | null => {
    if (definition.trigger.type !== "node_resource" || !isNodeResourceAutoWhen(definition.when)) return null;
    const previous = nodeResourceRevert.current;
    nodeResourceRevert.current = null;
    return previous ?? { when: defaultRuleWhen(catalog), cooldownSeconds: definition.cooldownSeconds };
  };
  const changeTriggerType = (nextType: string) => {
    if (nextType === definition.trigger.type) return;
    if (nextType === "node_resource") {
      nodeResourceRevert.current = { when: definition.when, cooldownSeconds: definition.cooldownSeconds };
      setAdvancedOpen(true);
      setDefinition(current => ({
        ...current,
        trigger: nodeResourceTriggerFor(current.trigger.id, "threshold_exceeded"),
        when: NODE_RESOURCE_AUTO_WHEN,
        cooldownSeconds: NODE_RESOURCE_DEFAULT_COOLDOWN.threshold_exceeded,
      }));
      return;
    }
    const nextTrigger: AutomationTrigger = nextType === "threshold"
      ? { id: definition.trigger.id, type: "threshold", event: triggerEvent, threshold: 3, windowDays: 30, distinctBy: "terminationKey" }
      : nextType === "interval"
        ? { id: definition.trigger.id, type: "interval", everyDays: 1, first: "after_interval" }
        : { id: definition.trigger.id, type: "event", event: triggerEvent };
    const restored = restoreAfterNodeResource();
    if (restored) {
      setDefinition(current => ({ ...current, trigger: nextTrigger, ...restored }));
      return;
    }
    replaceTrigger(nextTrigger);
  };
  const changePlane = (plane: AutomationPlane) => {
    const restored = plane === "guard" ? restoreAfterNodeResource() : null;
    setDefinition(current => {
      const next: RuleDefinition = { ...current, plane };
      if (plane === "guard") {
        next.onUnknown = "deny";
        if (next.trigger.type !== "event") {
          next.trigger = { id: next.trigger.id, type: "event", event: triggerEvent };
          if (restored) {
            next.when = restored.when;
            next.cooldownSeconds = restored.cooldownSeconds;
          }
        }
        if (next.then[0]?.type !== "deny") {
          next.then = [defaultActionForType("deny", catalog)] as RuleDefinition["then"];
        }
      } else if (next.then[0]?.type === "deny") {
        const fallbackType = catalog.actions.find(item => item.type !== "deny")?.type ?? "create_linked_card";
        next.then = [defaultActionForType(fallbackType, catalog)] as RuleDefinition["then"];
      }
      return next;
    });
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
              onChange={value => changePlane(value as AutomationPlane)} />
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
              options={triggerTypeOptions} onChange={changeTriggerType} />
            {fieldError("definition.trigger.type")}
          </div>
          {nodeResource ? (
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.triggerCondition")}</span>
              <ChoiceSelect label={t("automation.editor.triggerCondition")} value={nodeResource.condition}
                fieldPath="definition.trigger.condition"
                options={NODE_RESOURCE_CONDITIONS.map(value => ({ value, label: nodeResourceConditionLabel(t, value) }))}
                onChange={condition => changeNodeResourceCondition(condition as NodeResourceCondition)} />
              {fieldError("definition.trigger.condition")}
            </div>
          ) : definition.trigger.type !== "interval" ? (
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
        {nodeResource ? (
          <div className="automation-field-row">
            {nodeResource.condition !== "low_load" ? (
              <div className="automation-field">
                <span className="automation-label">{t("automation.editor.triggerMetric")}</span>
                <ChoiceSelect label={t("automation.editor.triggerMetric")} value={nodeResource.metric ?? "any"}
                  fieldPath="definition.trigger.metric" options={nodeResourceMetricOptions}
                  onChange={metric => replaceTrigger(withNodeResourceMetric(nodeResource, metric as NodeResourceMetric))} />
                {fieldError("definition.trigger.metric")}
              </div>
            ) : null}
            {nodeResource.condition === "low_load" ? (
              <>
                <div className="automation-field">
                  <span className="automation-label">{t("automation.editor.triggerCpuMaxUsagePercent")}</span>
                  <Input type="number" min={1} max={100} step="any" aria-label={t("automation.editor.triggerCpuMaxUsagePercent")}
                    data-field-path="definition.trigger.cpuMaxUsagePercent" value={nodeResource.cpuMaxUsagePercent ?? ""}
                    onChange={event => updateTrigger({ cpuMaxUsagePercent: optionalNumberFrom(event.target.value) })} />
                  {fieldError("definition.trigger.cpuMaxUsagePercent")}
                </div>
                <div className="automation-field">
                  <span className="automation-label">{t("automation.editor.triggerMemoryMaxUsagePercent")}</span>
                  <Input type="number" min={1} max={100} step="any" aria-label={t("automation.editor.triggerMemoryMaxUsagePercent")}
                    data-field-path="definition.trigger.memoryMaxUsagePercent" value={nodeResource.memoryMaxUsagePercent ?? ""}
                    onChange={event => updateTrigger({ memoryMaxUsagePercent: optionalNumberFrom(event.target.value) })} />
                  {fieldError("definition.trigger.memoryMaxUsagePercent")}
                </div>
                <div className="automation-field">
                  <span className="automation-label">{t("automation.editor.triggerDiskMaxUsagePercent")}</span>
                  <Input type="number" min={1} max={100} step="any" aria-label={t("automation.editor.triggerDiskMaxUsagePercent")}
                    data-field-path="definition.trigger.diskMaxUsagePercent" value={nodeResource.diskMaxUsagePercent ?? ""}
                    onChange={event => updateTrigger({ diskMaxUsagePercent: optionalNumberFrom(event.target.value) })} />
                  {fieldError("definition.trigger.diskMaxUsagePercent")}
                </div>
              </>
            ) : null}
            {nodeResourceThresholdFields ? (
              <>
                <div className="automation-field">
                  <span className="automation-label">{t("automation.editor.triggerUsagePercentThreshold")}</span>
                  <Input type="number" min={1} max={100} step="any" aria-label={t("automation.editor.triggerUsagePercentThreshold")}
                    data-field-path="definition.trigger.usagePercentThreshold" value={nodeResource.usagePercentThreshold ?? ""}
                    onChange={event => updateTrigger({ usagePercentThreshold: optionalNumberFrom(event.target.value) })} />
                  {fieldError("definition.trigger.usagePercentThreshold")}
                </div>
                {nodeResource.metric === "cpu" ? (
                  <div className="automation-field">
                    <span className="automation-label">{t("automation.editor.triggerLoadPerCoreThreshold")}</span>
                    <Input type="number" min={0.1} max={100} step="any" aria-label={t("automation.editor.triggerLoadPerCoreThreshold")}
                      data-field-path="definition.trigger.loadPerCoreThreshold" placeholder={t("automation.editor.triggerUnused")}
                      value={nodeResource.loadPerCoreThreshold ?? ""}
                      onChange={event => updateTrigger({ loadPerCoreThreshold: nullableNumberFrom(event.target.value) })} />
                    {fieldError("definition.trigger.loadPerCoreThreshold")}
                  </div>
                ) : nodeResource.metric === "memory" || nodeResource.metric === "disk" ? (
                  <div className="automation-field">
                    <span className="automation-label">{t("automation.editor.triggerMinAvailableGib")}</span>
                    <Input type="number" min={0.1} max={nodeResource.metric === "disk" ? 10240 : 1024} step="any"
                      aria-label={t("automation.editor.triggerMinAvailableGib")}
                      data-field-path="definition.trigger.minAvailableGib" placeholder={t("automation.editor.triggerUnused")}
                      value={nodeResource.minAvailableGib ?? ""}
                      onChange={event => updateTrigger({ minAvailableGib: nullableNumberFrom(event.target.value) })} />
                    {fieldError("definition.trigger.minAvailableGib")}
                  </div>
                ) : null}
              </>
            ) : null}
            <div className="automation-field">
              <span className="automation-label">{t("automation.editor.triggerSustainedSeconds")}</span>
              <Input type="number" min={0} max={3600} aria-label={t("automation.editor.triggerSustainedSeconds")}
                data-field-path="definition.trigger.sustainedSeconds" value={nodeResource.sustainedSeconds ?? 0}
                onChange={event => updateTrigger({ sustainedSeconds: numberFrom(event.target.value) })} />
              {fieldError("definition.trigger.sustainedSeconds")}
            </div>
            {nodeResourceThresholdFields ? (
              <div className="automation-field">
                <span className="automation-label">{t("automation.editor.triggerRecoveryMarginPercent")}</span>
                <Input type="number" min={0} max={50} step="any" aria-label={t("automation.editor.triggerRecoveryMarginPercent")}
                  data-field-path="definition.trigger.recoveryMarginPercent" value={nodeResource.recoveryMarginPercent ?? ""}
                  onChange={event => updateTrigger({ recoveryMarginPercent: optionalNumberFrom(event.target.value) })} />
                {fieldError("definition.trigger.recoveryMarginPercent")}
              </div>
            ) : null}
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

      <AutomationActionEditor catalog={catalog} plane={definition.plane} action={action}
        onChange={next => setDefinition(current => ({ ...current, then: [next] as RuleDefinition["then"] }))}
        fieldError={fieldError} errorsUnder={errorsUnder} />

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
            <ChoiceSelect label={t("automation.editor.onUnknown")} value={definition.onUnknown ?? "allow"} fieldPath="definition.onUnknown"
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
