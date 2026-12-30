import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Input, Switch } from "@seosoyoung/soul-ui";
import { DetailTabs } from "../../v3/DetailTabs";
import { SettingsListDetailFrame, SettingsListHeader, SettingsListRow } from "../config/SettingsListDetail";
import {
  THREE_FAILURES_PRESET,
  type AutomationRule,
  type CreateRuleInput,
  type UpdateRuleInput,
} from "../../lib/automation-api";
import { ChoiceSelect } from "./automation-controls";
import { AutomationBindingsCard } from "./AutomationBindingsCard";
import { AutomationKillSwitchBar } from "./AutomationKillSwitchBar";
import { AutomationRevisionsPanel } from "./AutomationRevisionsPanel";
import { AutomationRuleEditor } from "./AutomationRuleEditor";
import { AutomationRunsPanel } from "./AutomationRunsPanel";
import { useAutomationSettings, type AutomationMode } from "./useAutomationSettings";
import "./automation.css";
import "./automation-panels.css";

type RulePanelTab = "edit" | "revisions" | "runs";
type ScopeFilter = "all" | "system" | "folder";
type StateFilter = "all" | "enabled" | "disabled";

function exceptionBadge(rule: AutomationRule, t: ReturnType<typeof useTranslation>["t"]) {
  if (rule.healthState === "tripped") {
    return <Badge variant="error">{t("automation.health.tripped")}</Badge>;
  }
  if (rule.healthState === "setup_required") {
    return <Badge variant="warning">{t("automation.health.setupRequired")}</Badge>;
  }
  if (rule.healthState === "needs_review") {
    return <Badge variant="warning">{t("automation.health.needsReview")}</Badge>;
  }
  return null;
}

