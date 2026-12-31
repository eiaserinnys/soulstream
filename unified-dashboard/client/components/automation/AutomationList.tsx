import { useTranslation } from "react-i18next";
import { Badge, Button, Input } from "@seosoyoung/soul-ui";
import { SettingsListHeader, SettingsListRow } from "../config/SettingsListDetail";
import type { AutomationRule } from "../../lib/automation-api";
import { Segmented } from "./automation-controls";
import { AutomationEmpty } from "./AutomationEmpty";
import { AutomationExceptionBadge } from "./AutomationExceptionBadge";
import { killStateForRule, planeLabel } from "./automation-labels";
import type { AutomationMode } from "./useAutomationSettings";

export type RuleFilter = "all" | "guard" | "automation" | "enabled" | "disabled" | "pending";

export function AutomationList({
  mode,
  rules,
  visibleRules,
  pending,
  search,
  onSearch,
  filter,
  onFilter,
  stopped,
  selectedId,
  creating,
  onSelect,
  onNewRule,
  onStartPreset,
  detailOpen,
}: {
  mode: AutomationMode;
  rules: AutomationRule[];
  visibleRules: AutomationRule[];
  pending: Record<string, boolean>;
  search: string;
  onSearch(value: string): void;
  filter: RuleFilter;
  onFilter(value: RuleFilter): void;
  stopped: boolean;
  selectedId: string | null;
  creating: unknown | null;
  onSelect(ruleId: string): void;
  onNewRule(): void;
  onStartPreset(): void;
  detailOpen: boolean;
}) {
  const { t } = useTranslation();
  const hasRules = rules.length > 0;
  return (
    <div className="automation-list">
      <SettingsListHeader
        title={t("automation.rules.title")}
        description={mode === "folder" ? t("automation.rules.folderDescription") : t("automation.rules.globalDescription")}
        actions={(
          <Button type="button" size="sm" data-testid="automation-list-new-rule" onClick={onNewRule}>
            {t("automation.rules.newRule")}
          </Button>
        )}
      />
      {hasRules ? (
        <div className="automation-filters">
          <Input
            aria-label={t("automation.rules.searchLabel")}
            placeholder={t("automation.rules.searchPlaceholder")}
            value={search}
            onChange={event => onSearch(event.target.value)}
          />
          <Segmented
            label={t("automation.rules.filterLabel")}
            value={filter}
            onChange={onFilter}
            testId="automation-rule-filters"
            options={[
              { value: "all", label: t("automation.rules.filterAll") },
              { value: "guard", label: t("automation.rules.filterGuard") },
              { value: "automation", label: t("automation.rules.filterAutomation") },
              { value: "enabled", label: t("automation.rules.filterEnabled") },
              { value: "disabled", label: t("automation.rules.filterDisabled") },
              { value: "pending", label: t("automation.rules.filterPending") },
            ]}
          />
        </div>
      ) : null}
      {!hasRules ? (
        detailOpen ? (
          <p className="automation-list-empty" data-v3-selectable-content="true">
            {mode === "folder" ? t("automation.rules.emptyFolder") : t("automation.rules.emptyGlobal")}
          </p>
        ) : (
          <AutomationEmpty mode={mode} onStartPreset={onStartPreset} onStartBlank={onNewRule} />
        )
      ) : visibleRules.length === 0 ? (
        <p className="automation-list-empty" data-v3-selectable-content="true">{t("automation.rules.noMatches")}</p>
      ) : (
        <div className="automation-list-rows">
          {visibleRules.map(rule => {
            const effectiveEnabled = rule.id in pending ? pending[rule.id] : rule.enabled;
            const plane = rule.plane ?? "automation";
            const pendingApproval = (rule.pendingProposalCount ?? 0) > 0 || rule.latestProposal?.status === "proposed";
            const meta = [
              planeLabel(t, plane),
              rule.scopeKind === "system" ? t("automation.rules.scopeSystemBadge") : t("automation.rules.scopeFolderBadge"),
              ...(!effectiveEnabled ? [t("automation.rules.stateDisabled")] : []),
            ].join(" · ");
            const killState = stopped ? killStateForRule(rule, effectiveEnabled) : null;
            const stateBadge = killState === "protected"
              ? <Badge variant="success">{t("automation.rules.guardProtectedBadge")}</Badge>
              : killState === "paused"
                ? <Badge variant="warning">{t("automation.rules.pausedBadge")}</Badge>
                : null;
            return (
              <div key={rule.id} data-rule-id={rule.id}>
                <SettingsListRow
                  title={rule.name}
                  meta={meta}
                  selected={creating === null && selectedId === rule.id}
                  onSelect={() => onSelect(rule.id)}
                  titleBadge={(
                    <>
                      {pendingApproval ? <Badge variant="warning">{t("automation.rules.pendingApprovalBadge")}</Badge> : null}
                      {stateBadge}
                      <AutomationExceptionBadge rule={rule} />
                    </>
                  )}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
