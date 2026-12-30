/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuleDefinition } from "../../lib/automation-api";
import { buttonByText, click, typeInto } from "../../tests/dom_test_helpers";
import {
  buttonIn, deferred, dialog, definition, diffDefinitionChanges, emitIntersect, FakeAutomation, makeRule, pickSelect, q, all,
  resetView, revision, rowByName, run, tab, view, waitUntil, setupDom, disposeDom, DraftHarness,
} from "./__tests__/automation-workspace-test-support";
import { AutomationWorkspace } from "./AutomationWorkspace";
import "./__tests__/automation-workspace-legacy-cases";
import "./__tests__/automation-p2-cases";

beforeEach(() => { vi.stubGlobal("PointerEvent", MouseEvent); setupDom(); });
afterEach(async () => { await disposeDom(); vi.unstubAllGlobals(); });

describe("AutomationWorkspace", () => {
  it("keeps unsaved editor input and scroll across rule tabs and confirms rule, create, and close navigation", async () => {
    const server = new FakeAutomation({ rules: [
      makeRule({ id: "rule-one", name: "첫 규칙", version: 3 }),
      makeRule({ id: "rule-two", name: "둘째 규칙", version: 1 }),
    ] });
    const onClose = vi.fn();
    await view.render(<DraftHarness request={server.request} onClose={onClose} />);
    await waitUntil(() => expect(q<HTMLInputElement>('input[aria-label="이름"]')?.value).toBe("첫 규칙"));
    const nameInput = () => q<HTMLInputElement>('input[aria-label="이름"]')!;
    const valueInput = () => q<HTMLInputElement>('input[aria-label="값"]')!;
    const advanced = () => q<HTMLDetailsElement>('[data-testid="automation-advanced"]')!;
    const detail = () => q<HTMLElement>('[data-testid="automation-detail"]')!;
    await typeInto(nameInput(), "임시 이름");
    await typeInto(valueInput(), "null, ci_fix, extra");
    await click(advanced().querySelector("summary")!);
    await typeInto(q<HTMLInputElement>('input[aria-label="쿨다운(초)"]')!, "7200");
    detail().scrollTop = 176;
    await click(tab("리비전"));
    await waitUntil(() => expect(all('[data-testid="automation-revision-row"]').length).toBeGreaterThan(0));
    await click(tab("실행 이력"));
    await waitUntil(() => expect(q('[data-testid="automation-runs-loading"]')).toBeNull());
    await click(tab("편집"));
    await waitUntil(() => { expect(nameInput().value).toBe("임시 이름"); });
    expect(valueInput().value).toBe("null, ci_fix, extra");
    expect(advanced().open).toBe(true);
    expect(q<HTMLInputElement>('input[aria-label="쿨다운(초)"]')!.value).toBe("7200");
    expect(detail().scrollTop).toBe(176);

    await click(rowByName("둘째 규칙"));
    await waitUntil(() => expect(buttonByText("계속 편집", view.container)).toBeTruthy());
    expect(nameInput().value).toBe("임시 이름");
    await click(buttonByText("계속 편집", view.container));
    await waitUntil(() => expect(buttonIn(view.container, "계속 편집")).toBeUndefined());
    await click(buttonByText("새 규칙", view.container));
    await waitUntil(() => expect(buttonByText("버리고 이동", view.container)).toBeTruthy());
    expect(q('[role="alert"]')!.textContent).toContain("새 규칙");
    await click(buttonByText("버리고 이동", view.container));
    await waitUntil(() => expect(buttonByText("만들기", view.container)).toBeTruthy());
    expect(nameInput().value).toBe("");
    await click(buttonByText("취소", view.container));
    await waitUntil(() => expect(nameInput().value).toBe("첫 규칙"));
    await typeInto(nameInput(), "저장할 이름");
    await click(buttonByText("닫기", view.container));
    await waitUntil(() => expect(buttonByText("저장하고 이동", view.container)).toBeTruthy());
    await click(buttonByText("계속 편집", view.container));
    expect(nameInput().value).toBe("저장할 이름");
    await click(buttonByText("닫기", view.container));
    await waitUntil(() => expect(buttonByText("저장하고 이동", view.container)).toBeTruthy());
    await click(buttonByText("저장하고 이동", view.container));
    await waitUntil(() => expect(onClose).toHaveBeenCalled());
    const put = server.calls.find(call => call.method === "PUT" && call.path.endsWith("/rules/rule-one"));
    expect(put?.body).toMatchObject({ expectedVersion: 3, name: "저장할 이름" });
  });

  it("keeps the remaining condition value in sync and changes nested group combinators", async () => {
    const definitionWithConditions: RuleDefinition = {
      ...definition(),
      when: { and: [
        { fact: "card.status", op: "eq", value: "a" },
        { fact: "card.status", op: "eq", value: "b" },
      ] },
    };
    const server = new FakeAutomation({ rules: [makeRule({
      id: "rule-conditions", name: "조건 규칙", revision: revision({ definition: definitionWithConditions }),
    })] });
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(all<HTMLInputElement>('input[aria-label="값"]').length).toBe(2));
    const removeButtons = all<HTMLButtonElement>('button[aria-label="조건 삭제"]');
    expect(removeButtons.length).toBe(2);
    await click(removeButtons[0]!);
    await waitUntil(() => expect(all<HTMLInputElement>('input[aria-label="값"]').length).toBe(1));
    expect(q<HTMLInputElement>('input[aria-label="값"]')!.value).toBe("b");
    const preview = q('[data-testid="automation-json-preview"]')!.textContent!;
    expect(preview).toContain('"value": "b"');
    expect(preview).not.toContain('"value": "a"');
    await click(buttonByText("그룹 추가", view.container));
    const nested = () => q<HTMLElement>('.automation-predicate-group[data-depth="1"]')!;
    expect(nested()).toBeTruthy();
    const nestedCombo = () => nested().querySelector<HTMLButtonElement>('button[aria-label="조건 결합"]')!;
    expect(nestedCombo()).toBeTruthy();
    await pickSelect(nestedCombo(), "일치하지 않음");
    await waitUntil(() => expect(nestedCombo().textContent).toContain("일치하지 않음"));
    expect(q('[data-testid="automation-json-preview"]')!.textContent).toMatch(/"not"\s*:\s*\{/);
    expect(buttonIn(nested(), "조건 추가")).toBeTruthy();
    expect(buttonIn(nested(), "그룹 추가")).toBeTruthy();
  });

  it("shows unmapped 422 paths in the summary and maps known action and trigger fields", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-422", name: "검증 규칙", version: 4 })] });
    server.intercept = (method, path) => {
      if (method !== "PUT" || !path.endsWith("/rules/rule-422")) return undefined;
      return Response.json({ detail: "Invalid rule definition", errors: [
        { path: "trigger.id", message: "트리거 ID 오류" },
        { path: "then.0.linkType", message: "링크 종류 오류" },
        { path: "custom.unknown", message: "알 수 없는 경로" },
      ] }, { status: 422 });
    };
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(q('input[aria-label="트리거 ID"]')).toBeTruthy());
    await click(buttonByText("저장", view.container));
    await waitUntil(() => expect(q('[data-testid="automation-form-errors"]')).toBeTruthy());
    const summary = q('[data-testid="automation-form-errors"]')!.textContent!;
    expect(summary).toContain("trigger.id");
    expect(summary).toContain("트리거 ID 오류");
    expect(summary).toContain("then.0.linkType");
    expect(summary).toContain("링크 종류 오류");
    expect(summary).toContain("custom.unknown");
    expect(summary).toContain("알 수 없는 경로");
    await waitUntil(() => {
      expect(q('[data-error-path="definition.trigger.id"]')!.textContent).toContain("트리거 ID 오류");
      expect(q('[data-error-path="definition.then.0.linkType"]')!.textContent).toContain("링크 종류 오류");
    });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("트리거 ID");
  });

  it("moves focus into kill switch and archive confirmations and restores it on cancel or completion", async () => {
    const server = new FakeAutomation({ rules: [
      makeRule({ id: "rule-first", name: "첫 규칙", version: 2 }),
      makeRule({ id: "rule-second", name: "둘째 규칙", version: 1 }),
    ] });
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(rowByName("첫 규칙")).toBeTruthy());
    const killSwitch = () => q<HTMLButtonElement>('[role="switch"][aria-label="전체 자동화 중지"]')!;
    await click(killSwitch());
    await waitUntil(() => expect(dialog()).toBeTruthy());
    await waitUntil(() => expect(document.activeElement).toBe(dialog()!.querySelector("textarea")));
    await click(buttonIn(dialog()!, "취소")!);
    await waitUntil(() => expect(dialog()).toBeNull());
    await waitUntil(() => expect(document.activeElement).toBe(killSwitch()));
    await click(killSwitch());
    await waitUntil(() => expect(dialog()).toBeTruthy());
    await typeInto(dialog()!.querySelector("textarea")!, "점검");
    await click(buttonIn(dialog()!, "정지")!);
    await waitUntil(() => expect(server.calls.some(call => call.method === "PUT" && call.path.endsWith("/kill-switch"))).toBe(true));
    await waitUntil(() => expect(killSwitch().getAttribute("aria-checked")).toBe("true"));
    await waitUntil(() => expect(document.activeElement).toBe(killSwitch()));

    const archive = () => buttonByText("규칙 보관", view.container);
    await click(archive());
    const confirm = () => q<HTMLElement>('[data-testid="automation-archive-confirm"]');
    await waitUntil(() => expect(confirm()).toBeTruthy());
    await waitUntil(() => expect(document.activeElement).toBe(buttonIn(confirm()!, "취소")));
    await click(buttonIn(confirm()!, "취소")!);
    await waitUntil(() => expect(confirm()).toBeNull());
    await waitUntil(() => expect(document.activeElement).toBe(archive()));
    await click(archive());
    await waitUntil(() => expect(confirm()).toBeTruthy());
    await click(buttonIn(confirm()!, "보관")!);
    await waitUntil(() => expect(server.calls.some(call => call.method === "DELETE" && call.path.endsWith("/rules/rule-first"))).toBe(true));
    await waitUntil(() => expect(rowByName("첫 규칙")).toBeFalsy());
    await waitUntil(() => expect(document.activeElement).toBe(rowByName("둘째 규칙")));
  });

  it("keeps the run filter while loading an empty result and auto-loads with retry", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-empty-runs", name: "빈 실행 규칙" })] });
    const pendingEmpty = deferred<Response>();
    server.runs = [];
    server.intercept = (method, path, params) => {
      if (method === "GET" && path.endsWith("/runs") && params.state === "suppressed") return pendingEmpty.promise;
      return undefined;
    };
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(rowByName("빈 실행 규칙")).toBeTruthy());
    await click(tab("실행 이력"));
    await waitUntil(() => expect(q('[data-testid="automation-runs-loading"]')).toBeNull());
    const filter = () => q<HTMLButtonElement>('[aria-label="실행 상태 필터"]')!;
    expect(filter()).toBeTruthy();
    await pickSelect(filter(), "억제됨");
    await waitUntil(() => expect(server.calls.some(call => call.path.endsWith("/runs") && call.params.state === "suppressed")).toBe(true));
    await waitUntil(() => expect(q('[data-testid="automation-runs-loading"]')).toBeTruthy());
    expect(filter().textContent).toContain("억제됨");
    pendingEmpty.resolve(Response.json({ runs: [], nextCursor: null }));
    await waitUntil(() => expect(q('[data-testid="automation-runs-loading"]')).toBeNull());
    expect(filter().textContent).toContain("억제됨");

    await resetView();
    const server2 = new FakeAutomation({ rules: [makeRule({ id: "rule-auto", name: "자동 로드 규칙" })] });
    server2.runs = [run({ runId: "run-a" })];
    server2.extraRuns = [run({ runId: "run-c", state: "completed", suppressReason: null })];
    let failOnce = true;
    server2.intercept = (method, path, params) => {
      if (method === "GET" && path.endsWith("/runs") && params.cursor === "cursor-1" && failOnce) {
        failOnce = false;
        return Response.json({ detail: "cursor failed" }, { status: 500 });
      }
      return undefined;
    };
    await view.render(<AutomationWorkspace mode="global" request={server2.request} />);
    await waitUntil(() => expect(rowByName("자동 로드 규칙")).toBeTruthy());
    await click(tab("실행 이력"));
    await waitUntil(() => expect(q('[data-run-id="run-a"]')).toBeTruthy());
    await waitUntil(() => expect(q('[data-testid="automation-runs-autoloader"]')).toBeTruthy());
    await emitIntersect();
    await waitUntil(() => expect(q('[data-testid="automation-runs-autoloader"] button')).toBeTruthy());
    expect(q('[data-testid="automation-runs-autoloader"] [role="status"]')?.textContent).toBe("실행 이력을 더 불러오지 못했습니다.");
    expect(q('[data-testid="automation-runs-autoloader"]')!.textContent).not.toContain("run-c");
    await click(q<HTMLButtonElement>('[data-testid="automation-runs-autoloader"] button')!);
    await waitUntil(() => expect(q('[data-run-id="run-c"]')).toBeTruthy());
  });

  it("syncs a restored revision definition, name, and description into the mounted editor", async () => {
    const beforeDefinition: RuleDefinition = {
      ...definition(),
      cooldownSeconds: 600,
      when: { fact: "card.status", op: "eq", value: "before" },
    };
    const restoredDefinition: RuleDefinition = {
      ...definition(),
      cooldownSeconds: 1800,
      maxPerDay: 5,
      when: { fact: "card.status", op: "eq", value: "restored" },
    };
    const rule = makeRule({
      id: "rule-restore", name: "복원 전 이름", description: "복원 전 설명", version: 2, activeRevisionId: "rev-2",
      revision: revision({ ruleId: "rule-restore", revisionId: "rev-2", revisionNo: 2, definition: beforeDefinition }),
    });
    const server = new FakeAutomation({ rules: [rule] });
    server.revisions = [
      revision({ ruleId: "rule-restore", revisionId: "rev-2", revisionNo: 2, definition: beforeDefinition }),
      revision({ ruleId: "rule-restore", revisionId: "rev-1", revisionNo: 1, definition: restoredDefinition }),
    ];
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(q<HTMLInputElement>('input[aria-label="이름"]')?.value).toBe("복원 전 이름"));
    await click(tab("리비전"));
    const restoreRow = () => q<HTMLElement>('[data-revision-id="rev-1"]');
    await waitUntil(() => expect(restoreRow()).toBeTruthy());
    server.rules = server.rules.map(item => item.id === "rule-restore" ? { ...item, name: "복원한 이름", description: "복원한 설명" } : item);
    await click(buttonIn(restoreRow()!, "복원")!);
    await waitUntil(() => expect(server.calls.some(call => call.method === "POST" && call.path.endsWith("/revisions/rev-1/activate"))).toBe(true));
    await waitUntil(() => expect(q<HTMLInputElement>('input[aria-label="이름"]')?.value).toBe("복원한 이름"));
    await click(tab("편집"));
    expect(q<HTMLInputElement>('input[aria-label="이름"]')!.value).toBe("복원한 이름");
    expect(q<HTMLTextAreaElement>('textarea[aria-label="설명"]')!.value).toBe("복원한 설명");
    const preview = q('[data-testid="automation-json-preview"]')!.textContent!;
    expect(preview).toContain('"value": "restored"');
    expect(preview).toContain('"cooldownSeconds": 1800');
    expect(preview).toContain('"maxPerDay": 5');
    expect(preview).not.toContain('"value": "before"');
  });
});

