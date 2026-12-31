import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AutomationApiError,
  automationErrorDetail,
  createAutomationApi,
  type AutomationCatalog,
  type AutomationRule,
  type CreateRuleInput,
  type FolderBindings,
  type FolderBindingsPatch,
  type KillSwitchPatch,
  type KillSwitchView,
  type RuleDefinition,
  type UpdateRuleInput,
} from "../../lib/automation-api";

export type AutomationMode = "global" | "folder";

export type AutomationAlert = {
  id: number;
  key: string;
  detail?: string;
  tone: "error" | "info";
};

export function useAutomationSettings({
  mode,
  folderId,
  request,
}: {
  mode: AutomationMode;
  folderId?: string;
  request?: typeof fetch;
}) {
  const api = useMemo(() => createAutomationApi(request ?? fetch), [request]);
  const [phase, setPhase] = useState<"loading" | "error" | "ready">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<AutomationCatalog | null>(null);
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [killSwitch, setKillSwitch] = useState<KillSwitchView | null>(null);
  const [bindings, setBindings] = useState<FolderBindings | null>(null);
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [killSwitchPending, setKillSwitchPending] = useState(false);
  const [alerts, setAlerts] = useState<AutomationAlert[]>([]);

  const rulesRef = useRef<AutomationRule[]>([]);
  const desiredRef = useRef<Map<string, boolean>>(new Map());
  const queueRef = useRef<Map<string, Promise<void>>>(new Map());
  const loadSeq = useRef(0);
  const rulesReloadSeq = useRef(0);
  const killReloadSeq = useRef(0);
  const bindingsReloadSeq = useRef(0);
  const alertSeq = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const pushAlert = useCallback((key: string, detail?: string, tone: AutomationAlert["tone"] = "error") => {
    alertSeq.current += 1;
    const id = alertSeq.current;
    setAlerts(current => [...current, { id, key, detail, tone }]);
  }, []);

  const dismissAlert = useCallback((id: number) => {
    setAlerts(current => current.filter(alert => alert.id !== id));
  }, []);

  const updateRuleInState = useCallback((saved: AutomationRule) => {
    rulesRef.current = rulesRef.current.map(rule => rule.id === saved.id ? saved : rule);
    setRules(current => current.map(rule => rule.id === saved.id ? saved : rule));
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    rulesReloadSeq.current += 1;
    killReloadSeq.current += 1;
    bindingsReloadSeq.current += 1;
    setPhase("loading");
    setLoadError(null);
    const scopedFolderId = mode === "folder" ? folderId : undefined;
    try {
      const [nextCatalog, nextRules, nextKill, nextBindings] = await Promise.all([
        api.getCatalog(),
        api.listRules(scopedFolderId ? { folderId: scopedFolderId } : {}),
        api.getKillSwitch(scopedFolderId),
        scopedFolderId ? api.getBindings(scopedFolderId) : Promise.resolve(null),
      ]);
      if (!mounted.current || seq !== loadSeq.current) return;
      setCatalog(nextCatalog);
      rulesRef.current = nextRules.rules;
      setRules(nextRules.rules);
      setKillSwitch(nextKill);
      if (scopedFolderId) setBindings(nextBindings);
      setPhase("ready");
    } catch (error) {
      if (!mounted.current || seq !== loadSeq.current) return;
      setPhase("error");
      setLoadError(automationErrorDetail(error));
    }
  }, [api, mode, folderId]);

  useEffect(() => {
    void load();
  }, [load]);

  const reloadRules = useCallback(async () => {
    const seq = ++rulesReloadSeq.current;
    const scopedFolderId = mode === "folder" ? folderId : undefined;
    try {
      const result = await api.listRules(scopedFolderId ? { folderId: scopedFolderId } : {});
      if (!mounted.current || seq !== rulesReloadSeq.current) return;
      rulesRef.current = result.rules;
      setRules(result.rules);
    } catch {
      // The original failure is already announced; the next explicit reload retries this read.
    }
  }, [api, mode, folderId]);

  const reloadKillSwitch = useCallback(async () => {
    const seq = ++killReloadSeq.current;
    const scopedFolderId = mode === "folder" ? folderId : undefined;
    try {
      const next = await api.getKillSwitch(scopedFolderId);
      if (!mounted.current || seq !== killReloadSeq.current) return;
      setKillSwitch(next);
    } catch {
      // The original failure is already announced.
    }
  }, [api, mode, folderId]);

  const reloadBindings = useCallback(async () => {
    if (mode !== "folder" || !folderId) return;
    const seq = ++bindingsReloadSeq.current;
    try {
      const next = await api.getBindings(folderId);
      if (!mounted.current || seq !== bindingsReloadSeq.current) return;
      setBindings(next);
    } catch {
      // The original failure is already announced.
    }
  }, [api, mode, folderId]);

  const clearPending = useCallback((ruleId: string, desired?: boolean) => {
    if (desired !== undefined && desiredRef.current.get(ruleId) !== desired) return;
    desiredRef.current.delete(ruleId);
    setPending(current => {
      if (!(ruleId in current)) return current;
      const next = { ...current };
      delete next[ruleId];
      return next;
    });
  }, []);

  const toggleRule = useCallback((rule: AutomationRule, enabled: boolean) => {
    desiredRef.current.set(rule.id, enabled);
    setPending(current => ({ ...current, [rule.id]: enabled }));
    const previous = queueRef.current.get(rule.id) ?? Promise.resolve();
    const next = previous.then(async () => {
      const desired = desiredRef.current.get(rule.id);
      if (desired === undefined) return;
      const currentRule = rulesRef.current.find(item => item.id === rule.id);
      if (!currentRule) return clearPending(rule.id, desired);
      if (currentRule.enabled === desired) return clearPending(rule.id, desired);
      try {
        const result = await api.setRuleState(rule.id, { expectedVersion: currentRule.version, enabled: desired });
        if (!mounted.current) return;
        updateRuleInState(result.rule);
        clearPending(rule.id, desired);
        void reloadKillSwitch();
      } catch (error) {
        if (!mounted.current) return;
        clearPending(rule.id, desired);
        pushAlert("automation.errors.ruleToggle", automationErrorDetail(error));
        if (error instanceof AutomationApiError && error.status === 409) await Promise.all([reloadRules(), reloadKillSwitch()]);
        else if (error instanceof AutomationApiError && error.status === 404) await Promise.all([reloadRules(), reloadKillSwitch()]);
      }
    });
    queueRef.current.set(rule.id, next.catch(() => undefined));
  }, [api, clearPending, pushAlert, reloadKillSwitch, reloadRules, updateRuleInState]);

  const resetHealth = useCallback(async (rule: AutomationRule) => {
    try {
      const result = await api.setRuleState(rule.id, { expectedVersion: rule.version, resetHealth: true });
      if (!mounted.current) return;
      updateRuleInState(result.rule);
    } catch (error) {
      if (!mounted.current) return;
      pushAlert("automation.errors.ruleReset", automationErrorDetail(error));
      if (error instanceof AutomationApiError && error.status === 409) await reloadRules();
    }
  }, [api, pushAlert, reloadRules, updateRuleInState]);

  const createRule = useCallback(async (input: CreateRuleInput) => {
    const result = await api.createRule(input);
    rulesRef.current = [result.rule, ...rulesRef.current];
    setRules(current => [result.rule, ...current.filter(rule => rule.id !== result.rule.id)]);
    void reloadKillSwitch();
    return result.rule;
  }, [api, reloadKillSwitch]);

  const updateRule = useCallback(async (ruleId: string, input: UpdateRuleInput) => {
    try {
      const result = await api.updateRule(ruleId, input);
      updateRuleInState(result.rule);
      void reloadKillSwitch();
      return result.rule;
    } catch (error) {
      if (error instanceof AutomationApiError && error.status === 409) {
        await Promise.all([reloadRules(), reloadKillSwitch()]);
        pushAlert("automation.errors.conflict");
      }
      throw error;
    }
  }, [api, pushAlert, reloadKillSwitch, reloadRules, updateRuleInState]);

  const archiveRule = useCallback(async (rule: AutomationRule) => {
    try {
      await api.deleteRule(rule.id, rule.version);
      rulesRef.current = rulesRef.current.filter(item => item.id !== rule.id);
      setRules(current => current.filter(item => item.id !== rule.id));
      void reloadKillSwitch();
    } catch (error) {
      pushAlert("automation.errors.ruleArchive", automationErrorDetail(error));
      if (error instanceof AutomationApiError && error.status === 409) await Promise.all([reloadRules(), reloadKillSwitch()]);
      throw error;
    }
  }, [api, pushAlert, reloadKillSwitch, reloadRules]);

  const activateRevision = useCallback(async (ruleId: string, revisionId: string, expectedVersion: number) => {
    try {
      const result = await api.activateRevision(ruleId, revisionId, expectedVersion);
      updateRuleInState(result.rule);
      void reloadKillSwitch();
      return result.rule;
    } catch (error) {
      if (error instanceof AutomationApiError && error.status === 409) await Promise.all([reloadRules(), reloadKillSwitch()]);
      throw error;
    }
  }, [api, reloadKillSwitch, reloadRules, updateRuleInState]);

  const putKillSwitch = useCallback(async (stopped: boolean, reason?: string) => {
    if (!killSwitch) return;
    setKillSwitchPending(true);
    try {
      const patch: KillSwitchPatch = {
        expectedVersion: killSwitch.version,
        stopped,
        ...(mode === "folder" && folderId ? { folderId } : {}),
        ...(reason?.trim() ? { reason: reason.trim() } : {}),
      };
      const result = await api.putKillSwitch(patch);
      if (!mounted.current) return;
      killReloadSeq.current += 1;
      setKillSwitch(result);
    } catch (error) {
      if (!mounted.current) return;
      pushAlert("automation.errors.killSwitch", automationErrorDetail(error));
      if (error instanceof AutomationApiError && error.status === 409) {
        try {
          const scopedFolderId = mode === "folder" ? folderId : undefined;
          killReloadSeq.current += 1;
          setKillSwitch(await api.getKillSwitch(scopedFolderId));
        } catch {
          // The conflict notice already points at the reload failure through the pending state.
        }
      }
    } finally {
      if (mounted.current) setKillSwitchPending(false);
    }
  }, [api, folderId, killSwitch, mode, pushAlert]);

  const applyRule = useCallback((saved: AutomationRule) => {
    updateRuleInState(saved);
    void reloadKillSwitch();
  }, [reloadKillSwitch, updateRuleInState]);

  const validateRule = useCallback((definition: RuleDefinition) => api.validateRule(definition), [api]);

  const saveBindings = useCallback(async (patch: FolderBindingsPatch) => {
    if (!folderId) return null;
    try {
      const result = await api.putBindings(folderId, patch);
      if (mounted.current) setBindings(result);
      return result;
    } catch (error) {
      if (error instanceof AutomationApiError && error.status === 409) await reloadBindings();
      throw error;
    }
  }, [api, folderId, reloadBindings]);

  return {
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
    reload: load,
    reloadRules,
    reloadBindings,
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
  };
}
