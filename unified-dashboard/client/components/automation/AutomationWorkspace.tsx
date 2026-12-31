import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { ArrowLeft } from "lucide-react";
import { SettingsListDetailFrame } from "../config/SettingsListDetail";
import { useLeaveGuard } from "../config/settings-draft";
import {
  THREE_FAILURES_PRESET,
  type AutomationRule,
  type CreateRuleInput,
  type UpdateRuleInput,
} from "../../lib/automation-api";
import { AutomationBindingsCard } from "./AutomationBindingsCard";
import { AutomationEmpty } from "./AutomationEmpty";
import { AutomationKillSwitchBar } from "./AutomationKillSwitchBar";
import { AutomationList, type RuleFilter } from "./AutomationList";
import { AutomationLoading } from "./AutomationLoading";
import { AutomationRuleDetail, type RulePanelTab } from "./AutomationRuleDetail";
import { AutomationRuleEditor } from "./AutomationRuleEditor";
import { useAutomationSettings, type AutomationMode } from "./useAutomationSettings";
import "./automation.css";
import "./automation-detail.css";
import "./automation-p2.css";
import "./automation-panels.css";
import "./automation-rows.css";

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
    applyRule,
    putKillSwitch,
    validateRule,
    saveBindings,
  } = settings;
  const leave = useLeaveGuard();
  const rootRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const archivePanelRef = useRef<HTMLDivElement>(null);
  const scrollByRuleRef = useRef<Map<string, number>>(new Map());
  const focusRuleBackRef = useRef<string | null>(null);
  const pendingFocusRef = useRef<string | null>(null);
  const narrowRef = useRef(false);
  const [narrow, setNarrow] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ presetId?: string } | null>(null);
  const [createSeq, setCreateSeq] = useState(0);
  const [tab, setTab] = useState<RulePanelTab>("edit");
  const [detailView, setDetailView] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<RuleFilter>("all");
  const [bindingDraft, setBindingDraft] = useState<{ folderId: string; value: string } | null>(null);
  const [archiving, setArchiving] = useState<AutomationRule | null>(null);
  const [focusTicket, setFocusTicket] = useState(0);

  const requestFocus = (selector: string) => {
    pendingFocusRef.current = selector;
    setFocusTicket(value => value + 1);
  };

  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      if (width <= 0) return;
      const next = width < 640;
      narrowRef.current = next;
      setNarrow(current => current === next ? current : next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (phase !== "ready") return;
    if (selectedId && rules.some(rule => rule.id === selectedId)) return;
    const first = rules[0]?.id ?? null;
    setSelectedId(first);
    setDetailView(!narrowRef.current);
  }, [phase, rules, selectedId]);

  useEffect(() => {
    const selector = pendingFocusRef.current;
    if (!selector || !rootRef.current) return;
    const target = rootRef.current.querySelector<HTMLElement>(selector);
    if (!target) return;
    target.focus();
    pendingFocusRef.current = null;
  }, [focusTicket, rules, archiving, creating, selectedId, detailView, phase, tab]);

  useEffect(() => {
    if (!archiving) return;
    archivePanelRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [archiving]);

  const selectedRule = useMemo(
    () => rules.find(rule => rule.id === selectedId) ?? null,
    [rules, selectedId],
  );

  const killStopped = useMemo(() => {
    if (!killSwitch) return false;
    if (mode === "folder" && folderId) {
      return killSwitch.global === true
        || (killSwitch.folderEntries?.[folderId]?.stopped ?? killSwitch.stopped ?? false);
    }
    return killSwitch.global === true;
  }, [killSwitch, mode, folderId]);

  const visibleRules = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rules.filter(rule => {
      const matchesSearch = !query
        || rule.name.toLowerCase().includes(query)
        || rule.description.toLowerCase().includes(query);
      if (!matchesSearch) return false;
      const effectiveEnabled = rule.id in pending ? pending[rule.id] : rule.enabled;
      switch (filter) {
        case "guard":
          return (rule.plane ?? "automation") === "guard";
        case "automation":
          return (rule.plane ?? "automation") === "automation";
        case "enabled":
          return effectiveEnabled;
        case "disabled":
          return !effectiveEnabled;
        case "pending":
          return (rule.pendingProposalCount ?? 0) > 0 || rule.latestProposal?.status === "proposed";
        default:
          return true;
      }
    });
  }, [rules, search, filter, pending]);

  const currentDetailKey = creating ? `create:${creating.presetId ?? "blank"}:${createSeq}` : selectedRule?.id ?? null;

  const rememberScroll = () => {
    if (tab !== "edit" || !currentDetailKey) return;
    const element = detailRef.current;
    if (element) scrollByRuleRef.current.set(currentDetailKey, element.scrollTop);
  };

  useLayoutEffect(() => {
    if (!detailView) return;
    const element = detailRef.current;
    if (!element) return;
    if (tab === "edit") {
      element.scrollTop = currentDetailKey ? scrollByRuleRef.current.get(currentDetailKey) ?? 0 : 0;
    } else {
      element.scrollTop = 0;
    }
  }, [tab, detailView, currentDetailKey]);

  const changeTab = (next: RulePanelTab) => {
    if (next === tab) return;
    rememberScroll();
    setTab(next);
  };

  const commitSelect = (ruleId: string) => {
    setArchiving(null);
    rememberScroll();
    setSelectedId(ruleId);
    setCreating(null);
    setTab("edit");
    setDetailView(true);
    focusRuleBackRef.current = ruleId;
  };

  const selectRule = (ruleId: string) => {
    if (creating === null && selectedId === ruleId) {
      setDetailView(true);
      focusRuleBackRef.current = ruleId;
      return;
    }
    const target = rules.find(rule => rule.id === ruleId);
    leave(target?.name ?? t("automation.rules.title"), () => commitSelect(ruleId));
  };

  const startCreate = (presetId?: string) => {
    const proceed = () => {
      setArchiving(null);
      rememberScroll();
      focusRuleBackRef.current = selectedId;
      setCreateSeq(value => value + 1);
      setCreating(presetId ? { presetId } : {});
      setTab("edit");
      setDetailView(true);
    };
    leave(t("automation.rules.newRule"), proceed);
  };

  const cancelCreate = () => {
    setCreating(null);
    setTab("edit");
    setDetailView(!narrowRef.current);
  };

  const handleBack = () => {
    const targetId = focusRuleBackRef.current ?? selectedId;
    const proceed = () => {
      setArchiving(null);
      rememberScroll();
      setCreating(null);
      setTab("edit");
      setDetailView(false);
      const selector = targetId
        ? `[data-rule-id="${targetId}"] [data-settings-list-row]`
        : '[data-testid="automation-list-new-rule"]';
      requestFocus(selector);
    };
    leave(t("automation.rules.title"), proceed);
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
      focusRuleBackRef.current = created.id;
      return created;
    }
    return updateRule(payload.ruleId, payload.input);
  };

  const cancelArchive = () => {
    setArchiving(null);
    requestFocus('[data-testid="automation-archive-button"] button');
  };

  const confirmArchive = async () => {
    if (!archiving) return;
    const target = archiving;
    const visibleIndex = visibleRules.findIndex(rule => rule.id === target.id);
    const candidates = visibleIndex >= 0 ? visibleRules : rules;
    const index = candidates.findIndex(rule => rule.id === target.id);
    const nextRule = index >= 0
      ? candidates[index + 1] ?? candidates[index - 1] ?? null
      : rules.find(rule => rule.id !== target.id) ?? null;
    const nextSelector = nextRule
      ? `[data-rule-id="${nextRule.id}"] [data-settings-list-row]`
      : '[data-testid="automation-list-new-rule"]';
    setArchiving(null);
    try {
      await archiveRule(target);
      if (selectedId === target.id) setSelectedId(null);
      if (narrowRef.current) setDetailView(false);
      requestFocus(nextSelector);
    } catch {
      requestFocus('[data-testid="automation-archive-button"] button');
    }
  };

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

  const hasRules = rules.length > 0;
  const detailOpen = creating !== null
    || (selectedRule !== null && detailView)
    || (!hasRules && detailView);
  const showBack = creating !== null || (selectedRule !== null && detailView);

  if (phase === "loading") {
    return (
      <div
        ref={rootRef}
        className="automation-workspace"
        data-testid="automation-workspace"
        data-mode={mode}
        data-detail-open={narrow ? "false" : "true"}
      >
        <AutomationLoading mode={mode} detailOpen={!narrow} />
      </div>
    );
  }

  if (phase === "error" || !catalog || !killSwitch) {
    return (
      <div
        ref={rootRef}
        className="automation-workspace"
        data-testid="automation-workspace"
        data-mode={mode}
        data-detail-open={narrow ? "false" : "true"}
      >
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
    if (creating) {
      return (
        <AutomationRuleEditor
          key={`create:${creating.presetId ?? "blank"}:${createSeq}`}
          mode={mode}
          folderId={folderId}
          folderName={folderName}
          rule={null}
          presetId={creating.presetId}
          catalog={catalog}
          validateRule={validateRule}
          onSave={handleSave}
          onCancel={cancelCreate}
        />
      );
    }
    if (selectedRule) {
      const effectiveEnabled = selectedRule.id in pending ? pending[selectedRule.id] : selectedRule.enabled;
      return (
        <AutomationRuleDetail
          key={selectedRule.id}
          mode={mode}
          folderId={folderId}
          folderName={folderName}
          rule={selectedRule}
          catalog={catalog}
          effectiveEnabled={effectiveEnabled}
          tab={tab}
          onTab={changeTab}
          onToggle={checked => void toggleRule(selectedRule, checked)}
          onResetHealth={() => void resetHealth(selectedRule)}
          onArchive={() => setArchiving(selectedRule)}
          onSave={handleSave}
          validateRule={validateRule}
          activateRevision={activateRevision}
          applyRule={applyRule}
          stopped={killStopped}
          request={request}
        />
      );
    }
    if (detailOpen) {
      return (
        <AutomationEmpty
          mode={mode}
          onStartPreset={() => startCreate(THREE_FAILURES_PRESET)}
          onStartBlank={() => startCreate()}
        />
      );
    }
    return null;
  };

  return (
    <div
      ref={rootRef}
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
      {alertsNode}
      <SettingsListDetailFrame
        testId="automation-list-detail"
        fill
        detailOpen={detailOpen}
        list={(
          <AutomationList
            mode={mode}
            rules={rules}
            visibleRules={visibleRules}
            pending={pending}
            search={search}
            onSearch={setSearch}
            filter={filter}
            onFilter={setFilter}
            stopped={killStopped}
            selectedId={selectedId}
            creating={creating}
            onSelect={selectRule}
            onNewRule={() => startCreate()}
            onStartPreset={() => startCreate(THREE_FAILURES_PRESET)}
            detailOpen={detailOpen}
          />
        )}
      >
        <div className="automation-detail" data-testid="automation-detail" ref={detailRef}>
          {showBack ? (
            <button
              type="button"
              className="automation-back"
              data-testid="automation-back"
              onClick={handleBack}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              {t("automation.rules.title")}
            </button>
          ) : null}
          {archiving ? (
            <div ref={archivePanelRef} className="automation-confirm" data-testid="automation-archive-confirm" role="group" aria-label={t("automation.rule.archiveTitle")}>
              <p className="automation-confirm-title">{t("automation.rule.archiveTitle")}</p>
              <p className="automation-confirm-desc">{t("automation.rule.archiveDescription", { name: archiving.name })}</p>
              <div className="automation-confirm-actions">
                <Button type="button" variant="ghost" onClick={cancelArchive}>
                  {t("automation.common.cancel")}
                </Button>
                <Button type="button" variant="outline" onClick={() => void confirmArchive()}>
                  {t("automation.rule.archiveConfirm")}
                </Button>
              </div>
            </div>
          ) : null}
          {renderDetailBody()}
        </div>
      </SettingsListDetailFrame>
      {mode === "folder" && folderId && bindings && (!detailOpen || !narrow) ? (
        <AutomationBindingsCard
          key={folderId}
          folderId={folderId}
          bindings={bindings}
          request={request}
          draft={bindingDraft?.folderId === folderId ? bindingDraft.value : undefined}
          onDraft={value => setBindingDraft(value === undefined ? null : { folderId, value })}
          onSave={saveBindings}
        />
      ) : null}
    </div>
  );
}
