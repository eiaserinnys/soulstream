import { act } from "react";
import { expect, vi } from "vitest";
import { ProcessViewApiError } from "../../../lib/process-view-api";
import type {
  FolderList,
  ProcessCardSummary,
  ProcessStageRule,
  ProcessStageView,
  ProcessView,
  ProcessViewApi,
  RecurringFacadeItem,
} from "../../../lib/process-view-api";

export const GLOBAL_SCOPE = "__global__";

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function makeRule(overrides: Partial<ProcessStageRule> = {}): ProcessStageRule {
  return {
    ruleId: "rule-1",
    name: "기본 규칙",
    plane: "automation",
    enabled: true,
    healthState: "healthy",
    consecutiveFailures: 0,
    lastError: null,
    lastErrorAt: null,
    lastFailedRunId: null,
    trippedAt: null,
    processStage: null,
    protectedUnderKillSwitch: false,
    pausedUnderKillSwitch: false,
    pendingProposalCount: 0,
    affectedCards: [],
    ...overrides,
  };
}

export function makeStage(overrides: Partial<ProcessStageView> = {}): ProcessStageView {
  return {
    id: "stage-1",
    label: "단계 하나",
    lane: "automation",
    description: "단계 설명",
    gateNote: null,
    order: 0,
    health: "healthy",
    rules: [],
    ...overrides,
  };
}

export function makeView(overrides: Partial<ProcessView> = {}): ProcessView {
  return {
    folderId: null,
    generatedAt: "2026-12-30T00:00:00Z",
    killSwitch: { global: false, folderStopped: false, active: false, guardProtectedCount: 0, automationPausedCount: 0 },
    summary: {
      totalRules: 0,
      guardRules: 0,
      automationRules: 0,
      healthyRules: 0,
      unhealthyRules: 0,
      trippedRules: 0,
      pendingProposals: 0,
      affectedCardCount: 0,
    },
    stages: [],
    unassignedRules: [],
    ...overrides,
  };
}

export function makeFacadeItem(overrides: Partial<RecurringFacadeItem> = {}): RecurringFacadeItem {
  return {
    jobId: "job-1",
    title: "정리 작업",
    folderId: null,
    scheduleKind: "cron",
    scheduleSummary: "0 9 * * * (Asia/Seoul)",
    enabled: true,
    healthState: "healthy",
    lastRunAt: null,
    lastError: null,
    ownerEmail: "qa@example.test",
    version: 1,
    pausedByKillSwitch: false,
    source: "recurring_jobs",
    ...overrides,
  };
}

export function makeFolderList(folders: FolderList["folders"] = []): FolderList {
  return { folders, homeFolderId: null, folderLevels: {}, folderRootLevel: null };
}

export class FakeProcessApi implements ProcessViewApi {
  views = new Map<string, ProcessView>();
  facade = new Map<string, RecurringFacadeItem[]>();
  folders: FolderList = makeFolderList();
  cardSummaries = new Map<string, ProcessCardSummary>();
  recurringJobRepeats: Record<string, boolean> = {};
  resetResult: { rule: { version: number; [key: string]: unknown } } = { rule: { version: 2 } };
  replayResult = { runId: "run-replayed", replayOfRunId: "run-failed" };

  getProcessView = vi.fn(async (folderId?: string): Promise<ProcessView> => {
    const view = this.views.get(folderId ?? GLOBAL_SCOPE);
    if (!view) throw new Error(`missing process view for ${folderId ?? "global"}`);
    return clone(view);
  });

  listFolders = vi.fn(async (): Promise<FolderList> => clone(this.folders));

  getRecurringFacade = vi.fn(async (folderId?: string): Promise<{ items: RecurringFacadeItem[] }> => ({
    items: clone(this.facade.get(folderId ?? GLOBAL_SCOPE) ?? []),
  }));

  getRecurringJobRepeats = vi.fn(async (): Promise<Record<string, boolean>> => ({ ...this.recurringJobRepeats }));

  getCardSummary = vi.fn(async (cardId: string): Promise<ProcessCardSummary> => {
    const summary = this.cardSummaries.get(cardId);
    if (!summary) throw new ProcessViewApiError(404, "Card not found");
    return clone(summary);
  });

  resetRuleHealth = vi.fn(async (_ruleId: string): Promise<{ rule: { version: number; [key: string]: unknown } }> => clone(this.resetResult));

  replayRun = vi.fn(async (_runId: string): Promise<{ runId: string; replayOfRunId: string }> => clone(this.replayResult));

  setRecurringEnabled = vi.fn(async (jobId: string, input: { expectedVersion: number; enabled: boolean; ownerEmail: string; reason?: string }): Promise<{ item: RecurringFacadeItem }> => {
    const items = this.facade.get(GLOBAL_SCOPE) ?? [];
    const found = items.find(item => item.jobId === jobId) ?? makeFacadeItem({ jobId });
    return { item: { ...found, ...input, version: input.expectedVersion + 1 } };
  });
}

export async function pickSelect(trigger: HTMLElement, label: string): Promise<void> {
  await act(async () => { trigger.click(); });
  const find = () => [...document.querySelectorAll<HTMLElement>('[data-slot="select-item"]')].find(candidate => candidate.textContent?.trim() === label);
  for (let attempt = 0; attempt < 20 && !find(); attempt += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const item = find();
  expect(item).toBeTruthy();
  await act(async () => { item!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); });
  await act(async () => { item!.click(); });
}
