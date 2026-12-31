import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LiquidGlassProvider, initTheme } from "@seosoyoung/soul-ui";
import { navigateDashboard } from "../dashboard-navigation";
import { ChoiceSelect } from "../components/automation/automation-controls";
import { ProcessDetailPanel } from "../components/process/ProcessDetailPanel";
import { ProcessFlow, ProcessRuleButton } from "../components/process/ProcessFlow";
import { ProcessRecurringFacade } from "../components/process/ProcessRecurringFacade";
import { ProcessEmptyState, ProcessErrorState, ProcessForbiddenState, ProcessLoadingState } from "../components/process/ProcessStates";
import { collectProblemRules } from "../components/process/process-labels";
import { useAffectedCardSummaries } from "../components/process/useAffectedCardSummaries";
import { useProcessControl } from "../components/process/useProcessControl";
import { createProcessViewApi, type ProcessViewApi } from "../lib/process-view-api";
import { V3GlobalToolbar } from "./V3GlobalToolbar";
import { useIndexDesignAttributes } from "./v3-dashboard-styles";
import "./v3-dashboard-styles";
import "../components/automation/automation.css";
import "../components/automation/automation-detail.css";
import "../components/process/process-control.css";
import "../components/process/process-detail.css";
import "../components/process/process-facade.css";

const ConfigModal = lazy(() => import("../components/ConfigModal").then(mod => ({ default: mod.ConfigModal })));
const GLOBAL_SCOPE_VALUE = "__global__";

function isNarrowLayout(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 1100px)").matches;
}

export function ProcessControlView({ api }: { api?: ProcessViewApi } = {}) {
  return (
    <LiquidGlassProvider renderDefaultCanvas={false}>
      <ProcessControlContent api={api} />
    </LiquidGlassProvider>
  );
}

