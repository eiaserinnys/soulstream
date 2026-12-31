import { Archive } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Switch } from "@seosoyoung/soul-ui";
import { DetailTabs } from "../../v3/DetailTabs";
import { navigateDashboard } from "../../dashboard-navigation";
import type {
  AutomationCatalog,
  AutomationRule,
  CreateRuleInput,
  RuleDefinition,
  UpdateRuleInput,
  ValidationIssue,
} from "../../lib/automation-api";
import { SettingsDetailHeader } from "../config/SettingsListDetail";
import { AutomationExceptionBadge } from "./AutomationExceptionBadge";
import { AutomationRevisionsPanel } from "./AutomationRevisionsPanel";
import { AutomationRuleEditor } from "./AutomationRuleEditor";
import { AutomationRunsPanel } from "./AutomationRunsPanel";
import { AutomationSimulationPanel } from "./AutomationSimulationPanel";
import { catalogPresetLabel, killStateForRule, planeLabel, processStageLabel } from "./automation-labels";
import type { AutomationMode } from "./useAutomationSettings";

export type RulePanelTab = "edit" | "simulate" | "revisions" | "runs";

export function AutomationRuleDetail({
  mode,
  folderId,
  folderName,
  rule,
  catalog,
  effectiveEnabled,
  tab,
  onTab,
  onToggle,
  onResetHealth,
  onArchive,
  onSave,
  validateRule,
  activateRevision,
  applyRule,
  stopped,
  request,
}: {
  mode: AutomationMode;
  folderId?: string;
  folderName?: string;
  rule: AutomationRule;
  catalog: AutomationCatalog;
  effectiveEnabled: boolean;
  tab: RulePanelTab;
  onTab(next: RulePanelTab): void;
  onToggle(enabled: boolean): void;
  onResetHealth(): void;
  onArchive(): void;
  onSave(payload: { kind: "create"; input: CreateRuleInput } | { kind: "update"; ruleId: string; input: UpdateRuleInput }): Promise<unknown>;
  validateRule(definition: RuleDefinition): Promise<{ valid: boolean; errors: ValidationIssue[] }>;
  activateRevision(ruleId: string, revisionId: string, expectedVersion: number): Promise<unknown>;
  applyRule(saved: AutomationRule): void;
  stopped: boolean;
  request?: typeof fetch;
}) {
  const { t } = useTranslation();
  const failed = rule.lastFailedRun;
  const plane = rule.plane ?? "automation";
  const processStage = rule.processStage ?? rule.revision?.definition.processStage ?? null;
  const pendingApproval = (rule.pendingProposalCount ?? 0) > 0 || rule.latestProposal?.status === "proposed";
  const killState = stopped ? killStateForRule(rule, effectiveEnabled) : null;
  const processHref = `/process?ruleId=${encodeURIComponent(rule.id)}`;
  return (
    <div className="automation-rule-detail">
      <SettingsDetailHeader
        title={rule.name}
        subtitle={rule.description || null}
        selectableTitle
        inlineActions
        actions={(
          <>
            <div data-testid="automation-archive-button">
              <Button type="button" variant="ghost" size="sm" onClick={onArchive} title={t("automation.rule.archive")}>
                <Archive aria-hidden="true" className="size-4" />
                <span>{t("automation.rule.archive")}</span>
              </Button>
            </div>
            <div className="automation-rule-switch">
              <span>{t("automation.rule.activeLabel")}</span>
              <Switch
                aria-label={t("automation.rule.activeLabel")}
                checked={effectiveEnabled}
                onCheckedChange={onToggle}
              />
            </div>
          </>
        )}
      />
      <div className="automation-rule-badges" data-testid="automation-rule-badges">
        <Badge variant="outline">
          {rule.scopeKind === "system"
            ? t("automation.rules.scopeSystemBadge")
            : t("automation.rules.scopeFolderBadge")}
        </Badge>
        <Badge variant={plane === "guard" ? "default" : "secondary"}>{planeLabel(t, plane)}</Badge>
        {processStage ? (
          <Badge variant="outline" data-testid="automation-process-stage-badge">{processStageLabel(t, processStage)}</Badge>
        ) : null}
        {!effectiveEnabled ? <Badge variant="secondary">{t("automation.rules.stateDisabled")}</Badge> : null}
        {killState === "protected" ? <Badge variant="success">{t("automation.rules.guardProtectedBadge")}</Badge> : null}
        {killState === "paused" ? <Badge variant="warning">{t("automation.rules.pausedBadge")}</Badge> : null}
        {pendingApproval ? <Badge variant="warning">{t("automation.rules.pendingApprovalBadge")}</Badge> : null}
        {rule.inheritToChildren ? <Badge variant="outline">{t("automation.rules.inheritBadge")}</Badge> : null}
        <AutomationExceptionBadge rule={rule} />
        {rule.presetId ? (
          <span className="automation-rule-origin" data-v3-selectable-content="true">
            {t("automation.rule.presetBadge", { name: catalogPresetLabel(t, rule.presetId) })}
          </span>
        ) : null}
        <span className="automation-rule-origin" data-v3-selectable-content="true">
          {t("automation.rule.version", { version: rule.version })}
        </span>
        <a
          className="automation-process-link"
          data-testid="automation-process-link"
          href={processHref}
          aria-label={t("automation.rule.processLink")}
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            navigateDashboard(processHref);
          }}
        >
          {t("automation.rule.processLink")}
        </a>
      </div>
      {rule.healthState === "tripped" ? (
        <section className="automation-health" data-testid="automation-health" aria-label={t("automation.health.tripped")}>
          <div className="automation-health-head">
            <Badge variant="error">{t("automation.health.tripped")}</Badge>
            <span className="automation-health-summary">
              {t("automation.health.summaryTripped", { n: rule.consecutiveFailures })}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={onResetHealth}>
              {t("automation.health.reset")}
            </Button>
          </div>
          {failed ? (
            <dl className="automation-health-details">
              <div>
                <dt>{t("automation.health.lastFailedRun")}</dt>
                <dd className="automation-health-run-id" title={failed.runId} data-v3-selectable-content="true">{t("automation.health.lastFailedRunId", { runId: failed.runId })}</dd>
              </div>
              {failed.error ? (
                <div>
                  <dt>{t("automation.health.lastError")}</dt>
                  <dd data-v3-selectable-content="true">{failed.error}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}
        </section>
      ) : null}
      <div className="automation-rule-tabs">
        <DetailTabs<RulePanelTab>
          id={`automation-rule-tabs-${rule.id}`}
          label={rule.name}
          panelId={`automation-rule-panel-${rule.id}`}
          tabs={[
            ["edit", t("automation.rule.editTab")],
            ["simulate", t("automation.rule.simulateTab")],
            ["revisions", t("automation.rule.revisionsTab")],
            ["runs", t("automation.rule.runsTab")],
          ]}
          value={tab}
          onChange={onTab}
        />
      </div>
      <div id={`automation-rule-panel-${rule.id}`} role="tabpanel" className="automation-rule-panel">
        <div className="automation-tab-panel" hidden={tab !== "edit"}>
          <AutomationRuleEditor
            mode={mode}
            folderId={folderId}
            folderName={folderName}
            rule={rule}
            catalog={catalog}
            validateRule={validateRule}
            onSave={onSave}
          />
        </div>
        {tab === "simulate" ? (
          <AutomationSimulationPanel rule={rule} catalog={catalog} folderId={folderId ?? rule.folderId ?? undefined} request={request} />
        ) : null}
        {tab === "revisions" ? (
          <AutomationRevisionsPanel
            rule={rule}
            folderName={folderName}
            request={request}
            onActivate={activateRevision}
            applyRule={applyRule}
          />
        ) : null}
        {tab === "runs" ? (
          <AutomationRunsPanel rule={rule} request={request} />
        ) : null}
      </div>
    </div>
  );
}
