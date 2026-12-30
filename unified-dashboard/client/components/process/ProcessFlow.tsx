import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@seosoyoung/soul-ui";
import { ChevronRight } from "lucide-react";
import type { ProcessStageRule, ProcessStageView } from "../../lib/process-view-api";
import { KillStateBadge, RuleHealthBadge } from "./ProcessBadges";
import { orderStages, ruleKillBadge, stageHealthLabel, stageHealthVariant, stageLaneLabel } from "./process-labels";

export function ProcessRuleButton({
  rule, killSwitchActive, selected, onSelect, testId,
}: {
  rule: ProcessStageRule;
  killSwitchActive: boolean;
  selected: boolean;
  onSelect(trigger: HTMLButtonElement): void;
  testId: string;
}) {
  const showHealthBadge = rule.healthState !== "healthy";
  const showKillBadge = ruleKillBadge(rule, killSwitchActive) !== null;
  return (
    <button
      type="button"
      className="process-rule-button"
      data-testid={testId}
      data-rule-id={rule.ruleId}
      aria-pressed={selected}
      onClick={event => onSelect(event.currentTarget)}
    >
      <span className="process-rule-name">{rule.name}</span>
      {showHealthBadge || showKillBadge ? (
        <span className="process-rule-badges">
          {showHealthBadge ? <RuleHealthBadge health={rule.healthState} /> : null}
          {showKillBadge ? <KillStateBadge rule={rule} killSwitchActive={killSwitchActive} /> : null}
        </span>
      ) : null}
    </button>
  );
}

export function ProcessFlow({
  stages, killSwitchActive, selectedRuleId, onSelectRule,
}: {
  stages: ProcessStageView[];
  killSwitchActive: boolean;
  selectedRuleId: string | null;
  onSelectRule(ruleId: string, trigger: HTMLButtonElement): void;
}) {
  const { t } = useTranslation();
  const ordered = orderStages(stages);
  return (
    <ol className="process-flow" data-testid="process-flow">
      {ordered.map((stage, index) => (
        <Fragment key={stage.id}>
          <li className="process-flow-stage" data-testid={`process-stage-${stage.id}`} data-stage-id={stage.id} data-health={stage.health}>
            <div className="process-stage-top">
              <span className="process-stage-order" data-testid={`process-stage-order-${stage.id}`}>{index + 1}</span>
              {index > 0 ? (
                <span className="process-stage-link" aria-hidden="true">
                  <ChevronRight className="size-4" strokeWidth={1.4} absoluteStrokeWidth />
                </span>
              ) : null}
              <div className="process-stage-head">
                <Badge size="sm" variant={stage.lane === "guard" ? "info" : "secondary"}>{stageLaneLabel(t, stage.lane)}</Badge>
                <Badge size="sm" variant={stageHealthVariant(stage.health)}>{stageHealthLabel(t, stage.health)}</Badge>
              </div>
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
                      onSelect={trigger => onSelectRule(rule.ruleId, trigger)}
                      testId={`process-rule-${rule.ruleId}`}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
          {index < ordered.length - 1 ? (
            <li className="process-flow-connector" aria-hidden="true">
              <ChevronRight className="size-5" strokeWidth={1.4} absoluteStrokeWidth />
            </li>
          ) : null}
        </Fragment>
      ))}
    </ol>
  );
}
