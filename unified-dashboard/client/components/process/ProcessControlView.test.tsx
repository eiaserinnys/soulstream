/** @vitest-environment jsdom */

import { act } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProcessViewApiError, type ProcessViewApi } from "../../lib/process-view-api";
import { click, createDomView, enableReactAct, waitFor, type DomView } from "../../tests/dom_test_helpers";
import { ProcessControlView } from "../../v3/ProcessControlView";
import {
  FakeProcessApi,
  GLOBAL_SCOPE,
  makeFacadeItem,
  makeFolderList,
  makeRule,
  makeStage,
  makeView,
  pickSelect,
} from "./__tests__/process-test-support";

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("@seosoyoung/soul-ui", async () => {
  const actual = await vi.importActual<typeof import("@seosoyoung/soul-ui")>("@seosoyoung/soul-ui");
  return {
    ...actual,
    LiquidGlassProvider: ({ children }: { children?: ReactNode }) => children,
    initTheme: vi.fn(),
  };
});
vi.mock("../ConfigModal", () => ({
  ConfigModal: (props: { open: boolean; initialTab?: string; onOpenChange(open: boolean): void }) => props.open
    ? (
      <div data-testid="config-modal" data-tab={props.initialTab}>
        <button data-testid="config-close" onClick={() => props.onOpenChange(false)}>설정 닫기</button>
      </div>
    )
    : null,
}));
vi.mock("../../v3/V3GlobalToolbar", () => ({
  V3GlobalToolbar: (props: { variant?: string; appearance?: string; agentName?: string; onOpenHome?(): void; onOpenConfig(): void }) => (
    <header data-testid="v3-global-toolbar" data-variant={props.variant} data-appearance={props.appearance} data-agent-name={props.agentName}>
      <button data-testid="toolbar-home" onClick={props.onOpenHome}>홈</button>
      <button data-testid="toolbar-config" onClick={props.onOpenConfig}>설정</button>
    </header>
  ),
}));
vi.mock("../../dashboard-navigation", () => ({ navigateDashboard: (...args: unknown[]) => mocks.navigate(...args) }));

enableReactAct();

let view: DomView;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("PointerEvent", MouseEvent);
  view = createDomView();
});

afterEach(async () => {
  await view.dispose();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-design");
  document.documentElement.removeAttribute("data-look");
  vi.unstubAllGlobals();
});

const q = <T extends Element = HTMLElement>(selector: string) => view.container.querySelector<T>(selector);
const mount = async (api: FakeProcessApi) => {
  await view.render(<ProcessControlView api={api as unknown as ProcessViewApi} />);
};
const text = () => view.container.textContent ?? "";

