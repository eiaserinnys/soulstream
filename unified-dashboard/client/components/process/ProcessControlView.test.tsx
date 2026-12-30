/** @vitest-environment jsdom */

import { act, type ReactNode } from "react";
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
const CARD_IDS = Array.from({ length: 7 }, (_, index) => `${index + 1}1111111-1111-4111-8111-111111111111`);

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
const badges = (id: string) => [...q(`[data-testid="${id}"]`)!.querySelectorAll('[data-slot="badge"]')].map(el => el.textContent);
const emptyDefaultStages = () => Array.from({ length: 7 }, (_, index) => makeStage({
  id: `stage-${index}`, label: `단계 ${index + 1}`, order: index, health: "empty", rules: [],
}));

describe("ProcessControlView", () => {
  it("loads in parallel, shows the seven-slot skeleton, and renders the ordered flow with real health states", async () => {
    const api = new FakeProcessApi();
    api.folders = makeFolderList([{ id: "folder-a", name: "프로젝트 A" }]);
    const data = makeView({
      summary: { totalRules: 4, guardRules: 1, automationRules: 3, healthyRules: 1, unhealthyRules: 3, trippedRules: 1, pendingProposals: 2, affectedCardCount: 2 },
      stages: [
        makeStage({ id: "verify", label: "검증 단계", lane: "automation", order: 2, health: "unhealthy", rules: [
          makeRule({ ruleId: "auto-setup", name: "자동화 설정 규칙", plane: "automation", healthState: "setup_required", consecutiveFailures: 2 }),
          makeRule({ ruleId: "auto-review", name: "자동화 검토 규칙", plane: "automation", healthState: "needs_review" }),
        ] }),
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
    expect(view.container.querySelectorAll(".process-loading-stage")).toHaveLength(7);
    expect(view.container.querySelectorAll(".process-loading-panel")).toHaveLength(2);
    expect(q('[data-testid="process-loading-facade"] .process-loading-row')).toBeTruthy();
    expect(api.getProcessView).toHaveBeenCalledWith(undefined);
    expect(api.listFolders).toHaveBeenCalledTimes(1);
    expect(api.getRecurringFacade).toHaveBeenCalledWith(undefined);

    await act(async () => { release(); await Promise.resolve(); });
    await waitFor(() => expect(q('[data-testid="process-flow"]')).toBeTruthy());

    const stageIds = [...view.container.querySelectorAll<HTMLElement>(".process-flow-stage")].map(el => el.getAttribute("data-stage-id"));
    expect(stageIds).toEqual(["intake", "followup", "verify"]);
    expect(q('[data-testid="process-stage-order-intake"]')?.textContent).toBe("1");
    expect(q('[data-testid="process-stage-order-verify"]')?.textContent).toBe("3");
    expect(view.container.querySelectorAll(".process-flow-connector")).toHaveLength(2);
    const intake = q('[data-testid="process-stage-intake"]')!;
    expect(intake.querySelector('[data-slot="badge"]')?.textContent).toBe("가드");
    expect(intake.textContent).toContain("중복 접수 차단");
    expect(q('[data-testid="process-stage-followup"]')?.textContent).toContain("규칙 없음");
    expect(q('[data-testid="process-stage-followup"]')?.textContent).not.toContain("이 단계에 배정된 규칙이 없습니다");
    expect(badges("process-rule-auto-setup")).toEqual(["설정 필요"]);
    expect(badges("process-rule-auto-review")).toEqual(["검토 필요"]);
    expect(q('[data-testid="process-rule-guard-ok"] .process-rule-badges')).toBeNull();

    const meta = q('[data-testid="process-summary-meta"]')!;
    expect(meta.tagName).toBe("P");
    expect(meta.textContent).toBe("전체 규칙 4개, 가드 1개, 자동화 3개, 정상 1개, 장애 3개, 회로 차단 1개, 영향 카드 2개");
    expect(view.container.querySelectorAll('[data-testid^="process-kpi"], .process-kpi, .process-kpi-tile')).toHaveLength(0);
    const problems = [...view.container.querySelectorAll<HTMLElement>('[data-testid="process-problems"] [data-problem-rule-id]')].map(el => el.getAttribute("data-problem-rule-id"));
    expect(problems).toEqual(["auto-setup", "auto-review", "orphan-tripped"]);
    expect(text()).not.toMatch(/\b(healthy|tripped|setup_required|needs_review|degraded|guard|automation|empty|unhealthy|cron|once|event|node_connected|hop 0)\b/);
    expect(q('[data-testid="v3-global-toolbar"]')?.getAttribute("data-variant")).toBe("minimal");
    expect(q('[data-testid="v3-global-toolbar"]')?.getAttribute("data-appearance")).toBe("bare");
  });

  it("resets a tripped rule with an action-named confirm, real reset wording, focus return, and neutral previous failure", async () => {
    const api = new FakeProcessApi();
    const tripped = makeRule({
      ruleId: "guard-a", name: "가드 규칙 하나", plane: "guard", healthState: "tripped", consecutiveFailures: 3,
      lastError: "연결 시간 초과", lastErrorAt: "2026-12-29T01:02:00Z", trippedAt: "2026-12-29T01:03:00Z",
      lastFailedRunId: "run-failed", processStage: "intake", affectedCards: CARD_IDS, pendingProposalCount: 2,
    });
    const recovered = makeRule({
      ruleId: "guard-a", name: "가드 규칙 하나", plane: "guard", healthState: "healthy",
      lastError: "연결 시간 초과", lastErrorAt: "2026-12-29T01:02:00Z", lastFailedRunId: "run-failed", affectedCards: CARD_IDS,
    });
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "intake", lane: "guard", rules: [tripped] })] }));
    api.cardSummaries.set(CARD_IDS[0], { number: 3465, title: "가드 확인 카드" });
    api.cardSummaries.set(CARD_IDS[1], { number: 3102, title: "결제 실패 알림 정리" });
    api.cardSummaries.set(CARD_IDS[2], { number: null, title: "보관된 카드" });
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-problems"]')).toBeTruthy());
    await click(q('[data-testid="process-problem-guard-a"]')!);

    const detail = q('[data-testid="process-detail"]')!;
    expect(detail.textContent).toContain("가드 규칙 하나");
    expect(detail.textContent).toContain("회로 차단");
    expect(detail.textContent).toContain("회로 차단을 해제한 뒤 다시 실행할 수 있습니다.");
    expect(detail.textContent).not.toContain("건강 상태");
    expect(q('[data-testid="process-detail-health"]')).toBeNull();
    expect(detail.textContent).toContain("연속 실패 3회");
    expect(detail.textContent).toContain("대기 제안 2건");
    expect(detail.textContent).not.toContain("run-failed");
    expect(detail.textContent).toContain("마지막 실패 실행");
    const lastError = q('[data-testid="process-last-error"]')!;
    expect(lastError.getAttribute("data-v3-selectable-content")).toBe("true");
    expect(lastError.className).toContain("process-error-text");
    expect(view.container.querySelectorAll(".process-affected-cards li a")).toHaveLength(5);
    expect(q('[data-testid="process-affected-more"]')?.textContent).toBe("외 2건");
    await waitFor(() => expect(q(`[data-testid="process-affected-card-${CARD_IDS[0]}"]`)?.textContent).toBe("#3465 가드 확인 카드"));
    expect(q(`[data-testid="process-affected-card-${CARD_IDS[1]}"]`)?.textContent).toBe("#3102 결제 실패 알림 정리");
    await waitFor(() => expect(q(`[data-testid="process-affected-card-${CARD_IDS[2]}"]`)?.textContent).toBe("카드 상세 보기"));
    expect(q(`[data-testid="process-affected-card-${CARD_IDS[3]}"]`)?.textContent).toBe("카드 상세 보기");
    expect(q(`[data-testid="process-affected-card-${CARD_IDS[4]}"]`)?.textContent).toBe("카드 상세 보기");
    expect(api.getCardSummary).toHaveBeenCalledTimes(5);
    expect(api.getCardSummary).not.toHaveBeenCalledWith(CARD_IDS[5]);
    expect(detail.textContent).not.toContain(CARD_IDS[5]);
    expect(detail.textContent).not.toContain("11111111");
    expect(detail.textContent).not.toContain("#11111111");
    expect(q<HTMLAnchorElement>(`[data-testid="process-affected-card-${CARD_IDS[0]}"]`)?.getAttribute("href")).toBe(`/?card=${CARD_IDS[0]}`);
    expect(q<HTMLButtonElement>('[data-testid="process-replay-open"]')?.disabled).toBe(true);
    expect(q('[data-testid="process-replay-blocked"]')?.textContent).toBe("회로 차단을 먼저 해제해야 다시 실행할 수 있습니다.");
    expect(q('[data-testid="process-pas"]')).toBeTruthy();

    await click(q('[data-testid="process-reset-open"]')!);
    expect(q('[data-testid="process-reset-confirm"]')?.textContent).toContain("회로 차단을 해제하고 연속 실패 횟수를 초기화할까요? 이전 실패 실행 기록은 참고용으로 남습니다.");
    const ok = q<HTMLButtonElement>('[data-testid="process-reset-confirm-ok"]')!;
    expect(ok.textContent).toBe("회로 차단 해제");
    await waitFor(() => expect(document.activeElement).toBe(ok));
    await act(async () => { ok.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(q('[data-testid="process-reset-confirm"]')).toBeNull();
    expect(document.activeElement).toBe(q('[data-testid="process-reset-open"]'));

    await click(q('[data-testid="process-reset-open"]')!);
    api.getProcessView.mockResolvedValueOnce(makeView({ stages: [makeStage({ id: "intake", lane: "guard", rules: [recovered] })] }));
    await click(q('[data-testid="process-reset-confirm-ok"]')!);
    expect(api.resetRuleHealth).toHaveBeenCalledWith("guard-a");
    await waitFor(() => expect(q('[data-testid="process-detail"]')?.getAttribute("data-health")).toBe("healthy"));
    expect(q('[data-testid="process-health-guidance"]')?.textContent).toBe("추가 조치가 필요하지 않습니다.");
    expect(q('[data-testid="process-last-error"]')?.textContent).toBe("연결 시간 초과");
    expect(q('[data-testid="process-last-error"]')?.className).toContain("process-muted");
    expect(q('[data-testid="process-detail"]')?.textContent).toContain("이전 실패 참고 기록");
    expect(q('[data-testid="process-detail"]')?.textContent).not.toContain("연속 실패 0회");
    expect(q('[data-testid="process-detail"]')?.textContent).not.toContain("대기 제안 0건");
    expect(q('[data-testid="process-pas"]')).toBeNull();
    expect(q<HTMLButtonElement>('[data-testid="process-replay-open"]')?.disabled).toBe(false);
    expect(q('[data-testid="process-reset-open"]')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(q('[data-testid="process-detail-title"]')));
  });

  it("keeps the inline confirm open and translates English server errors into Korean", async () => {
    const api = new FakeProcessApi();
    const tripped = makeRule({ ruleId: "guard-a", name: "가드 규칙 하나", plane: "guard", healthState: "tripped" });
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "intake", lane: "guard", rules: [tripped] })] }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-rule-guard-a"]')).toBeTruthy());
    await click(q('[data-testid="process-rule-guard-a"]')!);
    await click(q('[data-testid="process-reset-open"]')!);
    api.resetRuleHealth.mockRejectedValueOnce(new ProcessViewApiError(409, "Rule version conflict"));
    await click(q('[data-testid="process-reset-confirm-ok"]')!);
    await waitFor(() => expect(q('[data-testid="process-action-error"]')).toBeTruthy());
    const alert = q('[data-testid="process-action-error"]')!;
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.getAttribute("data-v3-selectable-content")).toBe("true");
    expect(alert.textContent).toContain("다른 곳에서 먼저 바뀌었습니다");
    expect(alert.textContent).not.toContain("Rule version conflict");
    expect(q('[data-testid="process-reset-confirm"]')).toBeTruthy();
    expect(api.getProcessView).toHaveBeenCalledTimes(1);
  });

  it("replays only healthy rules, uses time instead of run ids, and queues a truthful replay notice", async () => {
    const api = new FakeProcessApi();
    const setupRule = makeRule({
      ruleId: "setup-rule", name: "설정 규칙", plane: "automation", healthState: "setup_required",
      lastFailedRunId: "run-setup", lastError: "설정 오류", lastErrorAt: "2026-12-29T01:00:00Z",
    });
    const healthyHistory = makeRule({
      ruleId: "auto-b", name: "재실행 규칙", plane: "automation", healthState: "healthy",
      lastFailedRunId: "run-failed", lastError: "실행 오류", lastErrorAt: "2026-12-29T01:02:00Z",
    });
    api.views.set(GLOBAL_SCOPE, makeView({
      stages: [makeStage({ id: "auto", lane: "automation", rules: [setupRule, healthyHistory] })],
    }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-rule-setup-rule"]')).toBeTruthy());
    await click(q('[data-testid="process-rule-setup-rule"]')!);
    expect(badges("process-rule-setup-rule")).toEqual(["설정 필요"]);
    expect(q('[data-testid="process-health-guidance"]')?.textContent).toBe("설정에서 규칙 설정을 보완한 뒤 아래에서 정상 상태로 되돌려 주세요.");
    expect(q<HTMLButtonElement>('[data-testid="process-reset-open"]')?.disabled).toBe(false);
    expect(q<HTMLButtonElement>('[data-testid="process-replay-open"]')?.disabled).toBe(true);
    expect(q('[data-testid="process-replay-blocked"]')?.textContent).toBe("건강 상태가 정상으로 돌아온 뒤 다시 실행할 수 있습니다.");

    await click(q('[data-testid="process-rule-auto-b"]')!);
    const replayOpen = q<HTMLButtonElement>('[data-testid="process-replay-open"]')!;
    expect(replayOpen.disabled).toBe(false);
    expect(q('[data-testid="process-pas"]')).toBeNull();
    await click(replayOpen);
    const confirm = q('[data-testid="process-replay-confirm"]')!;
    expect(confirm.textContent).toContain("처음 단계부터");
    expect(confirm.textContent).not.toContain("hop");
    expect(confirm.textContent).not.toContain("run-failed");
    expect(q('[data-testid="process-replay-confirm-ok"]')?.textContent).toBe("다시 실행");
    await waitFor(() => expect(document.activeElement).toBe(q('[data-testid="process-replay-confirm-ok"]')));
    api.getProcessView.mockResolvedValueOnce(makeView({
      stages: [makeStage({ id: "auto", lane: "automation", rules: [setupRule, healthyHistory] })],
    }));
    await click(q('[data-testid="process-replay-confirm-ok"]')!);
    expect(api.replayRun).toHaveBeenCalledWith("run-failed");
    await waitFor(() => expect(q('[data-testid="process-replay-notice"]')).toBeTruthy());
    const notice = q('[data-testid="process-replay-notice"]')!;
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain("마지막 실패 실행의 재실행을 대기열에 등록했습니다.");
    expect(notice.textContent).not.toContain("run-replayed");
    expect(notice.textContent).not.toContain("run-failed");
    expect(q('[data-testid="process-replay-confirm"]')).toBeNull();
    expect(q('[data-testid="process-detail"]')?.getAttribute("data-health")).toBe("healthy");
  });

  it("marks active guard rules protected, active automation rules paused, and disabled rules inactive under the kill switch", async () => {
    const api = new FakeProcessApi();
    const rules = [
      makeRule({ ruleId: "g-on-1", name: "활성 가드 하나", plane: "guard", enabled: true, healthState: "healthy" }),
      makeRule({ ruleId: "g-on-2", name: "활성 가드 둘", plane: "guard", enabled: true, healthState: "setup_required" }),
      makeRule({ ruleId: "g-off", name: "꺼진 가드", plane: "guard", enabled: false, healthState: "healthy", protectedUnderKillSwitch: true }),
      makeRule({ ruleId: "a-on", name: "활성 자동화", plane: "automation", enabled: true, healthState: "tripped" }),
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
    expect(banner.querySelector('[data-slot="badge"]')).toBeNull();
    expect(badges("process-rule-g-on-1")).toEqual(["보호 중"]);
    expect(badges("process-rule-g-on-2")).toEqual(["설정 필요", "보호 중"]);
    expect(badges("process-rule-g-off")).toEqual(["비활성"]);
    expect(badges("process-rule-a-on")).toEqual(["회로 차단", "일시 정지"]);
    expect(badges("process-rule-a-off")).toEqual(["비활성"]);
  });

  it("humanizes recurring schedules, hides paused badges on disabled jobs, and sends ownerEmail on toggle", async () => {
    const api = new FakeProcessApi();
    api.views.set(GLOBAL_SCOPE, makeView({
      summary: { totalRules: 1, guardRules: 0, automationRules: 1, healthyRules: 1, unhealthyRules: 0, trippedRules: 0, pendingProposals: 0, affectedCardCount: 0 },
      stages: [makeStage({ id: "s", rules: [makeRule({ ruleId: "r", name: "규칙" })] })],
    }));
    api.recurringJobRepeats = { "job-2": false, "job-4": true };
    api.facade.set(GLOBAL_SCOPE, [
      makeFacadeItem({ jobId: "job-1", title: "아침 정리", scheduleKind: "cron", scheduleSummary: "0 9 * * * (Asia/Seoul)", enabled: true, healthState: "healthy", lastRunAt: "2026-12-29T09:00:00Z", version: 3, ownerEmail: "owner-a@test" }),
      makeFacadeItem({ jobId: "job-2", title: "주간 보고", scheduleKind: "event", scheduleSummary: "node_connected (linode-blender-3)", enabled: false, healthState: "error", lastError: "권한 없음", pausedByKillSwitch: true, version: 1, ownerEmail: "owner-b@test" }),
      makeFacadeItem({ jobId: "job-3", title: "연말 정산", scheduleKind: "once", scheduleSummary: "2026-12-31T00:00:00.000Z", enabled: true, version: 2, ownerEmail: "owner-c@test" }),
      makeFacadeItem({ jobId: "job-4", title: "노드 연결 동기화", scheduleKind: "event", scheduleSummary: "node_connected (node-b)", enabled: true, version: 1, ownerEmail: "owner-d@test" }),
      makeFacadeItem({ jobId: "job-5", title: "미매칭 이벤트", scheduleKind: "event", scheduleSummary: "node_connected (node-c)", enabled: true, version: 1, ownerEmail: "owner-e@test" }),
    ]);
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-facade"]')).toBeTruthy());
    await waitFor(() => expect(q('[data-testid="process-facade-row-job-2"]')?.textContent).toContain("linode-blender-3가 붙으면 · 1회"));
    const row1 = q('[data-testid="process-facade-row-job-1"]')!;
    expect(row1.textContent).toContain("매일 09:00");
    expect(row1.textContent).not.toContain("0 9 * * *");
    expect(row1.textContent).not.toContain("Asia/Seoul");
    const row2 = q('[data-testid="process-facade-row-job-2"]')!;
    expect(row2.textContent).toContain("linode-blender-3가 붙으면 · 1회");
    expect(row2.textContent).toContain("최근 오류: 권한 없음");
    expect(row2.textContent).not.toContain("비상 정지로 일시 정지");
    expect(q('[data-testid="process-facade-last-error-job-2"]')?.getAttribute("data-v3-selectable-content")).toBe("true");
    const row3 = q('[data-testid="process-facade-row-job-3"]')!;
    expect(row3.textContent).toContain("1회 ·");
    expect(row3.textContent).not.toContain("2026-12-31T00:00:00.000Z");
    await waitFor(() => expect(q('[data-testid="process-facade-row-job-4"]')?.textContent).toContain("node-b가 붙으면 · 매번"));
    const row4 = q('[data-testid="process-facade-row-job-4"]')!;
    expect(row4.textContent).toContain("이벤트");
    const row5 = q('[data-testid="process-facade-row-job-5"]')!;
    expect(row5.textContent).toContain("node-c가 붙으면");
    expect(row5.textContent).not.toContain("1회");
    expect(row5.textContent).not.toContain("매번");
    expect(api.getRecurringJobRepeats).toHaveBeenCalledTimes(1);
    expect(text()).not.toMatch(/\b(cron|once|event|node_connected)\b/);

    const switch1 = row1.querySelector<HTMLElement>('[role="switch"]')!;
    expect(switch1.getAttribute("aria-checked")).toBe("true");
    let resolveToggle!: (value: { item: ReturnType<typeof makeFacadeItem> }) => void;
    api.setRecurringEnabled.mockImplementationOnce(() => new Promise(resolve => { resolveToggle = resolve; }));
    await act(async () => { switch1.click(); });
    expect(api.setRecurringEnabled).toHaveBeenCalledWith("job-1", { expectedVersion: 3, enabled: false, ownerEmail: "owner-a@test" });
    expect(switch1.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      resolveToggle({ item: makeFacadeItem({ jobId: "job-1", title: "아침 정리", scheduleKind: "cron", scheduleSummary: "0 9 * * * (Asia/Seoul)", enabled: false, version: 4, ownerEmail: "owner-a@test" }) });
      await Promise.resolve();
    });
    await waitFor(() => expect(q('[data-testid="process-facade-row-job-1"] [role="switch"]')?.getAttribute("aria-checked")).toBe("false"));
    const switchAfter = q('[data-testid="process-facade-row-job-1"] [role="switch"]')!;
    api.setRecurringEnabled.mockRejectedValueOnce(new ProcessViewApiError(409, "Rule version conflict"));
    await act(async () => { switchAfter.click(); });
    await waitFor(() => expect(q('[data-testid="process-facade-error-job-1"]')).toBeTruthy());
    expect(q('[data-testid="process-facade-error-job-1"]')?.textContent).toContain("다른 곳에서 먼저 바뀌었습니다");
    expect(q('[data-testid="process-facade-error-job-1"]')?.textContent).not.toContain("Rule version conflict");
    expect(q('[data-testid="process-facade-error-job-1"]')?.getAttribute("data-v3-selectable-content")).toBe("true");
    expect(q('[data-testid="process-facade-row-job-1"] [role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  });

  it("keeps the facade list when the repeat lookup fails and uses a neutral phrase for an unmatched event job", async () => {
    const api = new FakeProcessApi();
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "s", rules: [makeRule({ ruleId: "r", name: "규칙" })] })] }));
    api.facade.set(GLOBAL_SCOPE, [
      makeFacadeItem({ jobId: "job-cron", title: "아침 정리", scheduleKind: "cron", scheduleSummary: "0 9 * * * (Asia/Seoul)" }),
      makeFacadeItem({ jobId: "job-event", title: "노드 연결 정리", scheduleKind: "event", scheduleSummary: "node_connected (node-a)" }),
    ]);
    api.getRecurringJobRepeats.mockRejectedValueOnce(new ProcessViewApiError(503, "HTTP 503"));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-facade-row-job-cron"]')).toBeTruthy());
    await waitFor(() => expect(q('[data-testid="process-facade-row-job-event"]')?.textContent).toContain("node-a가 붙으면"));
    const eventRow = q('[data-testid="process-facade-row-job-event"]')!;
    expect(eventRow.textContent).toContain("이벤트");
    expect(eventRow.textContent).not.toContain("1회");
    expect(eventRow.textContent).not.toContain("매번");
    expect(q('[data-testid="process-facade-row-job-cron"]')?.textContent).toContain("매일 09:00");
    expect(q('[data-testid="process-facade-error"]')).toBeNull();
    expect(q('[data-testid="process-loading"]')).toBeNull();
    expect(api.getRecurringJobRepeats).toHaveBeenCalledTimes(1);
    expect(api.getRecurringFacade).toHaveBeenCalledTimes(1);
  });

  it("shows loading and unavailable card fallbacks, loads only visible cards, caches by id, and ignores stale responses", async () => {
    const api = new FakeProcessApi();
    const ruleA = makeRule({ ruleId: "rule-a", name: "카드 있는 규칙", affectedCards: CARD_IDS });
    const ruleB = makeRule({ ruleId: "rule-b", name: "다른 규칙", affectedCards: [CARD_IDS[5]] });
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "s", rules: [ruleA, ruleB] })] }));
    api.cardSummaries.set(CARD_IDS[0], { number: 3465, title: "긴 카드 제목" });
    api.cardSummaries.set(CARD_IDS[5], { number: 4000, title: "다른 카드" });
    let resolveFirst!: (value: { number: number; title: string }) => void;
    api.getCardSummary.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-rule-rule-a"]')).toBeTruthy());
    await click(q('[data-testid="process-rule-rule-a"]')!);
    await waitFor(() => expect(api.getCardSummary).toHaveBeenCalledTimes(5));
    expect(q(`[data-testid="process-affected-card-${CARD_IDS[0]}"]`)?.textContent).toBe("카드 정보를 불러오는 중…");
    await waitFor(() => expect(q(`[data-testid="process-affected-card-${CARD_IDS[1]}"]`)?.textContent).toBe("카드 상세 보기"));
    expect(api.getCardSummary).not.toHaveBeenCalledWith(CARD_IDS[5]);

    await click(q('[data-testid="process-rule-rule-b"]')!);
    await waitFor(() => expect(q(`[data-testid="process-affected-card-${CARD_IDS[5]}"]`)?.textContent).toBe("#4000 다른 카드"));
    await act(async () => { resolveFirst({ number: 3465, title: "긴 카드 제목" }); await Promise.resolve(); });
    expect(q('[data-testid="process-detail-title"]')?.textContent).toBe("다른 규칙");
    expect(q(`[data-testid="process-affected-card-${CARD_IDS[0]}"]`)).toBeNull();
    expect(q(`[data-testid="process-affected-card-${CARD_IDS[5]}"]`)?.textContent).toBe("#4000 다른 카드");

    const callsBefore = api.getCardSummary.mock.calls.length;
    await click(q('[data-testid="process-rule-rule-a"]')!);
    await waitFor(() => expect(q(`[data-testid="process-affected-card-${CARD_IDS[0]}"]`)?.textContent).toBe("#3465 긴 카드 제목"));
    expect(api.getCardSummary.mock.calls.length).toBe(callsBefore);
  });

  it("restores setup_required and needs_review rules to healthy with state-specific inline confirm", async () => {
    const api = new FakeProcessApi();
    const setup = makeRule({ ruleId: "setup-rule", name: "설정 규칙", plane: "automation", healthState: "setup_required" });
    const setupHealthy = makeRule({ ruleId: "setup-rule", name: "설정 규칙", plane: "automation", healthState: "healthy" });
    const review = makeRule({
      ruleId: "review-rule", name: "검토 규칙", plane: "automation", healthState: "needs_review",
      lastFailedRunId: "run-review", lastError: "검토 필요", lastErrorAt: "2026-12-29T01:00:00Z",
    });
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "s", lane: "automation", rules: [setup, review] })] }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-rule-setup-rule"]')).toBeTruthy());
    await click(q('[data-testid="process-rule-setup-rule"]')!);
    expect(q('[data-testid="process-health-guidance"]')?.textContent).toBe("설정에서 규칙 설정을 보완한 뒤 아래에서 정상 상태로 되돌려 주세요.");
    const resetRow = q<HTMLButtonElement>('[data-testid="process-reset-open"]')!;
    expect(resetRow.textContent).toBe("정상으로 되돌리기");
    expect(resetRow.disabled).toBe(false);
    expect(q('[data-testid="process-detail"]')?.textContent).toContain("설정 보완 후 정상으로 되돌리기");
    await click(resetRow);
    expect(q('[data-testid="process-reset-confirm"]')?.getAttribute("aria-label")).toBe("설정 보완 후 정상으로 되돌리기");
    expect(q('[data-testid="process-reset-confirm"]')?.textContent).toContain("설정에서 규칙 설정을 보완한 뒤 정상 상태로 되돌릴까요? 이전 실패 실행 기록은 참고용으로 남습니다.");
    expect(q('[data-testid="process-reset-confirm-ok"]')?.textContent).toBe("정상으로 되돌리기");
    api.getProcessView.mockResolvedValueOnce(makeView({ stages: [makeStage({ id: "s", lane: "automation", rules: [setupHealthy, review] })] }));
    await click(q('[data-testid="process-reset-confirm-ok"]')!);
    expect(api.resetRuleHealth).toHaveBeenCalledWith("setup-rule");
    await waitFor(() => expect(q('[data-testid="process-detail"]')?.getAttribute("data-health")).toBe("healthy"));
    expect(q('[data-testid="process-reset-open"]')).toBeNull();
    expect(q('[data-testid="process-health-guidance"]')?.textContent).toBe("추가 조치가 필요하지 않습니다.");
    expect(api.views.get(GLOBAL_SCOPE)?.stages[0]?.rules[0]?.healthState).toBe("setup_required");

    await click(q('[data-testid="process-rule-review-rule"]')!);
    expect(q('[data-testid="process-health-guidance"]')?.textContent).toBe("설정에서 규칙을 검토한 뒤 아래에서 정상 상태로 되돌려 주세요.");
    expect(q('[data-testid="process-pas"]')).toBeTruthy();
    await click(q('[data-testid="process-reset-open"]')!);
    expect(q('[data-testid="process-reset-confirm"]')?.textContent).toContain("설정에서 규칙을 검토한 뒤 정상 상태로 되돌릴까요? 이전 실패 실행 기록은 참고용으로 남습니다.");
    expect(q('[data-testid="process-reset-confirm-ok"]')?.textContent).toBe("정상으로 되돌리기");
    api.getProcessView.mockResolvedValueOnce(makeView({
      stages: [makeStage({ id: "s", lane: "automation", rules: [setupHealthy, makeRule({ ruleId: "review-rule", name: "검토 규칙", plane: "automation", healthState: "healthy", lastFailedRunId: "run-review", lastError: "검토 필요", lastErrorAt: "2026-12-29T01:00:00Z" })] })],
    }));
    await click(q('[data-testid="process-reset-confirm-ok"]')!);
    expect(api.resetRuleHealth).toHaveBeenLastCalledWith("review-rule");
    await waitFor(() => expect(q('[data-testid="process-detail"]')?.getAttribute("data-health")).toBe("healthy"));
  });

  it("refreshes view and facade after closing settings without a loading flash, keeping selection and focus", async () => {
    const api = new FakeProcessApi();
    const rule = makeRule({ ruleId: "rule-edit", name: "편집 규칙", healthState: "healthy", lastError: "이전 오류", lastErrorAt: "2026-12-29T01:02:00Z" });
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "s", rules: [rule] })] }));
    api.facade.set(GLOBAL_SCOPE, [makeFacadeItem({ jobId: "job-old", title: "이전 작업" })]);
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-rule-rule-edit"]')).toBeTruthy());
    await click(q('[data-testid="process-rule-rule-edit"]')!);
    const opener = q<HTMLButtonElement>('[data-testid="process-edit-rule"]')!;
    opener.focus();
    await click(opener);
    await waitFor(() => expect(document.querySelector('[data-testid="config-modal"]')).toBeTruthy());
    api.views.set(GLOBAL_SCOPE, makeView({
      killSwitch: { global: true, folderStopped: false, active: true, guardProtectedCount: 0, automationPausedCount: 1 },
      stages: [makeStage({ id: "s", rules: [rule] })],
    }));
    api.facade.set(GLOBAL_SCOPE, [makeFacadeItem({ jobId: "job-new", title: "새 작업" })]);
    await click(document.querySelector<HTMLButtonElement>('[data-testid="config-close"]')!);
    await waitFor(() => expect(q('[data-testid="process-kill-banner"]')).toBeTruthy());
    await waitFor(() => expect(q('[data-testid="process-facade-row-job-new"]')).toBeTruthy());
    expect(q('[data-testid="process-facade-row-job-old"]')).toBeNull();
    expect(api.getProcessView).toHaveBeenCalledTimes(2);
    expect(api.getRecurringFacade).toHaveBeenCalledTimes(2);
    expect(q('[data-testid="process-loading"]')).toBeNull();
    expect(q('[data-testid="process-detail"]')?.textContent).toContain("편집 규칙");
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("switches folders, isolates facade failures with translated errors and retry, and handles load errors and 403", async () => {
    const api = new FakeProcessApi();
    api.folders = makeFolderList([{ id: "folder-a", name: "프로젝트 A" }]);
    api.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "g", lane: "guard", rules: [makeRule({ ruleId: "global-rule", name: "전체 규칙", plane: "guard" })] })] }));
    api.views.set("folder-a", makeView({ folderId: "folder-a", stages: [makeStage({ id: "a", rules: [makeRule({ ruleId: "folder-rule", name: "폴더 규칙" })] })] }));
    api.facade.set("folder-a", [makeFacadeItem({ jobId: "job-a", title: "폴더 작업" })]);
    api.getRecurringFacade.mockRejectedValueOnce(new ProcessViewApiError(503, "HTTP 503"));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-facade-error"]')).toBeTruthy());
    expect(q('[data-testid="process-flow"]')).toBeTruthy();
    expect(q('[data-testid="process-facade-error"]')?.textContent).toContain("서버에서 요청을 처리하지 못했습니다");
    expect(q('[data-testid="process-facade-error"]')?.textContent).not.toContain("HTTP 503");
    api.facade.set(GLOBAL_SCOPE, [makeFacadeItem({ jobId: "job-g", title: "전체 작업" })]);
    await click(q('[data-testid="process-facade-retry"]')!);
    await waitFor(() => expect(q('[data-testid="process-facade-row-job-g"]')).toBeTruthy());
    expect(q('[data-testid="process-facade-error"]')).toBeNull();

    await pickSelect(q<HTMLButtonElement>('button[aria-label="범위"]')!, "프로젝트 A");
    await waitFor(() => expect(q('[data-testid="process-rule-folder-rule"]')).toBeTruthy());
    expect(api.getProcessView).toHaveBeenLastCalledWith("folder-a");
    expect(q('[data-testid="process-facade-row-job-a"]')).toBeTruthy();

    const loadApi = new FakeProcessApi();
    loadApi.views.set(GLOBAL_SCOPE, makeView({ stages: [makeStage({ id: "s", rules: [makeRule()] })] }));
    loadApi.getProcessView.mockRejectedValueOnce(new ProcessViewApiError(503, "HTTP 503"));
    await view.render(<ProcessControlView key="load-error" api={loadApi as unknown as ProcessViewApi} />);
    await waitFor(() => expect(q('[data-testid="process-error"]')).toBeTruthy());
    expect(q('[data-testid="process-error"]')?.textContent).toContain("서버에서 요청을 처리하지 못했습니다");
    expect(q('[data-testid="process-error"]')?.textContent).not.toContain("HTTP 503");
    await click(q('[data-testid="process-retry"]')!);
    await waitFor(() => expect(q('[data-testid="process-flow"]')).toBeTruthy());

    const forbiddenApi = new FakeProcessApi();
    forbiddenApi.getProcessView.mockRejectedValue(new ProcessViewApiError(403, "Forbidden"));
    await view.render(<ProcessControlView key="forbidden" api={forbiddenApi as unknown as ProcessViewApi} />);
    await waitFor(() => expect(q('[data-testid="process-forbidden"]')).toBeTruthy());
    expect(q('[data-testid="process-forbidden"]')?.textContent).toContain("접근 권한이 없습니다");
    await click(q('[data-testid="process-back-home"]')!);
    expect(mocks.navigate).toHaveBeenCalledWith("/");
  });

  it("shows the empty state for a zero-rule projection that still contains the default seven stages", async () => {
    const api = new FakeProcessApi();
    api.views.set(GLOBAL_SCOPE, makeView({ stages: emptyDefaultStages(), unassignedRules: [] }));
    await mount(api);
    await waitFor(() => expect(q('[data-testid="process-empty"]')).toBeTruthy());
    expect(q('[data-testid="process-empty"]')?.textContent).toContain("표시할 규칙이 없습니다");
    expect(q('[data-testid="process-flow"]')).toBeNull();
    await click(q('[data-testid="process-empty-settings"]')!);
    await waitFor(() => expect(document.querySelector('[data-testid="config-modal"]')).toBeTruthy());
    expect(document.querySelector('[data-testid="config-modal"]')?.getAttribute("data-tab")).toBe("automation");
  });
});
