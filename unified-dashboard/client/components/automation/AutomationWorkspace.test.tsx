/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuleDefinition } from "../../lib/automation-api";
import { buttonByText, click, typeInto } from "../../tests/dom_test_helpers";
import {
  buttonIn, deferred, dialog, definition, emitIntersect, FakeAutomation, makeRule, pickSelect, q, all,
  resetView, revision, rowByName, run, tab, view, waitUntil, setupDom, disposeDom, DraftHarness,
} from "./__tests__/automation-workspace-test-support";
import { AutomationWorkspace } from "./AutomationWorkspace";
import "./__tests__/automation-workspace-legacy-cases";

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