describe("ProcessControlView", () => {
  it("loads the process view, folders, and facade in parallel and renders the ordered flow with one meta line", async () => {
    const api = new FakeProcessApi();
    api.folders = makeFolderList([{ id: "folder-a", name: "프로젝트 A" }]);
    const data = makeView({
      summary: { totalRules: 4, guardRules: 1, automationRules: 3, healthyRules: 1, unhealthyRules: 3, trippedRules: 1, pendingProposals: 2, affectedCardCount: 2 },
      stages: [
        makeStage({ id: "verify", label: "검증 단계", lane: "automation", order: 2, health: "unhealthy", rules: [makeRule({ ruleId: "auto-degraded", name: "자동화 저하 규칙", plane: "automation", healthState: "degraded", consecutiveFailures: 2 })] }),
        makeStage({ id: "intake", label: "접수 단계", lane: "guard", order: 0, health: "healthy", gateNote: "중복 접수 차단", rules: [makeRule({ ruleId: "guard-ok", name: "가드 규칙", plane: "guard", healthState: "healthy" })] }),
        makeStage({ id: "followup", label: "후속 단계", lane: "automation", order: 1, health: "empty", rules: [] }),
      ],
      unassignedRules: [makeRule({ ruleId: "orphan-tripped", name: "미배정 규칙", plane: "automation", healthState: "tripped", trippedAt: "2026-12-29T01:00:00Z", consecutiveFailures: 4, lastError: "연결 실패", lastFailedRunId: "run-9", affectedCards: ["card-1", "card-2"], pendingProposalCount: 1 })],
    });
    api.views.set(GLOBAL_SCOPE, data);
    api.facade.set(GLOBAL_SCOPE, [makeFacadeItem()]);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    api.getProcessView.mockImplementationOnce(async () => { await gate; return data; });

    await mount(api);
    expect(q('[data-testid="process-loading"]')).toBeTruthy();
    expect(q('[data-testid="process-loading-flow"]')).toBeTruthy();
    expect(q('[data-testid="process-loading-detail"]')).toBeTruthy();
    expect(q("h1")?.textContent).toBe("프로세스 관제");
    expect(api.getProcessView).toHaveBeenCalledWith(undefined);
    expect(api.listFolders).toHaveBeenCalledTimes(1);
    expect(api.getRecurringFacade).toHaveBeenCalledWith(undefined);

    await act(async () => { release(); await Promise.resolve(); });
    await waitFor(() => expect(q('[data-testid="process-flow"]')).toBeTruthy());

    const stageIds = [...view.container.querySelectorAll<HTMLElement>('[data-testid^="process-stage-"]')].map(el => el.getAttribute("data-stage-id"));
    expect(stageIds).toEqual(["intake", "followup", "verify"]);
    const intake = q('[data-testid="process-stage-intake"]')!;
    expect(intake.querySelector('[data-slot="badge"]')?.textContent).toBe("가드");
    expect(intake.textContent).toContain("중복 접수 차단");
    expect(q('[data-testid="process-stage-verify"]')?.textContent).toContain("장애");
    expect(q('[data-testid="process-stage-followup"]')?.textContent).toContain("규칙 없음");
    expect(q('[data-testid="process-stage-followup"]')?.textContent).toContain("이 단계에 배정된 규칙이 없습니다.");

    const meta = q('[data-testid="process-summary-meta"]')!;
    expect(meta.tagName).toBe("P");
    expect(meta.textContent).toBe("전체 규칙 4개, 가드 1개, 자동화 3개, 정상 1개, 장애 3개, 회로 차단 1개, 영향 카드 2개");
    expect(view.container.querySelectorAll('[data-testid^="process-kpi"], .process-kpi, .process-kpi-tile')).toHaveLength(0);

    const problems = [...view.container.querySelectorAll<HTMLElement>('[data-testid="process-problems"] [data-problem-rule-id]')].map(el => el.getAttribute("data-problem-rule-id"));
    expect(problems).toEqual(["auto-degraded", "orphan-tripped"]);
    expect(q('[data-testid="process-unassigned-rule-orphan-tripped"]')?.textContent).toContain("미배정 규칙");

    expect(text()).not.toMatch(/\b(healthy|degraded|tripped|guard|automation|empty|unhealthy|cron|once|event)\b/);
    expect(text()).not.toContain("{");
    expect(q('[data-testid="v3-global-toolbar"]')?.getAttribute("data-variant")).toBe("minimal");
    expect(q('[data-testid="v3-global-toolbar"]')?.getAttribute("data-appearance")).toBe("bare");
    expect(q('[data-testid="v3-global-toolbar"]')?.getAttribute("data-agent-name")).toBe("프로세스 관제");
  });

  it("selects a tripped rule and resets its circuit breaker through an inline confirm with Escape and focus return", async () => {
    const api = new FakeProcessApi();
    const tripped = makeRule({
      ruleId: "guard-a", name: "가드 규칙 하나", plane: "guard", healthState: "tripped", consecutiveFailures: 3,
      lastError: "연결 시간 초과", lastErrorAt: "2026-12-29T01:02:00Z", trippedAt: "2026-12-29T01:03:00Z",
      lastFailedRunId: "run-failed", processStage: "intake", affectedCards: ["card-1", "card-2"], pendingProposalCount: 2,
    });
    const recovered = makeRule({ ...tripped, healthState: "healthy", consecutiveFailures: 0, lastError: null, lastErrorAt: null, trippedAt: null });
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "intake", lane: "guard", rules: [tripped] })] }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-problems"]')).toBeTruthy());

    await click(q('[data-testid="process-problem-guard-a"]')!);
    const detail = q('[data-testid="process-detail"]')!;
    expect(detail.textContent).toContain("가드 규칙 하나");
    expect(detail.textContent).toContain("회로 차단");
    expect(detail.textContent).toContain("연속 실패 3회");
    expect(detail.textContent).toContain("연결 시간 초과");
    expect(detail.textContent).toContain("대기 제안 2건");
    expect(detail.textContent).toContain("run-failed");
    expect(q<HTMLAnchorElement>('[data-testid="process-affected-card-card-1"]')?.getAttribute("href")).toBe("/?card=card-1");
    expect(q('[data-testid="process-affected-card-card-2"]')).toBeTruthy();

    expect(q('[data-testid="process-reset-confirm"]')).toBeNull();
    await click(q('[data-testid="process-reset-open"]')!);
    expect(q('[data-testid="process-reset-confirm"]')).toBeTruthy();
    const ok = q<HTMLButtonElement>('[data-testid="process-reset-confirm-ok"]')!;
    await waitFor(() => expect(document.activeElement).toBe(ok));
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();

    await act(async () => { ok.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(q('[data-testid="process-reset-confirm"]')).toBeNull();
    expect(document.activeElement).toBe(q('[data-testid="process-reset-open"]'));

    await click(q('[data-testid="process-reset-open"]')!);
    let resolveReset!: (value: { rule: { version: number } }) => void;
    api.resetRuleHealth.mockImplementationOnce(() => new Promise(resolve => { resolveReset = resolve; }));
    api.getProcessView.mockResolvedValueOnce(makeView({ stages: [makeStage({ id: "intake", lane: "guard", rules: [recovered] })] }));
    await click(q('[data-testid="process-reset-confirm-ok"]')!);
    expect(api.resetRuleHealth).toHaveBeenCalledWith("guard-a");
    expect(q<HTMLButtonElement>('[data-testid="process-reset-confirm-ok"]')?.disabled).toBe(true);
    expect(q('[data-testid="process-reset-confirm-ok"]')?.textContent).toBe("해제 중…");

    await act(async () => { resolveReset({ rule: { version: 5 } }); await Promise.resolve(); });
    await waitFor(() => expect(q('[data-testid="process-detail-health"]')?.textContent).toBe("정상"));
    expect(q('[data-testid="process-reset-open"]')).toBeNull();
    expect(api.getProcessView).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.activeElement).toBe(q('[data-testid="process-detail-title"]')));
  });

  it("keeps the inline confirm open and reports the failure when a recovery request fails", async () => {
    const api = new FakeProcessApi();
    const tripped = makeRule({ ruleId: "guard-a", name: "가드 규칙 하나", plane: "guard", healthState: "tripped" });
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "intake", lane: "guard", rules: [tripped] })] }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-rule-guard-a"]')).toBeTruthy());
    await click(q('[data-testid="process-rule-guard-a"]')!);
    await click(q('[data-testid="process-reset-open"]')!);
    api.resetRuleHealth.mockRejectedValueOnce(new ProcessViewApiError(422, "이미 정상입니다"));
    await click(q('[data-testid="process-reset-confirm-ok"]')!);
    await waitFor(() => expect(q('[data-testid="process-action-error"]')).toBeTruthy());
    expect(q('[data-testid="process-action-error"]')?.getAttribute("role")).toBe("alert");
    expect(q('[data-testid="process-action-error"]')?.textContent).toContain("이미 정상입니다");
    expect(q('[data-testid="process-reset-confirm"]')).toBeTruthy();
    expect(api.getProcessView).toHaveBeenCalledTimes(1);
  });

  it("replays the last failed run after an inline hop 0 confirmation and shows the replay notice", async () => {
    const api = new FakeProcessApi();
    const degraded = makeRule({
      ruleId: "auto-b", name: "재실행 규칙", plane: "automation", healthState: "degraded",
      consecutiveFailures: 1, lastFailedRunId: "run-failed", lastError: "실행 오류",
    });
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "auto", lane: "automation", rules: [degraded] })] }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-rule-auto-b"]')).toBeTruthy());
    await click(q('[data-testid="process-rule-auto-b"]')!);
    expect(q('[data-testid="process-replay-open"]')).toBeTruthy();
    expect(q('[data-testid="process-reset-open"]')).toBeNull();

    await click(q('[data-testid="process-replay-open"]')!);
    expect(q('[data-testid="process-replay-confirm"]')?.textContent).toContain("hop 0");
    const ok = q<HTMLButtonElement>('[data-testid="process-replay-confirm-ok"]')!;
    await waitFor(() => expect(document.activeElement).toBe(ok));
    api.replayRun.mockResolvedValueOnce({ runId: "run-replayed", replayOfRunId: "run-failed" });
    api.getProcessView.mockResolvedValueOnce(makeView({
      stages: [makeStage({ id: "auto", lane: "automation", rules: [makeRule({ ...degraded, healthState: "healthy", lastFailedRunId: null, lastError: null })] })],
    }));
    await click(ok);
    expect(api.replayRun).toHaveBeenCalledWith("run-failed");
    await waitFor(() => expect(q('[data-testid="process-replay-notice"]')).toBeTruthy());
    expect(q('[data-testid="process-replay-notice"]')?.getAttribute("role")).toBe("status");
    expect(q('[data-testid="process-replay-notice"]')?.textContent).toContain("run-replayed");
    expect(q('[data-testid="process-replay-confirm"]')).toBeNull();
    expect(api.getProcessView).toHaveBeenCalledTimes(2);
  });

  it("marks active guard rules protected, active automation rules paused, and disabled rules inactive under the kill switch", async () => {
    const api = new FakeProcessApi();
    const rules = [
      makeRule({ ruleId: "g-on-1", name: "활성 가드 하나", plane: "guard", enabled: true, healthState: "healthy" }),
      makeRule({ ruleId: "g-on-2", name: "활성 가드 둘", plane: "guard", enabled: true, healthState: "degraded" }),
      makeRule({ ruleId: "g-off", name: "꺼진 가드", plane: "guard", enabled: false, healthState: "healthy", protectedUnderKillSwitch: true }),
      makeRule({ ruleId: "a-on", name: "활성 자동화", plane: "automation", enabled: true, healthState: "healthy" }),
      makeRule({ ruleId: "a-off", name: "꺼진 자동화", plane: "automation", enabled: false, healthState: "healthy", pausedUnderKillSwitch: true }),
    ];
    api.views.set(GLOBAL_SCOPE, makeView({
      killSwitch: { global: true, folderStopped: false, active: true, guardProtectedCount: 2, automationPausedCount: 1 },
      stages: [makeStage({ id: "all", lane: "guard", rules })],
    }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-kill-banner"]')).toBeTruthy());
    const banner = q('[data-testid="process-kill-banner"]')!;
    expect(banner.textContent).toContain("비상 정지가 켜져 있습니다");
    expect(banner.textContent).toContain("가드 규칙 2개가 보호 중이고 자동화 규칙 1개가 일시 정지되었습니다.");
    expect(banner.querySelector('[data-slot="badge"]')?.textContent).toBe("비상 정지 작동 중");

    const badges = (id: string) => [...q(`[data-testid="process-rule-${id}"]`)!.querySelectorAll('[data-slot="badge"]')].map(el => el.textContent);
    expect(badges("g-on-1")).toEqual(["보호 중"]);
    expect(badges("g-on-2")).toEqual(["저하", "보호 중"]);
    expect(badges("g-off")).toEqual(["비활성"]);
    expect(badges("a-on")).toEqual(["일시 정지"]);
    expect(badges("a-off")).toEqual(["비활성"]);
  });

  it("toggles recurring facade jobs optimistically and reverts with an inline error on failure", async () => {
    const api = new FakeProcessApi();
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "s", rules: [] })] }));
    api.facade.set(GLOBAL_SCOPE, [
      makeFacadeItem({ jobId: "job-1", title: "아침 정리", scheduleKind: "cron", scheduleSummary: "매일 09:00", enabled: true, healthState: "healthy", lastRunAt: "2026-12-29T09:00:00Z", version: 3 }),
      makeFacadeItem({ jobId: "job-2", title: "주간 보고", scheduleKind: "event", scheduleSummary: "카드 완료 시", enabled: false, healthState: "error", lastError: "권한 없음", pausedByKillSwitch: true, version: 1 }),
    ]);
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-facade"]')).toBeTruthy());
    expect(q('[data-testid="process-facade"]')?.textContent).toContain("정기 작업");
    const row1 = q('[data-testid="process-facade-row-job-1"]')!;
    expect(row1.textContent).toContain("예약 반복");
    expect(row1.textContent).toContain("매일 09:00");
    expect(row1.textContent).toContain("정상");
    const row2 = q('[data-testid="process-facade-row-job-2"]')!;
    expect(row2.textContent).toContain("이벤트");
    expect(row2.textContent).toContain("오류");
    expect(row2.textContent).toContain("권한 없음");
    expect(row2.textContent).toContain("비상 정지로 일시 정지");
    const trigger2 = row2.querySelector<HTMLElement>('[role="switch"]')!;
    expect(trigger2.getAttribute("aria-label")).toBe("주간 보고 활성");
    expect(row2.lastElementChild?.contains(trigger2)).toBe(true);
    expect(text()).not.toMatch(/\b(cron|once|event)\b/);

    const switch1 = row1.querySelector<HTMLElement>('[role="switch"]')!;
    expect(switch1.getAttribute("aria-checked")).toBe("true");
    let resolveToggle!: (value: { item: ReturnType<typeof makeFacadeItem> }) => void;
    api.setRecurringEnabled.mockImplementationOnce(() => new Promise(resolve => { resolveToggle = resolve; }));
    await act(async () => { switch1.click(); });
    expect(api.setRecurringEnabled).toHaveBeenCalledWith("job-1", { expectedVersion: 3, enabled: false });
    expect(switch1.getAttribute("aria-checked")).toBe("false");
    await act(async () => { switch1.click(); });
    expect(api.setRecurringEnabled).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveToggle({ item: makeFacadeItem({ jobId: "job-1", title: "아침 정리", scheduleKind: "cron", scheduleSummary: "매일 09:00", enabled: false, version: 4 }) });
      await Promise.resolve();
    });
    await waitFor(() => expect(q('[data-testid="process-facade-row-job-1"] [role="switch"]')?.getAttribute("aria-checked")).toBe("false"));

    const switchAfter = q('[data-testid="process-facade-row-job-1"] [role="switch"]')!;
    expect(switchAfter.getAttribute("aria-checked")).toBe("false");
    let rejectToggle!: (error: Error) => void;
    api.setRecurringEnabled.mockImplementationOnce(() => new Promise((_, reject) => { rejectToggle = reject; }));
    await act(async () => { switchAfter.click(); });
    expect(api.setRecurringEnabled).toHaveBeenLastCalledWith("job-1", { expectedVersion: 4, enabled: true });
    expect(switchAfter.getAttribute("aria-checked")).toBe("true");
    await act(async () => { rejectToggle(new Error("버전 충돌")); await Promise.resolve(); });
    await waitFor(() => expect(q('[data-testid="process-facade-error-job-1"]')).toBeTruthy());
    expect(q('[data-testid="process-facade-error-job-1"]')?.getAttribute("role")).toBe("alert");
    expect(q('[data-testid="process-facade-error-job-1"]')?.textContent).toContain("버전 충돌");
    expect(q('[data-testid="process-facade-row-job-1"] [role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  });

  it("switches the folder scope and reloads the view and recurring facade for that folder", async () => {
    const api = new FakeProcessApi();
    api.folders = makeFolderList([{ id: "folder-a", name: "프로젝트 A" }, { id: "folder-b", name: "프로젝트 B" }]);
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "g", lane: "guard", rules: [makeRule({ ruleId: "global-rule", name: "전체 규칙", plane: "guard" })] })] }));
    api.facade.set(GLOBAL_SCOPE, [makeFacadeItem({ jobId: "job-g", title: "전체 작업" })]);
    api.views.set("folder-a", makeView({
      folderId: "folder-a",
      killSwitch: { global: false, folderStopped: true, active: true, guardProtectedCount: 1, automationPausedCount: 0 },
      stages: [makeStage({ id: "a", lane: "guard", rules: [makeRule({ ruleId: "folder-rule", name: "폴더 규칙" })] })],
    }));
    api.facade.set("folder-a", [makeFacadeItem({ jobId: "job-a", title: "폴더 작업", folderId: "folder-a" })]);
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-rule-global-rule"]')).toBeTruthy());
    await click(q('[data-testid="process-rule-global-rule"]')!);
    expect(q('[data-testid="process-detail"]')?.textContent).toContain("전체 규칙");

    const trigger = q<HTMLButtonElement>('button[aria-label="범위"]')!;
    expect(trigger.textContent).toContain("전체");
    await pickSelect(trigger, "프로젝트 A");
    await waitFor(() => expect(q('[data-testid="process-rule-folder-rule"]')).toBeTruthy());
    expect(api.getProcessView).toHaveBeenLastCalledWith("folder-a");
    expect(api.getRecurringFacade).toHaveBeenLastCalledWith("folder-a");
    expect(api.getProcessView).toHaveBeenCalledTimes(2);
    expect(api.listFolders).toHaveBeenCalledTimes(1);
    expect(q('[data-testid="process-detail"]')?.textContent).toContain("규칙을 선택하면 상세와 복구 방법을 볼 수 있습니다.");
    expect(q('[data-testid="process-facade-row-job-a"]')).toBeTruthy();
    expect(q('[data-testid="process-kill-banner"]')).toBeTruthy();

    await pickSelect(q<HTMLButtonElement>('button[aria-label="범위"]')!, "전체");
    await waitFor(() => expect(q('[data-testid="process-rule-global-rule"]')).toBeTruthy());
    expect(api.getProcessView).toHaveBeenLastCalledWith(undefined);
    expect(api.getRecurringFacade).toHaveBeenLastCalledWith(undefined);
  });

  it("isolates recurring facade load failures inside the facade section with a retry", async () => {
    const api = new FakeProcessApi();
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "s", rules: [] })] }));
    api.getRecurringFacade.mockRejectedValueOnce(new ProcessViewApiError(500, "파사드 오류"));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-flow"]')).toBeTruthy());
    expect(q('[data-testid="process-facade-error"]')?.textContent).toContain("파사드 오류");
    api.facade.set(GLOBAL_SCOPE, [makeFacadeItem({ jobId: "job-1" })]);
    await click(q('[data-testid="process-facade-retry"]')!);
    await waitFor(() => expect(q('[data-testid="process-facade-row-job-1"]')).toBeTruthy());
    expect(q('[data-testid="process-facade-error"]')).toBeNull();
  });

  it("shows a load error with retry and a forbidden screen with a way home", async () => {
    const api = new FakeProcessApi();
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "s", rules: [] })] }));
    api.getProcessView.mockRejectedValueOnce(new ProcessViewApiError(500, "서버 오류"));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-error"]')).toBeTruthy());
    expect(q('[data-testid="process-error"]')?.textContent).toContain("프로세스 현황을 불러오지 못했습니다");
    expect(q('[data-testid="process-error"]')?.textContent).toContain("서버 오류");
    await click(q('[data-testid="process-retry"]')!);
    await waitFor(() => expect(q('[data-testid="process-flow"]')).toBeTruthy());
    expect(api.getProcessView).toHaveBeenCalledTimes(2);

    const forbiddenApi = new FakeProcessApi();
    forbiddenApi.getProcessView.mockRejectedValue(new ProcessViewApiError(403, "forbidden"));
    await view.render(<ProcessControlView api={forbiddenApi as unknown as ProcessViewApi} />);
    await waitFor(() => expect(q('[data-testid="process-forbidden"]')).toBeTruthy());
    expect(q('[data-testid="process-forbidden"]')?.textContent).toContain("접근 권한이 없습니다");
    expect(q('[data-testid="process-flow"]')).toBeNull();
    await click(q('[data-testid="process-back-home"]')!);
    expect(mocks.navigate).toHaveBeenCalledWith("/");
  });

  it("shows the empty state with a way into settings when the scoped view has no rules", async () => {
    const api = new FakeProcessApi();
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [], unassignedRules: [] }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-empty"]')).toBeTruthy());
    expect(q('[data-testid="process-empty"]')?.textContent).toContain("표시할 규칙이 없습니다");
    expect(q('[data-testid="process-flow"]')).toBeNull();
    await click(q('[data-testid="process-empty-settings"]')!);
    await waitFor(() => expect(document.querySelector('[data-testid="config-modal"]')).toBeTruthy());
    expect(document.querySelector('[data-testid="config-modal"]')?.getAttribute("data-tab")).toBe("automation");
  });

  it("opens the settings modal lazily from the rule recovery panel and navigates to PAS for help", async () => {
    const api = new FakeProcessApi();
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "s", rules: [makeRule({ ruleId: "rule-edit", name: "편집 규칙" })] })] }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-rule-rule-edit"]')).toBeTruthy());
    await click(q('[data-testid="process-rule-rule-edit"]')!);
    expect(document.querySelector('[data-testid="config-modal"]')).toBeNull();

    await click(q('[data-testid="process-edit-rule"]')!);
    await waitFor(() => expect(document.querySelector('[data-testid="config-modal"]')).toBeTruthy());
    expect(document.querySelector('[data-testid="config-modal"]')?.getAttribute("data-tab")).toBe("automation");

    await click(q('[data-testid="process-pas"]')!);
    expect(mocks.navigate).toHaveBeenCalledWith("/persistent");

    await click(document.querySelector<HTMLButtonElement>('[data-testid="config-close"]')!);
    await waitFor(() => expect(document.querySelector('[data-testid="config-modal"]')).toBeNull());
    await click(q('[data-testid="toolbar-config"]')!);
    await waitFor(() => expect(document.querySelector('[data-testid="config-modal"]')).toBeTruthy());
  });
});