it("names the archive target and closes confirmation when switching rules", async () => {
  const server = new FakeAutomation({ rules: [makeRule({ id: "a", name: "첫 규칙" }), makeRule({ id: "b", name: "둘째 규칙" })] });
  await view.render(<AutomationWorkspace mode="global" request={server.request} />);
  await waitUntil(() => expect(rowByName("첫 규칙")).toBeTruthy());
  await click(buttonByText("규칙 보관", view.container));
  const panel = () => q('[data-testid="automation-archive-confirm"]');
  const message = panel()?.textContent;
  await click(rowByName("둘째 규칙"));
  expect(panel()).toBeNull();
  expect(message).toContain("첫 규칙");
});

it.each(["restore", "conflict"])("discards to the latest server revision after %s", async path => {
  const rule = makeRule({ id: "rule-a", name: "원본", version: 2, activeRevisionId: "rev-2" });
  const latest = revision({ ruleId: rule.id, revisionId: "rev-1", revisionNo: 1, definition: { ...definition(), cooldownSeconds: 1700 } });
  const server = new FakeAutomation({ rules: [rule] });
  server.revisions = [latest];
  const close = vi.fn();
  await view.render(<DraftHarness request={server.request} onClose={close} />);
  const name = () => q<HTMLInputElement>('input[aria-label="이름"]')!;
  await waitUntil(() => expect(name()?.value).toBe("원본"));
  await typeInto(name(), "초안");
  server.rules = [{ ...rule, name: "최신", description: "최신 설명", version: 3, revision: latest }];
  if (path === "restore") {
    await click(tab("리비전"));
    await waitUntil(() => expect(q('[data-revision-id="rev-1"]')).toBeTruthy());
    await click(buttonIn(q<HTMLElement>('[data-revision-id="rev-1"]')!, "복원")!);
  } else {
    server.intercept = method => method === "PUT" ? Response.json({}, { status: 409 }) : undefined;
    await click(buttonByText("저장", view.container));
  }
  await waitUntil(() => expect(rowByName("최신")).toBeTruthy());
  await click(tab("편집"));
  expect(name().value).toBe("초안");
  await click(buttonByText("취소", view.container));
  expect(name().value).toBe("최신");
  expect(q<HTMLTextAreaElement>('textarea[aria-label="설명"]')!.value).toBe("최신 설명");
  expect(q('[data-testid="automation-json-preview"]')!.textContent).toContain('"cooldownSeconds": 1700');
  server.intercept = () => undefined;
  await typeInto(name(), "저장본");
  await click(buttonByText("저장", view.container));
  await waitUntil(() => expect(rowByName("저장본")).toBeTruthy());
  await click(buttonByText("닫기", view.container));
  expect(close).toHaveBeenCalled();
});

