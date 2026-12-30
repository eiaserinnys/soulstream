import { useCallback, useEffect, useRef, useState } from "react";
import {
  ProcessViewApiError,
  type FolderOption,
  type ProcessStageRule,
  type ProcessView,
  type ProcessViewApi,
  type RecurringFacadeItem,
} from "../../lib/process-view-api";
import { processErrorInfo, type ProcessErrorInfo } from "./process-format";

export type ProcessLoadPhase = "loading" | "error" | "forbidden" | "ready";
export type ProcessActionError = { ruleId: string; kind: "reset" | "replay"; error: ProcessErrorInfo };
export type ReplayNotice = { ruleId: string; failedAt: string | null };

function isForbidden(error: unknown): boolean {
  return error instanceof ProcessViewApiError && error.status === 403;
}

export function findProcessRule(view: ProcessView | null, ruleId: string | null): ProcessStageRule | null {
  if (!view || !ruleId) return null;
  for (const stage of view.stages) {
    const found = stage.rules.find(rule => rule.ruleId === ruleId);
    if (found) return found;
  }
  return view.unassignedRules.find(rule => rule.ruleId === ruleId) ?? null;
}

export function useProcessControl(api: ProcessViewApi) {
  const [scope, setScope] = useState<string | null>(null);
  const [phase, setPhase] = useState<ProcessLoadPhase>("loading");
  const [view, setView] = useState<ProcessView | null>(null);
  const [folders, setFolders] = useState<FolderOption[]>([]);
  const [facadeItems, setFacadeItems] = useState<RecurringFacadeItem[]>([]);
  const [eventRepeats, setEventRepeats] = useState<Record<string, boolean>>({});
  const [facadeLoadError, setFacadeLoadError] = useState<ProcessErrorInfo | null>(null);
  const [loadError, setLoadError] = useState<ProcessErrorInfo | null>(null);
  const [selectedRuleId, selectRule] = useState<string | null>(null);
  const [pendingRuleId, setPendingRuleId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ProcessActionError | null>(null);
  const [replayNotice, setReplayNotice] = useState<ReplayNotice | null>(null);
  const [pendingJobs, setPendingJobs] = useState<Record<string, boolean>>({});
  const [facadeErrors, setFacadeErrors] = useState<Record<string, ProcessErrorInfo>>({});
  const [reloadToken, setReloadToken] = useState(0);
  const foldersLoaded = useRef(false);
  const requestId = useRef(0);
  const eventRepeatKeyRef = useRef("");
  const eventRepeatRequestRef = useRef(0);
  const eventRepeatCacheRef = useRef<Record<string, boolean>>({});

  const loadEventRepeats = useCallback((items: RecurringFacadeItem[]) => {
    const eventIds = [...new Set(items.filter(item => item.scheduleKind === "event").map(item => item.jobId))].sort();
    const key = eventIds.join("|");
    if (!key) {
      eventRepeatKeyRef.current = "";
      eventRepeatRequestRef.current += 1;
      setEventRepeats({});
      return;
    }
    if (eventRepeatKeyRef.current === key) return;
    eventRepeatKeyRef.current = key;
    const token = ++eventRepeatRequestRef.current;
    void api.getRecurringJobRepeats().then(result => {
      if (token !== eventRepeatRequestRef.current) return;
      const next = { ...eventRepeatCacheRef.current, ...result };
      eventRepeatCacheRef.current = next;
      setEventRepeats(next);
    }).catch(() => {
      if (token !== eventRepeatRequestRef.current) return;
      eventRepeatKeyRef.current = "";
    });
  }, [api]);

  const load = useCallback(async (nextScope: string | null) => {
    const id = ++requestId.current;
    setPhase("loading");
    setLoadError(null);
    setView(null);
    setFacadeLoadError(null);
    const folderRequest = foldersLoaded.current
      ? Promise.resolve(null)
      : api.listFolders().then(result => {
        foldersLoaded.current = true;
        return result;
      });
    const [viewResult, folderResult, facadeResult] = await Promise.allSettled([
      api.getProcessView(nextScope ?? undefined),
      folderRequest,
      api.getRecurringFacade(nextScope ?? undefined),
    ]);
    if (id !== requestId.current) return;
    if (folderResult.status === "fulfilled" && folderResult.value) setFolders(folderResult.value.folders);
    if (facadeResult.status === "fulfilled") setFacadeItems(facadeResult.value.items);
    else setFacadeLoadError(processErrorInfo(facadeResult.reason));
    if (viewResult.status === "rejected") {
      if (isForbidden(viewResult.reason)) {
        setPhase("forbidden");
        return;
      }
      setLoadError(processErrorInfo(viewResult.reason));
      setPhase("error");
      return;
    }
    setView(viewResult.value);
    setPhase("ready");
    if (facadeResult.status === "fulfilled") loadEventRepeats(facadeResult.value.items);
  }, [api, loadEventRepeats]);

  useEffect(() => {
    void load(scope);
  }, [load, scope, reloadToken]);

  const reload = useCallback(() => setReloadToken(token => token + 1), []);

  const selectScope = useCallback((nextScope: string | null) => {
    selectRule(null);
    setActionError(null);
    setReplayNotice(null);
    setFacadeErrors({});
    eventRepeatKeyRef.current = "";
    eventRepeatRequestRef.current += 1;
    setEventRepeats({});
    setScope(nextScope);
  }, []);

  const refreshView = useCallback(async () => {
    const id = requestId.current;
    const next = await api.getProcessView(scope ?? undefined);
    if (id === requestId.current) setView(next);
  }, [api, scope]);

  const refreshAll = useCallback(async () => {
    const id = requestId.current;
    const [viewResult, facadeResult] = await Promise.allSettled([
      api.getProcessView(scope ?? undefined),
      api.getRecurringFacade(scope ?? undefined),
    ]);
    if (id !== requestId.current) return;
    if (viewResult.status === "fulfilled") {
      setView(viewResult.value);
      setLoadError(null);
      setPhase(current => current === "forbidden" ? current : "ready");
    } else if (isForbidden(viewResult.reason)) {
      setPhase("forbidden");
      return;
    } else {
      setLoadError(processErrorInfo(viewResult.reason));
    }
    if (facadeResult.status === "fulfilled") {
      setFacadeItems(facadeResult.value.items);
      setFacadeLoadError(null);
      loadEventRepeats(facadeResult.value.items);
    } else {
      setFacadeLoadError(processErrorInfo(facadeResult.reason));
    }
  }, [api, scope, loadEventRepeats]);

  const resetHealth = useCallback(async (ruleId: string): Promise<boolean> => {
    setPendingRuleId(ruleId);
    setActionError(null);
    setReplayNotice(null);
    try {
      await api.resetRuleHealth(ruleId);
      await refreshView();
      return true;
    } catch (error) {
      setActionError({ ruleId, kind: "reset", error: processErrorInfo(error) });
      return false;
    } finally {
      setPendingRuleId(current => current === ruleId ? null : current);
    }
  }, [api, refreshView]);

  const replayLastFailure = useCallback(async (ruleId: string, runId: string, failedAt: string | null): Promise<boolean> => {
    setPendingRuleId(ruleId);
    setActionError(null);
    setReplayNotice(null);
    try {
      await api.replayRun(runId);
      await refreshView();
      setReplayNotice({ ruleId, failedAt });
      return true;
    } catch (error) {
      setActionError({ ruleId, kind: "replay", error: processErrorInfo(error) });
      return false;
    } finally {
      setPendingRuleId(current => current === ruleId ? null : current);
    }
  }, [api, refreshView]);

  const retryFacade = useCallback(async () => {
    const id = requestId.current;
    setFacadeLoadError(null);
    try {
      const result = await api.getRecurringFacade(scope ?? undefined);
      if (id === requestId.current) {
        setFacadeItems(result.items);
        loadEventRepeats(result.items);
      }
    } catch (error) {
      if (id === requestId.current) setFacadeLoadError(processErrorInfo(error));
    }
  }, [api, scope, loadEventRepeats]);

  const toggleFacade = useCallback(async (item: RecurringFacadeItem, enabled: boolean) => {
    const previous = item;
    setPendingJobs(current => ({ ...current, [item.jobId]: true }));
    setFacadeErrors(current => {
      const next = { ...current };
      delete next[item.jobId];
      return next;
    });
    setFacadeItems(current => current.map(entry => entry.jobId === item.jobId ? { ...entry, enabled } : entry));
    try {
      const result = await api.setRecurringEnabled(item.jobId, {
        expectedVersion: item.version,
        enabled,
        ownerEmail: item.ownerEmail,
      });
      setFacadeItems(current => current.map(entry => entry.jobId === item.jobId ? result.item : entry));
    } catch (error) {
      setFacadeItems(current => current.map(entry => entry.jobId === item.jobId ? previous : entry));
      setFacadeErrors(current => ({ ...current, [item.jobId]: processErrorInfo(error) }));
    } finally {
      setPendingJobs(current => {
        const next = { ...current };
        delete next[item.jobId];
        return next;
      });
    }
  }, [api]);

  return {
    scope,
    selectScope,
    phase,
    view,
    folders,
    loadError,
    reload,
    refreshAll,
    selectedRuleId,
    selectRule,
    selectedRule: findProcessRule(view, selectedRuleId),
    pendingRuleId,
    actionError,
    replayNotice,
    resetHealth,
    replayLastFailure,
    facadeItems,
    eventRepeats,
    facadeLoadError,
    facadeErrors,
    pendingJobs,
    retryFacade,
    toggleFacade,
  };
}