export function AutomationWorkspace({
  mode,
  folderId,
  folderName,
  request,
}: {
  mode: AutomationMode;
  folderId?: string;
  folderName?: string;
  request?: typeof fetch;
}) {
  const { t } = useTranslation();
  const settings = useAutomationSettings({ mode, folderId, request });
  const {
    phase,
    loadError,
    catalog,
    rules,
    killSwitch,
    bindings,
    pending,
    killSwitchPending,
    alerts,
    dismissAlert,
    reload,
    toggleRule,
    resetHealth,
    createRule,
    updateRule,
    archiveRule,
    activateRevision,
    putKillSwitch,
    validateRule,
    saveBindings,
  } = settings;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ presetId?: string } | null>(null);
  const [tab, setTab] = useState<RulePanelTab>("edit");
  const [editorReset, setEditorReset] = useState(0);
  const [detailView, setDetailView] = useState(true);
  const [search, setSearch] = useState("");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [archiving, setArchiving] = useState<AutomationRule | null>(null);

  useEffect(() => {
    if (phase !== "ready") return;
    if (selectedId && rules.some(rule => rule.id === selectedId)) return;
    const first = rules[0]?.id ?? null;
    setSelectedId(first);
    if (!rules.length) {
      setDetailView(true);
    }
  }, [phase, rules, selectedId]);

  const selectedRule = useMemo(
    () => rules.find(rule => rule.id === selectedId) ?? null,
    [rules, selectedId],
  );

  const visibleRules = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rules.filter(rule => {
      const matchesSearch = !query
        || rule.name.toLowerCase().includes(query)
        || rule.description.toLowerCase().includes(query);
      if (!matchesSearch) return false;
      if (scopeFilter !== "all" && rule.scopeKind !== scopeFilter) return false;
      const effectiveEnabled = rule.id in pending ? pending[rule.id] : rule.enabled;
      if (stateFilter === "enabled" && !effectiveEnabled) return false;
      if (stateFilter === "disabled" && effectiveEnabled) return false;
      return true;
    });
  }, [rules, search, scopeFilter, stateFilter, pending]);

  const selectRule = (ruleId: string) => {
    setSelectedId(ruleId);
    setCreating(null);
    setTab("edit");
    setDetailView(true);
  };

  const startCreate = (presetId?: string) => {
    setCreating(presetId ? { presetId } : {});
    setTab("edit");
    setDetailView(true);
  };

  const handleSave = async (payload:
    | { kind: "create"; input: CreateRuleInput }
    | { kind: "update"; ruleId: string; input: UpdateRuleInput }) => {
    if (payload.kind === "create") {
      const created = await createRule(payload.input);
      setCreating(null);
      setSelectedId(created.id);
      setTab("edit");
      setDetailView(true);
      return;
    }
    await updateRule(payload.ruleId, payload.input);
  };

  const confirmArchive = async () => {
    if (!archiving) return;
    const target = archiving;
    setArchiving(null);
    try {
      await archiveRule(target);
      if (selectedId === target.id) setSelectedId(null);
    } catch {
      // The hook already announced the archive failure.
    }
  };

  const hasRules = rules.length > 0;
  const detailOpen = creating !== null || (selectedRule !== null && detailView) || !hasRules;

  const listContent = (
    <div className="automation-list">
      <SettingsListHeader
        title={t("automation.rules.title")}
        description={mode === "folder" ? t("automation.rules.folderDescription") : t("automation.rules.globalDescription")}
        actions={(
          <Button type="button" size="sm" onClick={() => startCreate()}>
            {t("automation.rules.newRule")}
          </Button>
        )}
      />
      <div className="automation-filters">
        <Input
          aria-label={t("automation.rules.searchLabel")}
          placeholder={t("automation.rules.searchPlaceholder")}
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
        <ChoiceSelect
          label={t("automation.rules.scopeFilterLabel")}
          value={scopeFilter}
          onChange={value => setScopeFilter(value as ScopeFilter)}
          options={[
            { value: "all", label: t("automation.rules.scopeAll") },
            { value: "system", label: t("automation.rules.scopeSystem") },
            { value: "folder", label: t("automation.rules.scopeFolder") },
          ]}
        />
        <ChoiceSelect
          label={t("automation.rules.stateFilterLabel")}
          value={stateFilter}
          onChange={value => setStateFilter(value as StateFilter)}
          options={[
            { value: "all", label: t("automation.rules.stateAll") },
            { value: "enabled", label: t("automation.rules.stateEnabled") },
            { value: "disabled", label: t("automation.rules.stateDisabled") },
          ]}
        />
      </div>
      <p className="automation-list-count">{t("automation.rules.count", { n: visibleRules.length })}</p>
      {!hasRules ? (
        <p className="automation-list-empty" data-v3-selectable-content="true">
          {mode === "folder" ? t("automation.rules.emptyFolder") : t("automation.rules.emptyGlobal")}
        </p>
      ) : visibleRules.length === 0 ? (
        <p className="automation-list-empty" data-v3-selectable-content="true">{t("automation.rules.noMatches")}</p>
      ) : (
        <div className="automation-list-rows">
          {visibleRules.map(rule => {
            const effectiveEnabled = rule.id in pending ? pending[rule.id] : rule.enabled;
            const meta = [
              rule.scopeKind === "system" ? t("automation.rules.scopeSystemBadge") : t("automation.rules.scopeFolderBadge"),
              effectiveEnabled ? t("automation.rules.stateEnabled") : t("automation.rules.stateDisabled"),
            ].join(" · ");
            return (
              <SettingsListRow
                key={rule.id}
                title={rule.name}
                meta={meta}
                selected={creating === null && selectedId === rule.id}
                onSelect={() => selectRule(rule.id)}
                titleBadge={exceptionBadge(rule, t)}
              />
            );
          })}
        </div>
      )}
    </div>
  );

  const alertsNode = alerts.length > 0 ? (
    <div className="automation-alerts">
      {alerts.map(alert => (
        <div key={alert.id} role={alert.tone === "error" ? "alert" : "status"} className="automation-alert" data-tone={alert.tone}>
          <span data-v3-selectable-content="true">{t(alert.key)}{alert.detail ? ` ${alert.detail}` : ""}</span>
          <button type="button" className="automation-alert-dismiss" aria-label={t("automation.common.close")} onClick={() => dismissAlert(alert.id)}>×</button>
        </div>
      ))}
    </div>
  ) : null;

  if (phase === "loading") {
    return (
      <div className="automation-workspace" data-testid="automation-workspace" data-mode={mode}>
        <div className="automation-loading" data-testid="automation-loading" role="status">
          <p>{t("automation.common.loading")}</p>
          {[0, 1, 2, 3].map(index => <div key={index} className="automation-skeleton-bar" />)}
        </div>
      </div>
    );
  }

  if (phase === "error" || !catalog || !killSwitch) {
    return (
      <div className="automation-workspace" data-testid="automation-workspace" data-mode={mode}>
        <div className="automation-load-error" data-testid="automation-load-error" role="alert" data-v3-selectable-content="true">
          <p className="automation-load-error-title">{t("automation.errors.load")}</p>
          {loadError ? <p data-v3-selectable-content="true" className="automation-load-error-detail">{loadError}</p> : null}
          <Button type="button" variant="outline" onClick={() => void reload()}>
            {t("automation.common.retry")}
          </Button>
        </div>
      </div>
    );
  }

  const renderDetailBody = () => {
    if (creating && catalog) {
      return (
        <AutomationRuleEditor
          key={`create:${creating.presetId ?? "blank"}`}
          mode={mode}
          folderId={folderId}
          folderName={folderName}
          rule={null}
          presetId={creating.presetId}
          catalog={catalog}
          validateRule={validateRule}
          onSave={handleSave}
          onCancel={() => setCreating(null)}
        />
      );
    }
    if (selectedRule && catalog) {
      const effectiveEnabled = selectedRule.id in pending ? pending[selectedRule.id] : selectedRule.enabled;
      const failed = selectedRule.lastFailedRun;
      return (
        <div className="automation-rule-detail">
          <header className="automation-rule-head">
            <div className="automation-rule-heading">
              <h3 data-v3-selectable-content="true">{selectedRule.name}</h3>
              {selectedRule.description ? (
                <p data-v3-selectable-content="true" className="automation-rule-description">{selectedRule.description}</p>
              ) : null}
              <div className="automation-rule-badges">
                <Badge variant="outline">
                  {selectedRule.scopeKind === "system"
                    ? t("automation.rules.scopeSystemBadge")
                    : t("automation.rules.scopeFolderBadge")}
                </Badge>
                {selectedRule.inheritToChildren ? <Badge variant="outline">{t("automation.rules.inheritBadge")}</Badge> : null}
                {selectedRule.presetId ? (
                  <Badge variant="outline">{t("automation.rule.presetBadge", { id: selectedRule.presetId })}</Badge>
                ) : null}
                {exceptionBadge(selectedRule, t)}
                <span className="automation-rule-version">{t("automation.rule.version", { version: selectedRule.version })}</span>
              </div>
            </div>
            <div className="automation-rule-actions">
              <Button type="button" variant="ghost" size="sm" onClick={() => setArchiving(selectedRule)}>
                {t("automation.rule.archive")}
              </Button>
              <div className="automation-rule-switch">
                <span>{t("automation.rule.activeLabel")}</span>
                <Switch
                  aria-label={t("automation.rule.activeLabel")}
                  checked={Boolean(effectiveEnabled)}
                  onCheckedChange={checked => toggleRule(selectedRule, checked)}
                />
              </div>
            </div>
          </header>
          {selectedRule.healthState === "tripped" ? (
            <section className="automation-health" data-testid="automation-health" aria-label={t("automation.health.tripped")}>
              <div className="automation-health-head">
                <Badge variant="destructive">{t("automation.health.tripped")}</Badge>
                <span className="automation-health-summary">
                  {t("automation.health.summaryTripped", { n: selectedRule.consecutiveFailures })}
                </span>
                <Button type="button" variant="outline" size="sm" onClick={() => void resetHealth(selectedRule)}>
                  {t("automation.health.reset")}
                </Button>
              </div>
              {failed ? (
                <dl className="automation-health-details">
                  <div>
                    <dt>{t("automation.health.lastFailedRun")}</dt>
                    <dd data-v3-selectable-content="true">{t("automation.health.lastFailedRunId", { runId: failed.runId })}</dd>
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
              id={`automation-rule-tabs-${selectedRule.id}`}
              label={selectedRule.name}
              panelId={`automation-rule-panel-${selectedRule.id}`}
              tabs={[
                ["edit", t("automation.rule.editTab")],
                ["revisions", t("automation.rule.revisionsTab")],
                ["runs", t("automation.rule.runsTab")],
              ]}
              value={tab}
              onChange={setTab}
            />
          </div>
          <div id={`automation-rule-panel-${selectedRule.id}`} role="tabpanel" className="automation-rule-panel">
            {tab === "edit" ? (
              <AutomationRuleEditor
                key={`${selectedRule.id}:${editorReset}`}
                mode={mode}
                folderId={folderId}
                folderName={folderName}
                rule={selectedRule}
                catalog={catalog}
                validateRule={validateRule}
                onSave={handleSave}
                onCancel={() => {
                  setTab("edit");
                  setEditorReset(value => value + 1);
                }}
              />
            ) : tab === "revisions" ? (
              <AutomationRevisionsPanel
                rule={selectedRule}
                request={request}
                onActivate={activateRevision}
              />
            ) : (
              <AutomationRunsPanel rule={selectedRule} request={request} />
            )}
          </div>
        </div>
      );
    }
    return (
      <div className="automation-empty-state" data-testid="automation-empty">
        <h3>{t("automation.rules.emptyTitle")}</h3>
        <p data-v3-selectable-content="true">
          {mode === "folder" ? t("automation.rules.emptyFolder") : t("automation.rules.emptyGlobal")}
        </p>
        {mode === "folder" ? (
          <>
            <p data-v3-selectable-content="true" className="automation-empty-hint">{t("automation.rules.presetHint")}</p>
            <Button type="button" onClick={() => startCreate(THREE_FAILURES_PRESET)}>
              {t("automation.rules.startPreset")}
            </Button>
          </>
        ) : (
          <Button type="button" onClick={() => startCreate()}>
            {t("automation.rules.newRule")}
          </Button>
        )}
      </div>
    );
  };

  return (
    <div
      className="automation-workspace"
      data-testid="automation-workspace"
      data-mode={mode}
      data-detail-open={detailOpen ? "true" : "false"}
    >
      <AutomationKillSwitchBar
        mode={mode}
        folderId={folderId}
        killSwitch={killSwitch}
        pending={killSwitchPending}
        onToggle={(stopped, reason) => void putKillSwitch(stopped, reason)}
      />
      <SettingsListDetailFrame
        testId="automation-list-detail"
        fill
        list={listContent}
      >
        <div className="automation-detail" data-testid="automation-detail">
          {creating !== null || (selectedRule !== null && detailView) ? (
            <button
              type="button"
              className="automation-back"
              data-testid="automation-back"
              onClick={() => {
                setCreating(null);
                setDetailView(false);
              }}
            >
              {t("automation.rules.title")}
            </button>
          ) : null}
          {alertsNode}
          {archiving ? (
            <div className="automation-confirm" data-testid="automation-archive-confirm" role="group" aria-label={t("automation.rule.archiveTitle")}>
              <p className="automation-confirm-title">{t("automation.rule.archiveTitle")}</p>
              <p className="automation-confirm-desc">{t("automation.rule.archiveDescription")}</p>
              <div className="automation-confirm-actions">
                <Button type="button" variant="ghost" onClick={() => setArchiving(null)}>
                  {t("automation.common.cancel")}
                </Button>
                <Button type="button" variant="outline" onClick={() => void confirmArchive()}>
                  {t("automation.rule.archiveConfirm")}
                </Button>
              </div>
            </div>
          ) : null}
          {renderDetailBody()}
          {mode === "folder" && folderId && bindings ? (
            <AutomationBindingsCard
              key={folderId}
              folderId={folderId}
              bindings={bindings}
              request={request}
              onSave={saveBindings}
            />
          ) : null}
        </div>
      </SettingsListDetailFrame>
    </div>
  );
}
