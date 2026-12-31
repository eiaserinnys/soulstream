/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@soulstream/i18n";
import type { AutomationCatalog, AutomationAction, NodeResourceTrigger, RuleDefinition } from "../../../lib/automation-api";
import { buttonByText, click, typeInto } from "../../../tests/dom_test_helpers";
import {
  buttonIn, catalog, disposeDom, FakeAutomation, makeRule, pickSelect, q, resetView, revision, rowByName, setupDom, tab, view,
  waitUntil,
} from "./automation-workspace-test-support";
import { AutomationWorkspace } from "../AutomationWorkspace";
import { formatAction, formatTrigger } from "../automation-format";
import { catalogEventLabel, catalogPresetLabel, factLabel, triggerTypeLabel } from "../automation-labels";

const nodeCatalog: AutomationCatalog = {
  ...catalog,
  events: [
    ...catalog.events,
    { type: "node.resource_threshold_exceeded", lineage: "root" },
    { type: "node.resource_recovered", lineage: "root" },
    { type: "node.resource_low_load", lineage: "root" },
  ],
  facts: [...catalog.facts, "node.id", "node.metric", "node.triggerReason"],
  presets: [
    ...catalog.presets,
    "node-resource-cpu-alert@1", "node-resource-memory-alert@1", "node-resource-disk-alert@1",
    "node-resource-recovered@1", "node-resource-low-load@1",
  ],
};

type Override = (method: string, path: string, params: Record<string, string>, body: any) => Response | undefined;

function intercept(server: FakeAutomation, extra?: Override): void {
  server.intercept = (method, path, params, body) => {
    const custom = extra?.(method, path, params, body);
    if (custom) return custom;
    if (method === "GET" && path === "/api/settings/automation/catalog") return Response.json(nodeCatalog);
    return undefined;
  };
}

function nodeTrigger(overrides: Partial<NodeResourceTrigger> = {}): NodeResourceTrigger {
  return {
    id: "cpu", type: "node_resource", condition: "threshold_exceeded", metric: "cpu",
    usagePercentThreshold: 90, loadPerCoreThreshold: 2, sustainedSeconds: 180, recoveryMarginPercent: 5,
    ...overrides,
  };
}

function nodeRuleDefinition(trigger: NodeResourceTrigger = nodeTrigger(), action?: AutomationAction): RuleDefinition {
  return {
    plane: "automation",
    trigger,
    when: { fact: "node.id", op: "exists", value: true },
    then: [action ?? { type: "intervene_session", terminal: false, targetBinding: "pas.node_alerts", messageTemplate: "노드 알림" }],
    cooldownSeconds: 1800,
    maxPerDay: 4,
  };
}

const previewDefinition = (): RuleDefinition => JSON.parse(q('[data-testid="automation-json-preview"]')!.textContent!);
const selectText = (label: string) => q<HTMLButtonElement>(`[aria-label="${label}"]`)!.textContent ?? "";
const input = (label: string) => q<HTMLInputElement>(`input[aria-label="${label}"]`);

beforeEach(() => { vi.stubGlobal("PointerEvent", MouseEvent); setupDom(); });
afterEach(async () => { await disposeDom(); vi.unstubAllGlobals(); });