it("keeps a folder binding draft across narrow detail navigation", async () => {
  const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(390);
  try {
    const server = new FakeAutomation({ rules: [makeRule({ id: "a", name: "첫 규칙" })] });
    await view.render(<AutomationWorkspace mode="folder" folderId="folder-a" request={server.request} />);
    const select = () => q<HTMLButtonElement>('[aria-label="분류 에이전트"]')!;
    await waitUntil(() => expect(select()).toBeTruthy());
    await pickSelect(select(), "분류 프로필");
    await click(rowByName("첫 규칙"));
    expect(select()).toBeNull();
    await click(q<HTMLButtonElement>('[data-testid="automation-back"]')!);
    await waitUntil(() => expect(select()?.textContent).toContain("분류 프로필"));
  } finally { width.mockRestore(); }
});

it("distinguishes Guard protection from Automation pause during kill switch and switches list filters", async () => {
  const server = new FakeAutomation({
    rules: [
      makeRule({
        id: "rule-guard", name: "Guard 규칙", plane: "guard", enabled: true,
        revision: revision({ definition: { ...definition(), plane: "guard", mode: "live" } }),
      }),
      makeRule({
        id: "rule-guard-off", name: "꺼진 Guard 규칙", plane: "guard", enabled: false,
        revision: revision({ definition: { ...definition(), plane: "guard", mode: "live" } }),
      }),
      makeRule({
        id: "rule-shadow-guard", name: "Shadow Guard 규칙", plane: "guard", enabled: true,
        revision: revision({ definition: { ...definition(), plane: "guard", mode: "shadow" } }),
      }),
      makeRule({
        id: "rule-shadow-auto", name: "Shadow Automation 규칙", plane: "automation", enabled: true,
        revision: revision({ definition: { ...definition(), mode: "shadow" } }),
      }),
      makeRule({ id: "rule-auto", name: "자동화 규칙", plane: "automation", enabled: true }),
      makeRule({
        id: "rule-pending", name: "제안 대기 규칙", plane: "automation", enabled: true,
        pendingProposalCount: 1, latestProposal: revision({ status: "proposed", revisionId: "rev-p" }),
      }),
      makeRule({ id: "rule-off", name: "비활성 규칙", plane: "automation", enabled: false }),
    ],
    kill: { version: 3, global: true, folders: [], folderEntries: {}, guardProtectedCount: 2, automationPausedCount: 3, guardUnaffected: true },
  });
  await view.render(<AutomationWorkspace mode="global" request={server.request} />);
  await waitUntil(() => expect(rowByName("Guard 규칙")).toBeTruthy());
  const bar = q<HTMLElement>('[data-testid="automation-kill-switch"]')!;
  expect(bar.textContent).toContain("비동기 반응(Automation)만 중단하고 동기 Guard는 보호를 유지합니다");
  expect(bar.textContent).toContain("Guard 보호 중");
  expect(bar.textContent).toContain("Automation 일시 정지");
  const stateGroups = [...bar.querySelectorAll<HTMLElement>(".automation-kill-state-group")];
  expect(stateGroups.length).toBe(2);
  expect(stateGroups[0]!.textContent).toContain("2개");
  expect(stateGroups[0]!.textContent).not.toContain("유지합니다");
  expect(stateGroups[1]!.textContent).toContain("3개");
  expect(stateGroups[1]!.textContent).not.toContain("정지됩니다");
  expect(rowByName("Guard 규칙").textContent).toContain("보호 중");
  expect(rowByName("자동화 규칙").textContent).toContain("일시 정지");
  expect(rowByName("자동화 규칙").textContent).not.toContain("보호 중");
  expect(rowByName("꺼진 Guard 규칙").textContent).toContain("비활성");
  expect(rowByName("꺼진 Guard 규칙").textContent).not.toContain("보호 중");
  expect(rowByName("Shadow Guard 규칙").textContent).toContain("보호 중");
  expect(rowByName("Shadow Guard 규칙").textContent).not.toContain("일시 정지");
  expect(rowByName("Shadow Automation 규칙").textContent).toContain("일시 정지");
  expect(rowByName("Shadow Automation 규칙").textContent).not.toContain("보호 중");
  expect(rowByName("비활성 규칙").textContent).not.toContain("일시 정지");
  expect(rowByName("제안 대기 규칙").textContent).toContain("승인 대기");
  expect(rowByName("제안 대기 규칙").textContent).toContain("일시 정지");

  const badges = () => q<HTMLElement>('[data-testid="automation-rule-badges"]')!;
  await click(rowByName("꺼진 Guard 규칙"));
  await waitUntil(() => expect(badges().textContent).toContain("비활성"));
  expect(badges().textContent).not.toContain("보호 중");
  await click(rowByName("Shadow Guard 규칙"));
  await waitUntil(() => expect(badges().textContent).toContain("Guard"));
  expect(badges().textContent).toContain("보호 중");
  expect(badges().textContent).not.toContain("일시 정지");
  await click(rowByName("Shadow Automation 규칙"));
  await waitUntil(() => expect(badges().textContent).toContain("Automation"));
  expect(badges().textContent).toContain("일시 정지");
  expect(badges().textContent).not.toContain("보호 중");
  await click(rowByName("Guard 규칙"));
  await waitUntil(() => expect(badges().textContent).toContain("보호 중"));

  const filters = () => q<HTMLElement>('[data-testid="automation-rule-filters"]')!;
  expect(filters().textContent).toContain("승인 대기");
  await click(buttonIn(filters(), "Guard")!);
  await waitUntil(() => expect(rowByName("자동화 규칙") as HTMLButtonElement | undefined).toBeUndefined());
  expect(rowByName("Guard 규칙")).toBeTruthy();
  expect(rowByName("Shadow Guard 규칙")).toBeTruthy();
  await click(buttonIn(filters(), "Automation")!);
  await waitUntil(() => expect(rowByName("자동화 규칙")).toBeTruthy());
  expect(rowByName("Guard 규칙") as HTMLButtonElement | undefined).toBeUndefined();
  expect(rowByName("제안 대기 규칙")).toBeTruthy();
  await click(buttonIn(filters(), "승인 대기")!);
  await waitUntil(() => expect(rowByName("자동화 규칙") as HTMLButtonElement | undefined).toBeUndefined());
  expect(rowByName("제안 대기 규칙")).toBeTruthy();
  await click(buttonIn(filters(), "비활성")!);
  await waitUntil(() => expect(rowByName("비활성 규칙")).toBeTruthy());
  expect(rowByName("제안 대기 규칙") as HTMLButtonElement | undefined).toBeUndefined();
  await click(buttonIn(filters(), "전체")!);
  await waitUntil(() => expect(all("[data-settings-list-row]").length).toBe(7));
});