function ProcessControlContent({ api: injected }: { api?: ProcessViewApi }) {
  const { t } = useTranslation();
  const api = useMemo(() => injected ?? createProcessViewApi(), [injected]);
  useIndexDesignAttributes();
  useEffect(() => { initTheme(); }, []);
  const state = useProcessControl(api);
  const cardSummaries = useAffectedCardSummaries(api.getCardSummary);
  const [configOpen, setConfigOpen] = useState(false);
  const [revealNonce, setRevealNonce] = useState(0);
  const mainRef = useRef<HTMLElement>(null);
  const revealRef = useRef(false);
  const ruleTriggerRef = useRef<HTMLElement | null>(null);
  const settingsOpenerRef = useRef<HTMLElement | null>(null);
  const savedScrollRef = useRef<number | null>(null);
  const configOpenRef = useRef(false);

  useEffect(() => {
    if (!revealRef.current) return;
    revealRef.current = false;
    const detail = mainRef.current?.querySelector<HTMLElement>('[data-testid="process-detail"]');
    detail?.scrollIntoView?.({ block: "start" });
  }, [revealNonce]);

  const selectRuleAndReveal = (ruleId: string, trigger?: HTMLElement) => {
    ruleTriggerRef.current = trigger ?? null;
    state.selectRule(ruleId);
    if (isNarrowLayout()) {
      revealRef.current = true;
      setRevealNonce(nonce => nonce + 1);
    }
  };

  const returnToRule = () => {
    const main = mainRef.current;
    if (!main) return;
    let target = ruleTriggerRef.current;
    if (!target || !target.isConnected) {
      target = state.selectedRuleId
        ? [...main.querySelectorAll<HTMLElement>("[data-rule-id]")].find(el => el.getAttribute("data-rule-id") === state.selectedRuleId) ?? null
        : null;
    }
    target?.scrollIntoView?.({ block: "center" });
    target?.focus({ preventScroll: true });
  };

  const openSettings = () => {
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      settingsOpenerRef.current = document.activeElement;
    }
    savedScrollRef.current = mainRef.current?.scrollTop ?? null;
    configOpenRef.current = true;
    setConfigOpen(true);
  };

  const handleConfigOpenChange = (open: boolean) => {
    if (open) {
      configOpenRef.current = true;
      setConfigOpen(true);
      return;
    }
    if (!configOpenRef.current) return;
    configOpenRef.current = false;
    setConfigOpen(false);
    const opener = settingsOpenerRef.current;
    const scrollTop = savedScrollRef.current;
    window.setTimeout(() => {
      if (mainRef.current && scrollTop !== null) mainRef.current.scrollTop = scrollTop;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    }, 0);
    void state.refreshAll().then(() => {
      if (mainRef.current && scrollTop !== null) mainRef.current.scrollTop = scrollTop;
    });
  };

  useEffect(() => {
    if (state.phase !== "ready") ruleTriggerRef.current = null;
  }, [state.phase]);

  const view = state.view;
  const scopeOptions = useMemo(() => [
    { value: GLOBAL_SCOPE_VALUE, label: t("automation.processControl.scopeGlobal") },
    ...state.folders.map(folder => ({ value: folder.id, label: folder.name })),
  ], [state.folders, t]);
  const problemRules = view ? collectProblemRules(view) : [];
  const hasRules = Boolean(view && (
    view.summary.totalRules > 0
    || view.stages.some(stage => stage.rules.length > 0)
    || view.unassignedRules.length > 0
  ));
  const summary = view?.summary;
  const metaText = summary
    ? t("automation.processControl.meta", {
      total: summary.totalRules,
      guard: summary.guardRules,
      automation: summary.automationRules,
      healthy: summary.healthyRules,
      unhealthy: summary.unhealthyRules,
      tripped: summary.trippedRules,
      affected: summary.affectedCardCount,
    })
    : null;
  const killActive = view?.killSwitch.active === true;
  const selectScope = (value: string) => {
    ruleTriggerRef.current = null;
    state.selectScope(value === GLOBAL_SCOPE_VALUE ? null : value);
  };

  return (
    <div className="v3-shell process-control" data-testid="process-control-view">
      <V3GlobalToolbar
        variant="minimal"
        appearance="bare"
        agentName={t("automation.processControl.title")}
        onOpenHome={() => navigateDashboard("/")}
        onOpenConfig={openSettings}
      />
      <main ref={mainRef} className="process-control-main" data-testid="process-control-main">
        <header className="process-control-head">
          <div className="process-control-head-row">
            <h1 className="process-control-title">{t("automation.processControl.title")}</h1>
            <ChoiceSelect
              label={t("automation.processControl.scopeLabel")}
              value={state.scope ?? GLOBAL_SCOPE_VALUE}
              options={scopeOptions}
              onChange={selectScope}
              className="process-scope-select"
            />
          </div>
          {state.phase === "ready" && metaText ? (
            <p className="process-control-meta" data-testid="process-summary-meta">{metaText}</p>
          ) : null}
        </header>
        {state.phase === "ready" && view?.killSwitch.active ? (
          <section className="process-kill-banner" data-testid="process-kill-banner" aria-label={t("automation.processControl.killSwitch.activeTitle")}>
            <div className="process-kill-copy">
              <p className="process-kill-title">{t("automation.processControl.killSwitch.activeTitle")}</p>
              <p className="process-kill-summary">
                {t("automation.processControl.killSwitch.activeSummary", {
                  guardProtected: view.killSwitch.guardProtectedCount,
                  automationPaused: view.killSwitch.automationPausedCount,
                })}
              </p>
            </div>
          </section>
        ) : null}
        {state.phase === "loading" ? <ProcessLoadingState /> : null}
        {state.phase === "error" ? <ProcessErrorState detail={state.loadError} onRetry={state.reload} /> : null}
        {state.phase === "forbidden" ? <ProcessForbiddenState onBackHome={() => navigateDashboard("/")} /> : null}
        {state.phase === "ready" && view ? (
          !hasRules ? (
            <>
              <ProcessEmptyState onOpenSettings={openSettings} />
              <ProcessRecurringFacade
                items={state.facadeItems}
                eventRepeats={state.eventRepeats}
                loadError={state.facadeLoadError}
                pendingJobs={state.pendingJobs}
                errors={state.facadeErrors}
                onRetry={() => { void state.retryFacade(); }}
                onToggle={(item, enabled) => { void state.toggleFacade(item, enabled); }}
              />
            </>
          ) : (
            <>
              {view.stages.length > 0 ? (
                <section className="process-section" aria-labelledby="process-flow-title">
                  <h2 id="process-flow-title" className="process-section-title">{t("automation.processControl.flow.title")}</h2>
                  <ProcessFlow
                    stages={view.stages}
                    killSwitchActive={killActive}
                    selectedRuleId={state.selectedRuleId}
                    onSelectRule={selectRuleAndReveal}
                  />
                </section>
              ) : null}
              <div className="process-columns">
                <div className="process-column-main">
                  <section className="process-section process-problems" data-testid="process-problems" aria-labelledby="process-problems-title">
                    <h2 id="process-problems-title" className="process-section-title">{t("automation.processControl.problems.title")}</h2>
                    {problemRules.length > 0 ? (
                      <ul className="process-rule-list">
                        {problemRules.map(rule => (
                          <li key={rule.ruleId} data-problem-rule-id={rule.ruleId}>
                            <ProcessRuleButton
                              rule={rule}
                              killSwitchActive={killActive}
                              selected={state.selectedRuleId === rule.ruleId}
                              onSelect={trigger => selectRuleAndReveal(rule.ruleId, trigger)}
                              testId={`process-problem-${rule.ruleId}`}
                            />
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="process-muted">{t("automation.processControl.problems.empty")}</p>
                    )}
                  </section>
                  <section className="process-section process-unassigned" data-testid="process-unassigned" aria-labelledby="process-unassigned-title">
                    <h2 id="process-unassigned-title" className="process-section-title">{t("automation.processControl.unassigned.title")}</h2>
                    {view.unassignedRules.length > 0 ? (
                      <ul className="process-rule-list">
                        {view.unassignedRules.map(rule => (
                          <li key={rule.ruleId}>
                            <ProcessRuleButton
                              rule={rule}
                              killSwitchActive={killActive}
                              selected={state.selectedRuleId === rule.ruleId}
                              onSelect={trigger => selectRuleAndReveal(rule.ruleId, trigger)}
                              testId={`process-unassigned-rule-${rule.ruleId}`}
                            />
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="process-muted">{t("automation.processControl.unassigned.empty")}</p>
                    )}
                  </section>
                </div>
                <ProcessDetailPanel
                  rule={state.selectedRule}
                  killSwitchActive={killActive}
                  pending={Boolean(state.selectedRule && state.pendingRuleId === state.selectedRule.ruleId)}
                  actionError={state.actionError}
                  replayNotice={state.replayNotice}
                  cardLookups={cardSummaries.lookups}
                  onLoadCardSummaries={cardSummaries.load}
                  onReset={state.resetHealth}
                  onReplay={state.replayLastFailure}
                  onEdit={openSettings}
                  onGoPas={() => navigateDashboard("/persistent")}
                  onBack={returnToRule}
                />
              </div>
              <ProcessRecurringFacade
                items={state.facadeItems}
                eventRepeats={state.eventRepeats}
                loadError={state.facadeLoadError}
                pendingJobs={state.pendingJobs}
                errors={state.facadeErrors}
                onRetry={() => { void state.retryFacade(); }}
                onToggle={(item, enabled) => { void state.toggleFacade(item, enabled); }}
              />
            </>
          )
        ) : null}
        {configOpen ? (
          <Suspense fallback={null}>
            <ConfigModal open onOpenChange={handleConfigOpenChange} initialTab="automation" />
          </Suspense>
        ) : null}
      </main>
    </div>
  );
}
