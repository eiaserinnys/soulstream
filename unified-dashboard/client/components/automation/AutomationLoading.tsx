import { useTranslation } from "react-i18next";
import { Button, Input, Switch } from "@seosoyoung/soul-ui";
import { DetailTabs } from "../../v3/DetailTabs";
import { SettingsListDetailFrame, SettingsListHeader } from "../config/SettingsListDetail";
import { Segmented } from "./automation-controls";
import type { AutomationMode } from "./useAutomationSettings";

export function AutomationLoading({ mode, detailOpen }: { mode: AutomationMode; detailOpen: boolean }) {
  const { t } = useTranslation();
  const label = mode === "folder" ? t("automation.killSwitch.labelFolder") : t("automation.killSwitch.labelGlobal");
  const description = mode === "folder" ? t("automation.killSwitch.folderDescription") : t("automation.killSwitch.globalDescription");
  return (
    <>
      <section className="automation-kill-switch" data-testid="automation-kill-switch" data-stopped="false" aria-hidden="true">
        <div className="automation-kill-switch-main">
          <div className="automation-kill-switch-head">
            <div className="automation-kill-switch-copy">
              <h3>{t("automation.killSwitch.title")}</h3>
            </div>
            <div className="automation-kill-switch-control">
              <span className="automation-kill-switch-label">{label}</span>
              <Switch aria-label={label} checked={false} disabled />
            </div>
          </div>
          <p className="automation-kill-switch-description">{description}</p>
        </div>
      </section>
      <SettingsListDetailFrame
        testId="automation-list-detail"
        fill
        detailOpen={detailOpen}
        list={(
          <div className="automation-list" data-testid="automation-loading" role="status" aria-label={t("automation.common.loading")}>
            <SettingsListHeader
              title={t("automation.rules.title")}
              description={mode === "folder" ? t("automation.rules.folderDescription") : t("automation.rules.globalDescription")}
              actions={(
                <Button type="button" size="sm" data-testid="automation-list-new-rule" disabled>{t("automation.rules.newRule")}</Button>
              )}
            />
            <div className="automation-filters" aria-hidden="true">
              <Input aria-label={t("automation.rules.searchLabel")} placeholder={t("automation.rules.searchPlaceholder")}
                value="" disabled onChange={() => undefined} />
              <Segmented
                label={t("automation.rules.filterLabel")}
                value="all"
                disabled
                onChange={() => undefined}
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
            <div className="automation-list-rows" aria-hidden="true">
              {[0, 1, 2].map(index => (
                <div key={index}>
                  <div className="automation-skeleton-row block w-full rounded-floor px-2 py-2 text-sm">
                    <span className="automation-skeleton-line block h-5 w-3/4" />
                    <span className="automation-skeleton-line block h-4 w-1/2" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      >
        <div className="automation-detail" data-testid="automation-detail" aria-hidden="true">
          <div className="automation-rule-detail">
            <header className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="automation-skeleton-line h-6 w-2/3" />
                <div className="automation-skeleton-line mt-0 h-[18px] w-1/2" />
              </div>
              <div className="automation-skeleton-line h-5 w-24" />
            </header>
            <div className="automation-rule-badges">
              <div className="automation-skeleton-line h-[18px] w-16" />
              <div className="automation-skeleton-line h-[18px] w-20" />
            </div>
            <div className="automation-rule-tabs">
              <DetailTabs
                id="automation-rule-tabs-loading"
                label={t("automation.rules.title")}
                panelId="automation-rule-panel-loading"
                tabs={[
                  ["edit", t("automation.rule.editTab")],
                  ["simulate", t("automation.rule.simulateTab")],
                  ["revisions", t("automation.rule.revisionsTab")],
                  ["runs", t("automation.rule.runsTab")],
                ]}
                value="edit"
                onChange={() => undefined}
              />
            </div>
            <div className="automation-rule-panel">
              <div className="automation-editor">
                {[0, 1, 2].map(index => (
                  <div key={index} className="automation-skeleton-detail-row">
                    <span className="automation-skeleton-line h-5 w-24" />
                    <span className="automation-skeleton-line h-8 min-w-0 flex-1" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </SettingsListDetailFrame>
    </>
  );
}
