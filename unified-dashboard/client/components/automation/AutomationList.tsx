import { useTranslation } from "react-i18next";
import { Button, Input } from "@seosoyoung/soul-ui";
import { SettingsListHeader, SettingsListRow } from "../config/SettingsListDetail";
import type { AutomationRule } from "../../lib/automation-api";
import { ChoiceSelect } from "./automation-controls";
import { AutomationEmpty } from "./AutomationEmpty";
import { AutomationExceptionBadge } from "./AutomationExceptionBadge";
import type { AutomationMode } from "./useAutomationSettings";

export type ScopeFilter = "all" | "system" | "folder";
export type StateFilter = "all" | "enabled" | "disabled";

export function AutomationList({
  mode,
  rules,
  visibleRules,
  pending,
  search,
  onSearch,
  scopeFilter,
  onScopeFilter,
  stateFilter,
  onStateFilter,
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
  scopeFilter: ScopeFilter;
  onScopeFilter(value: ScopeFilter): void;
  stateFilter: StateFilter;
  onStateFilter(value: StateFilter): void;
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
          <ChoiceSelect
            label={t("automation.rules.scopeFilterLabel")}
            value={scopeFilter}
            onChange={value => onScopeFilter(value as ScopeFilter)}
            options={[
              { value: "all", label: t("automation.rules.scopeAll") },
              { value: "system", label: t("automation.rules.scopeSystem") },
              { value: "folder", label: t("automation.rules.scopeFolder") },
            ]}
          />
          <ChoiceSelect
            label={t("automation.rules.stateFilterLabel")}
            value={stateFilter}
            onChange={value => onStateFilter(value as StateFilter)}
            options={[
              { value: "all", label: t("automation.rules.stateAll") },
              { value: "enabled", label: t("automation.rules.stateEnabled") },
              { value: "disabled", label: t("automation.rules.stateDisabled") },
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
            const meta = [
              rule.scopeKind === "system" ? t("automation.rules.scopeSystemBadge") : t("automation.rules.scopeFolderBadge"),
              ...(!effectiveEnabled ? [t("automation.rules.stateDisabled")] : []),
            ].join(" · ");
            return (
              <div key={rule.id} data-rule-id={rule.id}>
                <SettingsListRow
                  title={rule.name}
                  meta={meta}
                  selected={creating === null && selectedId === rule.id}
                  onSelect={() => onSelect(rule.id)}
                  titleBadge={<AutomationExceptionBadge rule={rule} />}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