describe("node_resource automation trigger", () => {
  it("creates a threshold rule with metric switching and stores empty secondary thresholds as null", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-existing", name: "기존 규칙", version: 1 })] });
    intercept(server);
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(rowByName("기존 규칙")).toBeTruthy());
    await click(buttonByText("새 규칙", view.container));
    await waitUntil(() => expect(q('input[aria-label="이름"]')).toBeTruthy());
    await typeInto(q<HTMLInputElement>('input[aria-label="이름"]')!, "노드 임계치 규칙");
    await pickSelect(q<HTMLButtonElement>('[aria-label="트리거 종류"]')!, "노드 자원");
    await waitUntil(() => expect(q('[aria-label="발동 조건"]')).toBeTruthy());
    expect(q('[aria-label="트리거 이벤트"]')).toBeNull();
    expect(selectText("발동 조건")).toContain("임계치 초과");
    expect(selectText("지표")).toContain("CPU");
    expect(input("사용률 임계치(%)")!.value).toBe("90");
    expect(input("코어당 1분 부하")!.value).toBe("2");
    expect(input("연속 지속 시간(초)")!.value).toBe("180");
    expect(input("회복 여유(%p)")!.value).toBe("5");
    const initial = previewDefinition();
    expect(initial.cooldownSeconds).toBe(1800);
    expect(initial.when).toEqual({ fact: "node.id", op: "exists", value: true });
    expect(initial.trigger).toEqual({
      id: "event", type: "node_resource", condition: "threshold_exceeded", metric: "cpu",
      usagePercentThreshold: 90, loadPerCoreThreshold: 2, sustainedSeconds: 180, recoveryMarginPercent: 5,
    });

    await pickSelect(q<HTMLButtonElement>('[aria-label="지표"]')!, "RAM");
    await waitUntil(() => expect(input("최소 가용 용량(GiB)")).toBeTruthy());
    expect(input("코어당 1분 부하")).toBeNull();
    expect(input("최소 가용 용량(GiB)")!.value).toBe("");
    expect(input("최소 가용 용량(GiB)")!.getAttribute("max")).toBe("1024");
    expect(input("최소 가용 용량(GiB)")!.getAttribute("placeholder")).toBe("사용 안 함");
    expect(selectText("지표")).toContain("RAM");
    expect(previewDefinition().trigger).toMatchObject({ metric: "memory", minAvailableGib: null });
    expect(previewDefinition().trigger).not.toHaveProperty("loadPerCoreThreshold");

    await pickSelect(q<HTMLButtonElement>('[aria-label="지표"]')!, "DISK");
    await waitUntil(() => expect(input("최소 가용 용량(GiB)")!.getAttribute("max")).toBe("10240"));
    expect(input("최소 가용 용량(GiB)")!.value).toBe("");

    await pickSelect(q<HTMLButtonElement>('[aria-label="지표"]')!, "CPU");
    await waitUntil(() => expect(input("코어당 1분 부하")).toBeTruthy());
    expect(input("코어당 1분 부하")!.value).toBe("2");
    await typeInto(input("코어당 1분 부하")!, "");
    expect(previewDefinition().trigger).toMatchObject({ loadPerCoreThreshold: null });

    await pickSelect(q<HTMLButtonElement>('[aria-label="지표"]')!, "RAM");
    await waitUntil(() => expect(input("최소 가용 용량(GiB)")).toBeTruthy());
    await click(buttonByText("만들기", view.container));
    await waitUntil(() => expect(server.calls.some(call => call.method === "POST" && call.path.endsWith("/rules"))).toBe(true));
    const created = server.calls.find(call => call.method === "POST" && call.path.endsWith("/rules"))!.body!;
    expect(created.definition.trigger).toEqual({
      id: "event", type: "node_resource", condition: "threshold_exceeded", metric: "memory",
      usagePercentThreshold: 90, minAvailableGib: null, sustainedSeconds: 180, recoveryMarginPercent: 5,
    });
    expect(created.definition.cooldownSeconds).toBe(1800);
    expect(created.definition.when).toEqual({ fact: "node.id", op: "exists", value: true });
  });

  it("switches the recovered condition between the any metric and a specific metric", async () => {
    const server = new FakeAutomation({
      rules: [makeRule({ id: "rule-node", name: "노드 회복 규칙", version: 2, revision: revision({ definition: nodeRuleDefinition() }) })],
    });
    intercept(server);
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(input("사용률 임계치(%)")).toBeTruthy());
    await pickSelect(q<HTMLButtonElement>('[aria-label="발동 조건"]')!, "정상 회복");
    await waitUntil(() => expect(selectText("발동 조건")).toContain("정상 회복"));
    expect(selectText("지표")).toContain("전체");
    expect(input("연속 지속 시간(초)")!.value).toBe("0");
    expect(input("사용률 임계치(%)")).toBeNull();
    expect(input("코어당 1분 부하")).toBeNull();
    expect(input("회복 여유(%p)")).toBeNull();
    expect(input("CPU 최대 사용률(%)")).toBeNull();
    expect(previewDefinition().cooldownSeconds).toBe(0);
    expect(previewDefinition().trigger).toEqual({
      id: "cpu", type: "node_resource", condition: "recovered", metric: "any", sustainedSeconds: 0,
    });

    await typeInto(input("연속 지속 시간(초)")!, "45");
    expect(previewDefinition().trigger).toMatchObject({ sustainedSeconds: 45 });

    await pickSelect(q<HTMLButtonElement>('[aria-label="지표"]')!, "CPU");
    await waitUntil(() => expect(input("사용률 임계치(%)")).toBeTruthy());
    expect(input("사용률 임계치(%)")!.value).toBe("90");
    expect(input("코어당 1분 부하")!.value).toBe("2");
    expect(input("회복 여유(%p)")!.value).toBe("5");
    expect(input("연속 지속 시간(초)")!.value).toBe("45");
    expect(previewDefinition().trigger).toEqual({
      id: "cpu", type: "node_resource", condition: "recovered", metric: "cpu",
      usagePercentThreshold: 90, loadPerCoreThreshold: 2, sustainedSeconds: 45, recoveryMarginPercent: 5,
    });

    await pickSelect(q<HTMLButtonElement>('[aria-label="지표"]')!, "RAM");
    await waitUntil(() => expect(input("최소 가용 용량(GiB)")).toBeTruthy());
    expect(input("최소 가용 용량(GiB)")!.value).toBe("");
    expect(previewDefinition().trigger).toMatchObject({ condition: "recovered", metric: "memory", minAvailableGib: null });
    expect(previewDefinition().trigger).not.toHaveProperty("loadPerCoreThreshold");

    await pickSelect(q<HTMLButtonElement>('[aria-label="지표"]')!, "전체");
    await waitUntil(() => expect(input("사용률 임계치(%)")).toBeNull());
    expect(input("연속 지속 시간(초)")!.value).toBe("45");
    expect(previewDefinition().trigger).toEqual({
      id: "cpu", type: "node_resource", condition: "recovered", metric: "any", sustainedSeconds: 45,
    });
  });

  it("initializes low_load thresholds and saves the trimmed trigger payload", async () => {
    const server = new FakeAutomation({
      rules: [makeRule({ id: "rule-node", name: "노드 저부하 규칙", version: 3, revision: revision({ definition: nodeRuleDefinition() }) })],
    });
    intercept(server);
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(selectText("발동 조건")).toContain("임계치 초과"));
    await pickSelect(q<HTMLButtonElement>('[aria-label="발동 조건"]')!, "저부하 지속");
    await waitUntil(() => expect(input("CPU 최대 사용률(%)")).toBeTruthy());
    expect(q('[aria-label="지표"]')).toBeNull();
    expect(input("사용률 임계치(%)")).toBeNull();
    expect(input("CPU 최대 사용률(%)")!.value).toBe("30");
    expect(input("RAM 최대 사용률(%)")!.value).toBe("50");
    expect(input("DISK 최대 사용률(%)")!.value).toBe("80");
    expect(input("연속 지속 시간(초)")!.value).toBe("600");
    expect(previewDefinition().trigger).toEqual({
      id: "cpu", type: "node_resource", condition: "low_load",
      cpuMaxUsagePercent: 30, memoryMaxUsagePercent: 50, diskMaxUsagePercent: 80, sustainedSeconds: 600,
    });

    await typeInto(input("CPU 최대 사용률(%)")!, "35");
    await typeInto(input("연속 지속 시간(초)")!, "900");
    const puts = () => server.calls.filter(call => call.method === "PUT" && call.path.endsWith("/rules/rule-node"));
    await click(buttonByText("저장", view.container));
    await waitUntil(() => expect(puts().length).toBe(1));
    expect(puts()[0]!.body).toMatchObject({ expectedVersion: 3, name: "노드 저부하 규칙" });
    expect(puts()[0]!.body!.definition.trigger).toEqual({
      id: "cpu", type: "node_resource", condition: "low_load",
      cpuMaxUsagePercent: 35, memoryMaxUsagePercent: 50, diskMaxUsagePercent: 80, sustainedSeconds: 900,
    });
    expect(puts()[0]!.body!.definition.cooldownSeconds).toBe(3600);
    expect(puts()[0]!.body!.definition.when).toEqual({ fact: "node.id", op: "exists", value: true });
  });

  it("keeps a user-set cooldown when the node_resource condition changes", async () => {
    const server = new FakeAutomation({
      rules: [makeRule({
        id: "rule-node", name: "노드 저부하 규칙", version: 3,
        revision: revision({ definition: { ...nodeRuleDefinition(), cooldownSeconds: 600 } }),
      })],
    });
    intercept(server);
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(selectText("발동 조건")).toContain("임계치 초과"));
    await pickSelect(q<HTMLButtonElement>('[aria-label="발동 조건"]')!, "저부하 지속");
    await waitUntil(() => expect(input("CPU 최대 사용률(%)")).toBeTruthy());
    await pickSelect(q<HTMLButtonElement>('[aria-label="발동 조건"]')!, "정상 회복");
    await waitUntil(() => expect(selectText("발동 조건")).toContain("정상 회복"));
    const puts = () => server.calls.filter(call => call.method === "PUT" && call.path.endsWith("/rules/rule-node"));
    await click(buttonByText("저장", view.container));
    await waitUntil(() => expect(puts().length).toBe(1));
    expect(puts()[0]!.body!.definition.cooldownSeconds).toBe(600);
  });

  it("restores the previous when and cooldown after leaving node_resource", async () => {
    const originalWhen: RuleDefinition["when"] = { fact: "card.linkedAs", op: "in", value: [null, "ci_fix"] };
    const eventDefinition: RuleDefinition = {
      plane: "automation",
      trigger: { id: "event", type: "event", event: "card.completed" },
      when: originalWhen,
      then: [{ type: "intervene_session", terminal: false, targetBinding: "pas.node_alerts", messageTemplate: "노드 알림" }],
      cooldownSeconds: 600,
      maxPerDay: 4,
    };
    const server = new FakeAutomation({
      rules: [makeRule({ id: "rule-node", name: "이벤트 규칙", version: 2, revision: revision({ definition: eventDefinition }) })],
    });
    intercept(server);
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(selectText("트리거 종류")).toContain("카드 이벤트"));
    await pickSelect(q<HTMLButtonElement>('[aria-label="트리거 종류"]')!, "노드 자원");
    await waitUntil(() => expect(q('[aria-label="발동 조건"]')).toBeTruthy());
    expect(previewDefinition().when).toEqual({ fact: "node.id", op: "exists", value: true });
    await pickSelect(q<HTMLButtonElement>('[aria-label="트리거 종류"]')!, "카드 이벤트");
    await waitUntil(() => expect(q('[aria-label="발동 조건"]')).toBeNull());
    const puts = () => server.calls.filter(call => call.method === "PUT" && call.path.endsWith("/rules/rule-node"));
    await click(buttonByText("저장", view.container));
    await waitUntil(() => expect(puts().length).toBe(1));
    expect(puts()[0]!.body!.definition.when).toEqual(originalWhen);
    expect(puts()[0]!.body!.definition.cooldownSeconds).toBe(600);

    const nodeServer = new FakeAutomation({
      rules: [makeRule({ id: "rule-node", name: "노드 규칙", version: 2, revision: revision({ definition: nodeRuleDefinition() }) })],
    });
    intercept(nodeServer);
    await view.dispose();
    await resetView();
    await view.render(<AutomationWorkspace mode="global" request={nodeServer.request} />);
    await waitUntil(() => expect(selectText("트리거 종류")).toContain("노드 자원"));
    await pickSelect(q<HTMLButtonElement>('[aria-label="트리거 종류"]')!, "카드 이벤트");
    await waitUntil(() => expect(q('[aria-label="발동 조건"]')).toBeNull());
    const nodePuts = () => nodeServer.calls.filter(call => call.method === "PUT" && call.path.endsWith("/rules/rule-node"));
    await click(buttonByText("저장", view.container));
    await waitUntil(() => expect(nodePuts().length).toBe(1));
    expect(nodePuts()[0]!.body!.definition.when).toEqual({ fact: "card.linkedAs", op: "eq", value: "" });
  });

  it("offers the node_resource trigger type only in the system scope", async () => {
    const folderServer = new FakeAutomation({ rules: [] });
    intercept(folderServer);
    await view.render(<AutomationWorkspace mode="folder" folderId="folder-a" folderName="앰버" request={folderServer.request} />);
    await waitUntil(() => expect(buttonByText("새 규칙", view.container)).toBeTruthy());
    await click(buttonByText("새 규칙", view.container));
    await waitUntil(() => expect(q('[aria-label="트리거 종류"]')).toBeTruthy());
    await click(q<HTMLButtonElement>('[aria-label="트리거 종류"]')!);
    const optionLabels = () => [...document.querySelectorAll<HTMLElement>('[data-slot="select-item"]')]
      .map(item => item.textContent?.trim());
    await waitUntil(() => expect(optionLabels().length).toBeGreaterThan(0));
    expect(optionLabels()).toEqual(["임계값", "카드 이벤트", "간격"]);

    const systemServer = new FakeAutomation({ rules: [] });
    intercept(systemServer);
    await view.dispose();
    await resetView();
    await view.render(<AutomationWorkspace mode="global" request={systemServer.request} />);
    await waitUntil(() => expect(buttonByText("새 규칙", view.container)).toBeTruthy());
    await click(buttonByText("새 규칙", view.container));
    await waitUntil(() => expect(q('[aria-label="트리거 종류"]')).toBeTruthy());
    await click(q<HTMLButtonElement>('[aria-label="트리거 종류"]')!);
    await waitUntil(() => expect(optionLabels().length).toBeGreaterThan(0));
    expect(optionLabels()).toEqual(["임계값", "카드 이벤트", "간격", "노드 자원"]);
  });

  it("selects the node alerts PAS binding for intervene_session and saves it", async () => {
    const initialAction: AutomationAction = {
      type: "create_linked_card", terminal: false, linkType: "escalation", returnOn: ["done", "cancelled"],
      assigneeBinding: "triage", folder: "source",
    };
    const server = new FakeAutomation({
      rules: [makeRule({
        id: "rule-node", name: "노드 개입 규칙", version: 1,
        revision: revision({ definition: nodeRuleDefinition(nodeTrigger(), initialAction) }),
      })],
    });
    intercept(server);
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(q('[aria-label="동작 종류"]')).toBeTruthy());
    await pickSelect(q<HTMLButtonElement>('[aria-label="동작 종류"]')!, "세션 개입");
    await waitUntil(() => expect(q('[aria-label="대상 세션"]')).toBeTruthy());
    await pickSelect(q<HTMLButtonElement>('[aria-label="대상 세션"]')!, "노드 알림 PAS");
    await waitUntil(() => expect(selectText("대상 세션")).toContain("노드 알림 PAS"));
    await typeInto(q<HTMLInputElement>('input[aria-label="메시지 틀 (필수)"]')!, "노드 CPU 사용률이 90%를 넘었습니다");
    const puts = () => server.calls.filter(call => call.method === "PUT" && call.path.endsWith("/rules/rule-node"));
    await click(buttonByText("저장", view.container));
    await waitUntil(() => expect(puts().length).toBe(1));
    expect(puts()[0]!.body!.definition.then).toEqual([{
      type: "intervene_session", terminal: false, targetBinding: "pas.node_alerts",
      messageTemplate: "노드 CPU 사용률이 90%를 넘었습니다",
    }]);
  });

  it("shows 422 validation errors under node_resource trigger fields and keeps the typed value", async () => {
    const server = new FakeAutomation({
      rules: [makeRule({ id: "rule-node", name: "노드 검증 규칙", version: 2, revision: revision({ definition: nodeRuleDefinition() }) })],
    });
    intercept(server, (method, path) => {
      if (method !== "PUT" || !path.endsWith("/rules/rule-node")) return undefined;
      return Response.json({
        detail: "Invalid rule definition",
        errors: [
          { path: "trigger.usagePercentThreshold", message: "임계치는 1에서 100 사이여야 합니다" },
          { path: "definition.trigger.sustainedSeconds", message: "연속 지속 시간은 0 이상이어야 합니다" },
        ],
      }, { status: 422 });
    });
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(input("사용률 임계치(%)")).toBeTruthy());
    await typeInto(input("사용률 임계치(%)")!, "150");
    await click(buttonByText("저장", view.container));
    await waitUntil(() => {
      expect(q('[data-error-path="definition.trigger.usagePercentThreshold"]')?.textContent)
        .toContain("임계치는 1에서 100 사이여야 합니다");
    });
    expect(q('[data-error-path="definition.trigger.sustainedSeconds"]')!.textContent)
      .toContain("연속 지속 시간은 0 이상이어야 합니다");
    expect(input("사용률 임계치(%)")!.value).toBe("150");
    expect(q<HTMLDetailsElement>('[data-testid="automation-advanced"]')!.open).toBe(true);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("사용률 임계치(%)");
  });

  it("shows node resource preset labels and controls on an existing system rule", async () => {
    const server = new FakeAutomation({
      rules: [makeRule({
        id: "rule-node-cpu", name: "노드 CPU 경고", presetId: "node-resource-cpu-alert@1",
        revision: revision({ definition: nodeRuleDefinition() }),
      })],
    });
    intercept(server);
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(q('[data-testid="automation-rule-badges"]')).toBeTruthy());
    expect(q('[data-testid="automation-rule-badges"]')!.textContent).toContain("노드 CPU 임계치 경고");
    await waitUntil(() => expect(selectText("발동 조건")).toContain("임계치 초과"));
    expect(selectText("지표")).toContain("CPU");
    expect(selectText("대상 세션")).toContain("노드 알림 PAS");
  });

  it("defaults the current-scenario simulation to node_resource events and facts", async () => {
    const cases: Array<{ trigger: NodeResourceTrigger; eventLabel: string; eventType: string; facts: Record<string, string> }> = [
      {
        trigger: nodeTrigger(),
        eventLabel: "노드 자원 임계치 초과",
        eventType: "node.resource_threshold_exceeded",
        facts: { "node.id": "node-1", "node.metric": "cpu", "node.triggerReason": "usage_percent" },
      },
      {
        trigger: nodeTrigger({ id: "memory", metric: "memory", minAvailableGib: 4 }),
        eventLabel: "노드 자원 임계치 초과",
        eventType: "node.resource_threshold_exceeded",
        facts: { "node.id": "node-1", "node.metric": "memory", "node.triggerReason": "usage_percent" },
      },
      {
        trigger: nodeTrigger({ id: "recovered", condition: "recovered", metric: "any", sustainedSeconds: 0 }),
        eventLabel: "노드 자원 정상 회복",
        eventType: "node.resource_recovered",
        facts: { "node.id": "node-1", "node.metric": "cpu", "node.triggerReason": "recovered" },
      },
      {
        trigger: nodeTrigger({
          id: "low", condition: "low_load", cpuMaxUsagePercent: 30, memoryMaxUsagePercent: 50, diskMaxUsagePercent: 80, sustainedSeconds: 600,
        }),
        eventLabel: "노드 저부하 지속",
        eventType: "node.resource_low_load",
        facts: { "node.id": "node-1", "node.metric": "low_load", "node.triggerReason": "low_load" },
      },
    ];
    for (const item of cases) {
      const server = new FakeAutomation({
        rules: [makeRule({ id: "rule-node", name: "노드 규칙", version: 2, revision: revision({ definition: nodeRuleDefinition(item.trigger) }) })],
      });
      intercept(server);
      await view.render(<AutomationWorkspace mode="global" request={server.request} />);
      await waitUntil(() => expect(selectText("트리거 종류")).toContain("노드 자원"));
      await click(tab("시뮬레이션"));
      const panel = () => q<HTMLElement>('[data-testid="automation-simulation"]')!;
      await waitUntil(() => expect(buttonIn(panel(), "실행")).toBeTruthy());
      expect(selectText("평가 이벤트")).toContain(item.eventLabel);
      expect(input("사실 값(JSON)")!.value).toBe(JSON.stringify(item.facts));
      const simulateCalls = () => server.calls.filter(call => call.method === "POST" && call.path.endsWith("/simulate"));
      await click(buttonIn(panel(), "실행")!);
      await waitUntil(() => expect(simulateCalls().length).toBe(1));
      expect(simulateCalls()[0]!.body).toMatchObject({
        ruleId: "rule-node", eventType: item.eventType, facts: item.facts, hop: 0, killSwitchActive: false, scenarioId: "current",
      });

      await pickSelect(q<HTMLButtonElement>('[aria-label="시나리오"]')!, "30일 3회 실패");
      await waitUntil(() => expect(input("사실 값(JSON)")!.value).toBe('{"card.linkedAs": null, "card.status": "open"}'));
      expect(selectText("평가 이벤트")).toContain("카드 작업 실패");
      await click(buttonIn(panel(), "실행")!);
      await waitUntil(() => expect(simulateCalls().length).toBe(2));
      expect(simulateCalls()[1]!.body).toMatchObject({
        eventType: "card.work_failed", facts: { "card.linkedAs": null, "card.status": "open" }, scenarioId: "three_failures",
      });
      await view.dispose();
      await resetView();
    }
  });

  it("keeps the event trigger simulation default event and empty facts", async () => {
    const eventDefinition: RuleDefinition = {
      ...nodeRuleDefinition(),
      trigger: { id: "event", type: "event", event: "card.completed" },
    };
    const server = new FakeAutomation({
      rules: [makeRule({ id: "rule-event", name: "이벤트 규칙", version: 2, revision: revision({ definition: eventDefinition }) })],
    });
    intercept(server);
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(selectText("트리거 종류")).toContain("카드 이벤트"));
    await click(tab("시뮬레이션"));
    const panel = () => q<HTMLElement>('[data-testid="automation-simulation"]')!;
    await waitUntil(() => expect(buttonIn(panel(), "실행")).toBeTruthy());
    expect(selectText("평가 이벤트")).toContain("카드 완료");
    expect(input("사실 값(JSON)")!.value).toBe("");
    await click(buttonIn(panel(), "실행")!);
    const simulateCalls = () => server.calls.filter(call => call.method === "POST" && call.path.endsWith("/simulate"));
    await waitUntil(() => expect(simulateCalls().length).toBe(1));
    expect(simulateCalls()[0]!.body).toMatchObject({ eventType: "card.completed", facts: {}, scenarioId: "current" });
  });

  it("opens advanced settings for node_resource rules and keeps the visible cooldown across condition changes", async () => {
    const eventDefinition: RuleDefinition = {
      ...nodeRuleDefinition(),
      trigger: { id: "event", type: "event", event: "card.completed" },
    };
    const server = new FakeAutomation({
      rules: [
        makeRule({ id: "rule-node", name: "노드 규칙", version: 2, revision: revision({ definition: nodeRuleDefinition() }) }),
        makeRule({ id: "rule-event", name: "이벤트 규칙", version: 2, revision: revision({ definition: eventDefinition }) }),
      ],
    });
    intercept(server);
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(selectText("발동 조건")).toContain("임계치 초과"));
    const advanced = () => q<HTMLDetailsElement>('[data-testid="automation-advanced"]')!;
    expect(advanced().open).toBe(true);
    expect(input("쿨다운(초)")!.value).toBe("1800");

    await pickSelect(q<HTMLButtonElement>('[aria-label="발동 조건"]')!, "정상 회복");
    await waitUntil(() => expect(selectText("발동 조건")).toContain("정상 회복"));
    expect(advanced().open).toBe(true);
    expect(input("쿨다운(초)")!.value).toBe("0");

    await typeInto(input("쿨다운(초)")!, "600");
    await pickSelect(q<HTMLButtonElement>('[aria-label="발동 조건"]')!, "저부하 지속");
    await waitUntil(() => expect(selectText("발동 조건")).toContain("저부하 지속"));
    expect(advanced().open).toBe(true);
    expect(input("쿨다운(초)")!.value).toBe("600");

    await click(rowByName("이벤트 규칙"));
    await waitUntil(() => expect(selectText("트리거 종류")).toContain("카드 이벤트"));
    expect(advanced().open).toBe(false);

    await click(buttonByText("새 규칙", view.container));
    await waitUntil(() => expect(q('input[aria-label="이름"]')).toBeTruthy());
    expect(advanced().open).toBe(false);
    await pickSelect(q<HTMLButtonElement>('[aria-label="트리거 종류"]')!, "노드 자원");
    await waitUntil(() => expect(q('[aria-label="발동 조건"]')).toBeTruthy());
    expect(advanced().open).toBe(true);
    expect(input("쿨다운(초)")!.value).toBe("1800");
  });

  it("formats node resource trigger summaries and the node alerts PAS binding", () => {
    const i18n = createI18n("ko");
    const t = i18n.t.bind(i18n) as unknown as (key: string, options?: Record<string, unknown>) => string;
    expect(catalogEventLabel(t, "node.resource_threshold_exceeded")).toBe("노드 자원 임계치 초과");
    expect(catalogEventLabel(t, "node.resource_recovered")).toBe("노드 자원 정상 회복");
    expect(catalogEventLabel(t, "node.resource_low_load")).toBe("노드 저부하 지속");
    expect(factLabel(t, "node.id")).toBe("노드 ID");
    expect(factLabel(t, "node.metric")).toBe("노드 지표");
    expect(factLabel(t, "node.triggerReason")).toBe("트리거 사유");
    expect(triggerTypeLabel(t, "node_resource")).toBe("노드 자원");
    expect(catalogPresetLabel(t, "node-resource-cpu-alert@1")).toBe("노드 CPU 임계치 경고");
    expect(catalogPresetLabel(t, "node-resource-memory-alert@1")).toBe("노드 RAM 임계치 경고");
    expect(catalogPresetLabel(t, "node-resource-disk-alert@1")).toBe("노드 DISK 임계치 경고");
    expect(catalogPresetLabel(t, "node-resource-recovered@1")).toBe("노드 자원 회복 알림");
    expect(catalogPresetLabel(t, "node-resource-low-load@1")).toBe("노드 저부하 재개 검토");

    const memoryTrigger: NodeResourceTrigger = {
      id: "memory", type: "node_resource", condition: "threshold_exceeded", metric: "memory",
      usagePercentThreshold: 92.5, minAvailableGib: 4, sustainedSeconds: 300, recoveryMarginPercent: 5,
      cooldownSeconds: 1800,
    };
    const thresholdSummary = formatTrigger(t, memoryTrigger);
    for (const part of [
      "노드 자원", "조건: 임계치 초과", "지표: RAM", "사용률 임계치: 92.5%",
      "최소 가용 용량: 4GiB", "연속 지속: 300초", "회복 여유: 5%p", "쿨다운: 1800초",
    ]) {
      expect(thresholdSummary).toContain(part);
    }
    expect(thresholdSummary).not.toContain("node_resource");

    const lowSummary = formatTrigger(t, {
      id: "low", type: "node_resource", condition: "low_load",
      cpuMaxUsagePercent: 30, memoryMaxUsagePercent: 50, diskMaxUsagePercent: 80, sustainedSeconds: 600,
    } as NodeResourceTrigger);
    for (const part of [
      "노드 자원", "조건: 저부하 지속", "CPU 최대 사용률: 30%",
      "RAM 최대 사용률: 50%", "DISK 최대 사용률: 80%", "연속 지속: 600초",
    ]) {
      expect(lowSummary).toContain(part);
    }

    const actionSummary = formatAction(t, {
      type: "intervene_session", terminal: false, targetBinding: "pas.node_alerts", messageTemplate: "노드 알림",
    });
    expect(actionSummary).toContain("노드 알림 PAS");
    expect(actionSummary).toContain("메시지 틀 (필수): 노드 알림");
  });
});
