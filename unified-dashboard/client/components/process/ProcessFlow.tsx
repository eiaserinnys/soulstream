import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@seosoyoung/soul-ui";
import { ChevronRight } from "lucide-react";
import type { ProcessStageRule, ProcessStageView } from "../../lib/process-view-api";
import { KillStateBadge, RuleHealthBadge } from "./ProcessBadges";
import { orderStages, stageHealthLabel, stageHealthVariant, stageLaneLabel } from "./process-labels";

export function ProcessRuleButton({
  rule, killSwitchActive, selected, onSelect, testId,
}: {
  rule: ProcessStageRule;
  killSwitchActive: boolean;
  selected: boolean;
  onSelect(): void;
  testId: string;
}) {
  return (
    <button
      type="button"
      className="process-rule-button"
      data-testid={testId}
      data-rule-id={rule.ruleId}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span className="process-rule-name">{rule.name}</span>
      <span className="process-rule-badges">
        {rule.healthState !== "healthy" ? <RuleHealthBadge health={rule.healthState} /> : null}
        <KillStateBadge rule={rule} killSwitchActive={killSwitchActive} />
      </span>
    </button>
  );
}

export function ProcessFlow({
  stages, killSwitchActive, selectedRuleId, onSelectRule,
}: {
  stages: ProcessStageView[];
  killSwitchActive: boolean;
  selectedRuleId: string | null;
  onSelectRule(ruleId: string): void;
}) {
  const { t } = useTranslation();
  const ordered = orderStages(stages);
  return (
    <ol className="process-flow" data-testid="process-flow">
      {ordered.map((stage, index) => (
        <Fragment key={stage.id}>
          {index > 0 ? (
            <li className="process-flow-connector" aria-hidden="true">
              <ChevronRight className="size-5" strokeWidth={1.4} absoluteStrokeWidth />
            </li>
          ) : null}
          <li className="process-flow-stage" data-testid={`process-stage-${stage.id}`} data-stage-id={stage.id} data-health={stage.health}>
            <div className="process-stage-head">
              <Badge size="sm" variant={stage.lane === "guard" ? "info" : "secondary"}>{stageLaneLabel(t, stage.lane)}</Badge>
              <Badge size="sm" variant={stageHealthVariant(stage.health)}>{stageHealthLabel(t, stage.health)}</Badge>
            </div>
            <h3 className="process-stage-title">{stage.label}</h3>
            <p className="process-stage-desc">{stage.description}</p>
            {stage.gateNote ? (
              <p className="process-stage-gate">{t("automation.processControl.flow.gateNote", { note: stage.gateNote })}</p>
            ) : null}
            {stage.rules.length > 0 ? (
              <ul className="process-stage-rules">
                {stage.rules.map(rule => (
                  <li key={rule.ruleId}>
                    <ProcessRuleButton
                      rule={rule}
                      killSwitchActive={killSwitchActive}
                      selected={selectedRuleId === rule.ruleId}
                      onSelect={() => onSelectRule(rule.ruleId)}
                      testId={`process-rule-${rule.ruleId}`}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="process-stage-empty">{t("automation.processControl.flow.noRules")}</p>
            )}
          </li>
        </Fragment>
      ))}
    </ol>
  );
}