it("compares a proposed revision, blocks approval on base conflict, rechecks the latest change and approves or rejects", async () => {
  const base = revision({
    revisionId: "rev-2", revisionNo: 2, status: "approved",
    definition: { ...definition(), cooldownSeconds: 600, processStage: "closing" },
  });
  const proposal = revision({
    revisionId: "rev-3", revisionNo: 3, status: "proposed", baseRevisionId: "rev-2",
    definition: {
      ...definition(), cooldownSeconds: 1800, plane: "guard", mode: "shadow", processStage: "review",
      requireApproval: true, trigger: { id: "failures", type: "event", event: "card.status_entered" },
      when: { fact: "card.status", op: "eq", value: "done" },
      then: [{ type: "deny", guidance: "검수로 이동하세요" }],
    },
  });
  const otherProposal = revision({
    revisionId: "rev-9", revisionNo: 9, status: "proposed", baseRevisionId: "rev-2",
    definition: {
      ...definition(), cooldownSeconds: 600, maxPerDay: 12, onUnknown: "allow",
      trigger: { ...definition().trigger, threshold: 5 } as RuleDefinition["trigger"],
    },
  });
  const external4 = revision({
    revisionId: "rev-4", revisionNo: 4, status: "approved",
    definition: { ...base.definition, cooldownSeconds: 2400, maxPerDay: 7 },
  });
  const external5 = revision({
    revisionId: "rev-5", revisionNo: 5, status: "approved",
    definition: { ...base.definition, cooldownSeconds: 3000, maxPerDay: 9 },
  });
  const rule = makeRule({
    id: "rule-prop", name: "제안 규칙", version: 5, activeRevisionId: "rev-2", revision: base,
    latestProposal: proposal, pendingProposalCount: 2,
  });
  const server = new FakeAutomation({ rules: [rule] });
  server.revisions = [otherProposal, proposal, base];
  let diffCalls = 0;
  let approveCalls = 0;
  let rejectCalls = 0;
  let activeExternal = external4;
  const diffChanges = diffDefinitionChanges(base.definition, proposal.definition);
  const conflictDiff = () => Response.json({
    revision: proposal, baseRevision: base, currentActiveRevision: activeExternal, baseConflict: true,
    changes: diffChanges,
  });
  server.intercept = (method, path) => {
    if (method === "GET" && path.endsWith("/revisions/rev-3/diff")) {
      diffCalls += 1;
      if (approveCalls === 0) {
        return Response.json({
          revision: proposal, baseRevision: base, currentActiveRevision: base, baseConflict: false,
          changes: diffChanges,
        });
      }
      return conflictDiff();
    }
    if (method === "POST" && path.endsWith("/revisions/rev-3/approve")) {
      approveCalls += 1;
      if (approveCalls === 1) {
        activeExternal = external4;
        server.revisions = [external4, proposal, base, otherProposal];
        server.rules = server.rules.map(item => item.id === rule.id
          ? { ...item, activeRevisionId: "rev-4", version: 6, revision: external4 } : item);
        return Response.json({
          error: "BASE_REVISION_CONFLICT", detail: "기준 리비전이 바뀌었습니다.",
          baseRevisionId: "rev-2", currentActiveRevisionId: "rev-4",
        }, { status: 409 });
      }
      if (approveCalls === 2) {
        activeExternal = external5;
        server.revisions = [external5, external4, proposal, base, otherProposal];
        server.rules = server.rules.map(item => item.id === rule.id
          ? { ...item, activeRevisionId: "rev-5", version: 7, revision: external5 } : item);
        return Response.json({
          error: "BASE_REVISION_CONFLICT", detail: "기준 리비전이 바뀌었습니다.",
          baseRevisionId: "rev-4", currentActiveRevisionId: "rev-5",
        }, { status: 409 });
      }
    }
    if (method === "POST" && path.endsWith("/revisions/rev-9/reject")) {
      rejectCalls += 1;
      if (rejectCalls === 1) return Response.json({ detail: "reject down" }, { status: 500 });
    }
    return undefined;
  };
  await view.render(<AutomationWorkspace mode="global" request={server.request} />);
  await waitUntil(() => expect(rowByName("제안 규칙")).toBeTruthy());
  await click(tab("리비전"));
  const row = (id: string) => q<HTMLElement>(`[data-revision-id="${id}"]`)!;
  await waitUntil(() => expect(row("rev-3").getAttribute("data-proposed")).toBe("true"));
  expect(all('[data-testid="automation-revision-row"]')[0]!.getAttribute("data-revision-id")).not.toBe("rev-1");
  await click(buttonIn(row("rev-3"), "전후 비교")!);
  const diffPanel = () => q<HTMLElement>('[data-testid="automation-proposal-diff"]')!;
  await waitUntil(() => expect(diffPanel()).toBeTruthy());
  expect(diffPanel().textContent).toContain("기준 리비전 v2");
  expect(diffPanel().textContent).toContain("현재 v2");
  expect(diffPanel().textContent).toContain("실행 평면");
  expect(diffPanel().textContent).toContain("Automation(비동기 반응)");
  expect(diffPanel().textContent).toContain("Guard(동기 보호)");
  expect(diffPanel().textContent).toContain("트리거");
  expect(diffPanel().textContent).toContain("임계값: 3");
  expect(diffPanel().textContent).toContain("기간: 30일");
  expect(diffPanel().textContent).toContain("카드 작업 실패");
  expect(diffPanel().textContent).toContain("카드 이벤트");
  expect(diffPanel().textContent).toContain("카드 상태 진입");
  expect(diffPanel().textContent).toContain("실행 모드");
  expect(diffPanel().textContent).toContain("실시간 실행");
  expect(diffPanel().textContent).toContain("Shadow(비교만)");
  expect(diffPanel().textContent).toContain("조건");
  expect(diffPanel().textContent).toContain("연결된 카드 관계 목록에 포함 null, ci_fix");
  expect(diffPanel().textContent).toContain("카드 상태 같음 done");
  expect(diffPanel().textContent).toContain("승인 필요");
  expect(diffPanel().textContent).toContain("연결 업무 단계");
  expect(diffPanel().textContent).toContain("마감");
  expect(diffPanel().textContent).toContain("검수");
  expect(diffPanel().textContent).toContain("액션");
  expect(diffPanel().textContent).toContain("연결 카드 만들기");
  expect(diffPanel().textContent).toContain("거부");
  expect(diffPanel().textContent).toContain("검수로 이동하세요");
  expect(diffPanel().textContent).toContain("쿨다운(초)");
  expect(diffPanel().textContent).toContain("600초");
  expect(diffPanel().textContent).toContain("1800초");
  expect(diffPanel().textContent).not.toContain("값 없음");
  expect(diffPanel().textContent).not.toContain("scopeKind");
  expect(diffPanel().textContent).not.toContain("card.status");
  expect(diffPanel().textContent).not.toContain("definition.");
  expect(all(".automation-diff-change").length).toBe(8);
  expect(diffPanel().querySelectorAll("pre[data-v3-selectable-content]").length).toBeGreaterThan(0);

  const approveButton = () => q<HTMLButtonElement>('[data-testid="automation-proposal-approve"]')!;
  const confirm = () => q<HTMLElement>('[data-testid="automation-decision-confirm"]');
  await click(approveButton());
  await waitUntil(() => expect(confirm()).toBeTruthy());
  const approveText = () => confirm()!.querySelector<HTMLTextAreaElement>('textarea[aria-label="승인 사유"]')!;
  await waitUntil(() => expect(document.activeElement).toBe(approveText()));
  await typeInto(approveText(), "확인");
  await click(q<HTMLButtonElement>('[data-testid="automation-decision-confirm-submit"]')!);
  const conflictBox = () => q<HTMLElement>('[data-testid="automation-proposal-conflict"]');
  await waitUntil(() => expect(conflictBox()).toBeTruthy());
  await waitUntil(() => expect(diffPanel().textContent).toContain("현재 v4"));
  expect(conflictBox()!.textContent).toContain("기준 리비전이 바뀌어 승인할 수 없습니다. 최신 변경분을 다시 확인하세요.");
  expect(approveButton().disabled).toBe(true);
  expect(diffPanel().textContent).toContain("현재 활성 판(v4)과 제안을 비교합니다.");
  expect(diffPanel().textContent).toContain("변경 전 · 현재 활성 판 v4");
  expect(diffPanel().textContent).toContain("2400초");
  expect(diffPanel().textContent).toContain("1800초");
  expect(diffPanel().textContent).toContain("하루 7회");
  expect(diffPanel().textContent).toContain("하루 10회");
  expect(diffPanel().textContent).not.toContain("600초");
  expect(all(".automation-diff-change").length).toBe(9);
  const recheck = () => q<HTMLButtonElement>('[data-testid="automation-proposal-recheck"]')!;
  await waitUntil(() => expect(document.activeElement).toBe(recheck()));
  await click(recheck());
  await waitUntil(() => expect(diffCalls).toBe(3));
  await waitUntil(() => expect(conflictBox()).toBeNull());
  expect(approveButton().disabled).toBe(false);
  expect(diffPanel().textContent).toContain("기준 리비전 v2");
  expect(diffPanel().textContent).toContain("현재 v4");
  expect(diffPanel().textContent).toContain("변경 전 · 현재 활성 판 v4");
  expect(diffPanel().textContent).toContain("2400초");
  expect(diffPanel().textContent).not.toContain("600초");
  await waitUntil(() => expect(q('[data-testid="automation-proposal-notice"]')?.textContent).toContain("현재 v4 기준으로 다시 확인했습니다."));
  await waitUntil(() => expect(document.activeElement?.getAttribute("data-testid")).toBe("automation-proposal-notice"));

  await click(approveButton());
  await waitUntil(() => expect(confirm()).toBeTruthy());
  await typeInto(approveText(), "최신 기준으로 승인");
  await click(q<HTMLButtonElement>('[data-testid="automation-decision-confirm-submit"]')!);
  await waitUntil(() => expect(approveCalls).toBe(2));
  await waitUntil(() => expect(diffPanel().textContent).toContain("현재 v5"));
  expect(conflictBox()).toBeTruthy();
  expect(approveButton().disabled).toBe(true);
  expect(diffPanel().textContent).toContain("현재 활성 판(v5)과 제안을 비교합니다.");
  expect(diffPanel().textContent).toContain("변경 전 · 현재 활성 판 v5");
  expect(diffPanel().textContent).toContain("3000초");
  expect(diffPanel().textContent).toContain("하루 9회");
  expect(diffPanel().textContent).not.toContain("2400초");
  await waitUntil(() => expect(document.activeElement).toBe(recheck()));
  await click(recheck());
  await waitUntil(() => expect(diffCalls).toBe(5));
  await waitUntil(() => expect(conflictBox()).toBeNull());
  await waitUntil(() => expect(diffPanel().textContent).toContain("현재 v5"));
  expect(approveButton().disabled).toBe(false);
  await click(approveButton());
  await waitUntil(() => expect(confirm()).toBeTruthy());
  await typeInto(approveText(), "최신 기준으로 승인");
  await click(q<HTMLButtonElement>('[data-testid="automation-decision-confirm-submit"]')!);
  await waitUntil(() => expect(server.calls.some(call => call.method === "POST" && call.path.endsWith("/revisions/rev-3/approve"))).toBe(true));
  const approveCallsMade = server.calls.filter(call => call.method === "POST" && call.path.endsWith("/revisions/rev-3/approve"));
  expect(approveCallsMade[0]!.body).toEqual({ expectedBaseRevisionId: "rev-2", reason: "확인" });
  expect(approveCallsMade[1]!.body).toEqual({ expectedBaseRevisionId: "rev-4", acknowledgeBaseConflict: true, reason: "최신 기준으로 승인" });
  expect(approveCallsMade[2]!.body).toEqual({ expectedBaseRevisionId: "rev-5", acknowledgeBaseConflict: true, reason: "최신 기준으로 승인" });
  await waitUntil(() => expect(q('[data-revision-id="rev-3"]')!.textContent).toContain("현재 활성"));
  await waitUntil(() => expect(document.activeElement?.getAttribute("data-testid")).toBe("automation-revision-notice"));

  const rejectRow = () => q<HTMLElement>('[data-revision-id="rev-9"]')!;
  await waitUntil(() => expect(buttonIn(rejectRow(), "전후 비교")).toBeTruthy());
  await click(buttonIn(rejectRow(), "전후 비교")!);
  await waitUntil(() => expect(q<HTMLButtonElement>('[data-testid="automation-proposal-reject"]')).toBeTruthy());
  await waitUntil(() => expect(diffPanel().textContent).toContain("현재 활성 판(v3)과 제안을 비교합니다."));
  expect(diffPanel().textContent).toContain("변경 전 · 현재 활성 판 v3");
  expect(diffPanel().textContent).toContain("임계값: 5");
  expect(diffPanel().textContent).toContain("기간: 30일");
  expect(diffPanel().textContent).toContain("쿨다운(초)");
  expect(diffPanel().textContent).toContain("1800초");
  expect(diffPanel().textContent).toContain("600초");
  expect(diffPanel().textContent).toContain("일일 최대 실행");
  expect(diffPanel().textContent).toContain("하루 10회");
  expect(diffPanel().textContent).toContain("하루 12회");
  const unknownDiff = () => diffPanel().querySelector<HTMLElement>('.automation-diff-change[data-field="onUnknown"]')!;
  expect(unknownDiff().textContent).toContain("판정 불가 시");
  expect(unknownDiff().querySelectorAll("pre")[0]!.textContent).toBe("허용 (기본값)");
  expect(unknownDiff().querySelectorAll("pre")[1]!.textContent).toBe("허용");
  await click(q<HTMLButtonElement>('[data-testid="automation-proposal-reject"]')!);
  await waitUntil(() => expect(confirm()).toBeTruthy());
  const rejectText = () => confirm()!.querySelector<HTMLTextAreaElement>('textarea[aria-label="거절 사유"]')!;
  await waitUntil(() => expect(document.activeElement).toBe(rejectText()));
  await typeInto(rejectText(), "불필요");
  await click(q<HTMLButtonElement>('[data-testid="automation-decision-confirm-submit"]')!);
  await waitUntil(() => expect(q('[data-testid="automation-proposal-error"]')).toBeTruthy());
  expect(q('[data-testid="automation-proposal-error"]')!.textContent).toContain("reject down");
  expect(confirm()).toBeTruthy();
  expect(rejectText().value).toBe("불필요");
  await waitUntil(() => expect(document.activeElement?.getAttribute("data-testid")).toBe("automation-proposal-error"));
  await click(q<HTMLButtonElement>('[data-testid="automation-decision-confirm-submit"]')!);
  await waitUntil(() => expect(server.calls.some(call => call.method === "POST" && call.path.endsWith("/revisions/rev-9/reject"))).toBe(true));
  const rejectCallsMade = server.calls.filter(call => call.method === "POST" && call.path.endsWith("/revisions/rev-9/reject"));
  expect(rejectCallsMade[rejectCallsMade.length - 1]!.body).toEqual({ reason: "불필요" });
  await waitUntil(() => expect(q('[data-revision-id="rev-9"]')!.textContent).toContain("반려됨"));
});

