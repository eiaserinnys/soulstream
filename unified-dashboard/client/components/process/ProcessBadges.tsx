import { useTranslation } from "react-i18next";
import { Badge } from "@seosoyoung/soul-ui";
import type { ProcessRuleHealthState, ProcessStageRule } from "../../lib/process-view-api";
import { killBadgeLabel, killBadgeVariant, ruleHealthLabel, ruleHealthVariant, ruleKillBadge } from "./process-labels";

export function RuleHealthBadge({ health }: { health: ProcessRuleHealthState }) {
  const { t } = useTranslation();
  return <Badge size="sm" variant={ruleHealthVariant(health)}>{ruleHealthLabel(t, health)}</Badge>;
}

export function KillStateBadge({ rule, killSwitchActive }: { rule: Pick<ProcessStageRule, "enabled" | "plane">; killSwitchActive: boolean }) {
  const { t } = useTranslation();
  const state = ruleKillBadge(rule, killSwitchActive);
  if (!state) return null;
  return <Badge size="sm" variant={killBadgeVariant(state)}>{killBadgeLabel(t, state)}</Badge>;
}