it("runs a simulation scenario, shows four stages and retries after failure", async () => {
  const server = new FakeAutomation({ rules: [makeRule({ id: "rule-sim", name: "시뮬레이션 규칙" })] });
  const pending = deferred<Response>();
  let simulateCalls = 0;
  server.simulation = {
    evaluatedAt: "2026-12-30T00:00:00Z", eventType: "card.work_failed", killSwitchActive: false,
    results: [{
      ruleId: "rule-sim", ruleName: "시뮬레이션 규칙", plane: "automation", enabled: true, decision: "match", matched: true,
      guardProtected: false, factsEvaluated: 1,
      predicateTrace: [
        { fact: "card.linkedAs", op: "in", expected: [null, "ci_fix"], actual: null, result: "pass" },
      ],
      safety: { plane: "automation", killSwitchActive: false, guardProtected: false, hop: 2, maxHop: 5, withinHopLimit: true, suppressReason: null },
      plannedAction: { type: "create_linked_card", terminal: false, linkType: "escalation", returnOn: ["done", "cancelled"], assigneeBinding: "triage", folder: "source" },
      guidance: null,
    }],
  };
  server.intercept = (method, path) => {
    if (method !== "POST" || !path.endsWith("/simulate")) return undefined;
    simulateCalls += 1;
    if (simulateCalls === 1) return pending.promise;
    return undefined;
  };
  await view.render(<AutomationWorkspace mode="global" request={server.request} />);
  await waitUntil(() => expect(rowByName("시뮬레이션 규칙")).toBeTruthy());
  await click(tab("시뮬레이션"));
  const panel = () => q<HTMLElement>('[data-testid="automation-simulation"]')!;
  await waitUntil(() => expect(panel()).toBeTruthy());
  expect(server.calls.some(call => call.path.endsWith("/simulate"))).toBe(false);
  await pickSelect(q<HTMLButtonElement>('[aria-label="시나리오"]')!, "30일 3회 실패");
  await typeInto(q<HTMLInputElement>('input[aria-label="홉"]')!, "2");
  await click(buttonIn(panel(), "실행")!);
  await waitUntil(() => expect(q('[data-testid="automation-sim-loading"]')).toBeTruthy());
  pending.resolve(Response.json({ detail: "sim down" }, { status: 500 }));
  await waitUntil(() => expect(q('[data-testid="automation-sim-error"]')).toBeTruthy());
  expect(q('[data-testid="automation-sim-error"]')!.textContent).toContain("sim down");
  await click(buttonIn(q<HTMLElement>('[data-testid="automation-sim-error"]')!, "다시 시도")!);
  const result = () => q<HTMLElement>('[data-testid="automation-sim-result"]')!;
  await waitUntil(() => expect(result()).toBeTruthy());
  const simulateRequest = server.calls.filter(call => call.path.endsWith("/simulate")).pop()!;
  expect(simulateRequest.body).toMatchObject({
    ruleId: "rule-sim", scenarioId: "three_failures", eventType: "card.work_failed", hop: 2, includeFolderRules: false,
  });
  expect(simulateRequest.body).not.toHaveProperty("folderId");
  const stage = (name: string) => q<HTMLElement>(`[data-testid="automation-sim-stage-${name}"]`)!;
  expect(result().querySelector("header")!.textContent).toContain("시나리오: 30일 3회 실패");
  expect(result().querySelector("header")!.textContent).not.toContain("일시 정지");
  expect(stage("facts").textContent).toContain("평가한 사실 1개");
  expect(stage("facts").textContent).toContain("연결된 카드 관계");
  expect(stage("facts").textContent).toContain("목록에 포함");
  expect(stage("facts").textContent).toContain("기대: null, ci_fix");
  expect(stage("facts").textContent).toContain("실제: null");
  expect(stage("facts").textContent).not.toContain("card.linkedAs");
  expect(stage("decision").textContent).toContain("PASS");
  expect(stage("decision").textContent).toContain("실행 예정");
  expect(stage("safety").textContent).toContain("Automation(비동기 반응)");
  expect(stage("safety").textContent).toContain("홉 2/5");
  expect(stage("action").textContent).toContain("연결 카드 만들기");
  expect(stage("action").textContent).toContain("링크 종류: 에스컬레이션 카드");
  expect(stage("action").textContent).toContain("담당 바인딩: 분류 에이전트");
  expect(stage("action").textContent).not.toContain("create_linked_card");
  expect(stage("action").querySelector("p")?.textContent).toBe("연결 카드 만들기 · 링크 종류: 에스컬레이션 카드 · 완료로 볼 상태: 완료, 취소 · 담당 바인딩: 분류 에이전트 · 대상 폴더: 원본 폴더 · 종료 동작: 거짓");
  await pickSelect(q<HTMLButtonElement>('[aria-label="시나리오"]')!, "홉 상한 억제");
  await waitUntil(() => expect(q('[data-testid="automation-sim-result"]')).toBeNull());
  expect(q<HTMLInputElement>('input[aria-label="홉"]')!.value).toBe("6");
  expect(q<HTMLInputElement>('input[aria-label="사실 값(JSON)"]')!.value).toContain("ci_fix");
});

it("shows the shadow comparison view with mismatches and the linked process stage with a /process link", async () => {
  const server = new FakeAutomation({
    rules: [makeRule({ id: "rule-shadow", name: "Shadow 규칙", processStage: "review" })],
  });
  server.shadow = {
    summary: { total: 4, matched: 1, mismatched: 2, uncompared: 1 },
    comparisons: [
      {
        runId: "run-match", ruleId: "rule-shadow", ruleName: "Shadow 규칙", matched: true, mismatchFields: [],
        sideEffectsExecuted: false,
        automationDecision: { triggerId: "failures", wouldFire: true, reason: "matched", targetSessionId: "sess-1", nextRunAt: "2026-12-30T01:00:00Z" },
        legacyDecision: { triggerId: "failures", wouldFire: true, reason: "matched", targetSessionId: "sess-1", nextRunAt: "2026-12-30T01:00:00Z" },
        createdAt: "2026-12-29T00:00:00Z", finishedAt: "2026-12-29T00:00:01Z",
      },
      {
        runId: "run-mismatch", ruleId: "rule-shadow", ruleName: "Shadow 규칙", matched: false,
        mismatchFields: ["triggerId", "wouldFire", "reason", "targetSessionId", "nextRunAt"], sideEffectsExecuted: false,
        automationDecision: { triggerId: "failures", wouldFire: true, reason: "matched", targetSessionId: "sess-1", nextRunAt: "2026-12-30T01:00:00Z" },
        legacyDecision: { triggerId: "legacy-failures", wouldFire: false, reason: "no_match", sessionId: "sess-2", regularAt: "2026-12-30T02:00:00Z" },
        createdAt: "2026-12-29T00:01:00Z", finishedAt: "2026-12-29T00:01:01Z",
      },
      {
        runId: "run-mismatch-aux", ruleId: "rule-shadow", ruleName: "Shadow 규칙", matched: false,
        mismatchFields: ["triggerKind", "sessionId", "regularAt", "extraAt", "hasPendingReply", "futureField"],
        sideEffectsExecuted: false,
        automationDecision: { triggerId: "interval" }, legacyDecision: { triggerId: "interval", sessionId: "sess-3" },
        createdAt: "2026-12-29T00:01:30Z", finishedAt: "2026-12-29T00:01:31Z",
      },
      {
        runId: "run-none", ruleId: "rule-shadow", ruleName: "Shadow 규칙", matched: null, mismatchFields: [],
        sideEffectsExecuted: null, automationDecision: null, legacyDecision: null,
        createdAt: "2026-12-29T00:02:00Z", finishedAt: null,
      },
    ],
    nextCursor: null,
  };
  const original = window.location.pathname + window.location.search;
  try {
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(rowByName("Shadow 규칙")).toBeTruthy());
    const badges = q<HTMLElement>('[data-testid="automation-rule-badges"]')!;
    expect(badges.textContent).toContain("검수");
    const link = q<HTMLAnchorElement>('[data-testid="automation-process-link"]')!;
    expect(link.getAttribute("href")).toBe("/process?ruleId=rule-shadow");
    await click(link);
    expect(window.location.pathname + window.location.search).toBe("/process?ruleId=rule-shadow");

    await click(tab("실행 이력"));
    const views = () => q<HTMLElement>('[data-testid="automation-runs-views"]')!;
    await waitUntil(() => expect(views()).toBeTruthy());
    expect(server.calls.some(call => call.path.endsWith("/shadow/comparisons"))).toBe(false);
    await click(buttonIn(views(), "Shadow 비교")!);
    const shadow = () => q<HTMLElement>('[data-testid="automation-shadow"]')!;
    await waitUntil(() => expect(shadow()).toBeTruthy());
    expect(shadow().textContent).toContain("비교 4건 중 일치 1건, 불일치 2건, 미비교 1건입니다.");
    expect(shadow().textContent).toContain("실제 부작용 없음");
    const mismatch = q<HTMLElement>('[data-testid="automation-shadow-row"][data-run-id="run-mismatch"]')!;
    expect(mismatch.textContent).toContain("불일치");
    expect(mismatch.textContent).toContain("불일치 필드: 트리거 기준, 실행 여부, 판단 사유, 대상 세션, 다음 예정 시각");
    expect(mismatch.textContent).not.toContain("triggerId");
    expect(mismatch.textContent).not.toContain("wouldFire");
    expect(mismatch.textContent).not.toContain("targetSessionId");
    expect(mismatch.textContent).not.toContain("nextRunAt");
    const mismatchAux = q<HTMLElement>('[data-testid="automation-shadow-row"][data-run-id="run-mismatch-aux"]')!;
    expect(mismatchAux.textContent).toContain("불일치 필드: 트리거 종류, 세션, 정기 실행 시각, 추가 실행 시각, 대기 중 답변, futureField");
    expect(mismatchAux.textContent).not.toContain("hasPendingReply");
    expect(q('[data-testid="automation-shadow-row"][data-run-id="run-match"]')!.textContent).toContain("일치");
    expect(q('[data-testid="automation-shadow-row"][data-run-id="run-none"]')!.textContent).toContain("미비교");
    expect(all('[data-testid="automation-shadow-row"]').length).toBe(4);
    expect(server.calls.some(call => call.path.endsWith("/shadow/comparisons") && call.params.ruleId === "rule-shadow")).toBe(true);
  } finally {
    window.history.replaceState(null, "", original || "/");
  }
});

it("paginates a new filter while the previous cursor is pending", async () => {
  const server = new FakeAutomation({ rules: [makeRule({ id: "a", name: "첫 규칙" })] });
  const pending = deferred<Response>();
  server.intercept = (_, path, params) => {
    if (!path.endsWith("/runs")) return;
    if (params.state) return Response.json({ runs: [run({ runId: params.cursor ? "next" : "filtered" })], nextCursor: params.cursor ? null : "more" });
    if (params.cursor) return pending.promise;
    return Response.json({ runs: [run({ runId: "first" })], nextCursor: "old" });
  };
  await view.render(<AutomationWorkspace mode="global" request={server.request} />);
  await waitUntil(() => expect(rowByName("첫 규칙")).toBeTruthy());
  await click(tab("실행 이력"));
  await waitUntil(() => expect(q('[data-run-id="first"]')).toBeTruthy());
  await emitIntersect();
  await pickSelect(q<HTMLButtonElement>('[aria-label="실행 상태 필터"]')!, "억제됨");
  await waitUntil(() => expect(q('[data-run-id="filtered"]')).toBeTruthy());
  pending.resolve(Response.json({ runs: [run({ runId: "obsolete" })], nextCursor: null }));
  await emitIntersect();
  await waitUntil(() => expect(q('[data-run-id="next"]')).toBeTruthy());
  expect(q('[data-run-id="obsolete"]')).toBeNull();
});
