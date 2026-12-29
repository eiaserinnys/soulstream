/**
 * @vitest-environment happy-dom
 */

import { createElement, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useOrchestratorStore, type OrchestratorNode } from "../store/orchestrator-store";
import { AgentNodeAssignmentFields } from "./AgentNodeAssignmentFields";
import { createDomView, jsonResponse, waitFor } from "../tests/dom_test_helpers";

function node(nodeId: string): OrchestratorNode {
  return {
    nodeId,
    host: "127.0.0.1",
    port: 5200,
    status: "connected",
    capabilities: {},
    connectedAt: 1,
    sessionCount: 0,
  };
}

const response = (agents: Array<{ id: string; name: string }>) => Promise.resolve(jsonResponse({ agents }));
const presetResponse = (modelPresets: object[]) => Promise.resolve(jsonResponse({ model_presets: modelPresets }));
const agentA = [{ id: "agent-a", name: "에이전트 A" }];

function preset(id: string, label: string, overrides: Record<string, unknown> = {}) {
  return { id, label, backend: "backend-a", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, ...overrides };
}

function stubApi(presets: (url: string) => Promise<Response> = () => presetResponse([]), agents: Array<{ id: string; name: string }> = agentA) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    return url.includes("model-presets") ? presets(url) : response(agents);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const selectItems = () => [...document.body.querySelectorAll<HTMLElement>('[data-slot="select-item"]')];

describe("AgentNodeAssignmentFields", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    ({ container, root } = createDomView());
    useOrchestratorStore.setState({
      nodes: new Map([
        ["node-a", node("node-a")],
        ["node-b", node("node-b")],
      ]),
      connectionStatus: "connected",
    });
  });

  function renderFields(props: Partial<ComponentProps<typeof AgentNodeAssignmentFields>> = {}) {
    flushSync(() => root.render(createElement(AgentNodeAssignmentFields, {
      nodeId: "node-a",
      agentId: "agent-a",
      modelPreset: "",
      onNodeIdChange: vi.fn(),
      onAgentIdChange: vi.fn(),
      onModelPresetChange: vi.fn(),
      ...props,
    })));
  }

  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    useOrchestratorStore.setState({ nodes: new Map(), connectionStatus: "connecting" });
  });

  it("fetches once per node, keeps options during refresh, and ignores callback identity churn", async () => {
    let resolveNodeB: (value: Response) => void = () => {
      throw new Error("node-b 요청이 시작되지 않았습니다.");
    };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("model-presets")) return presetResponse([]);
      if (url.includes("node-a")) return response([{ id: "agent-a", name: "에이전트 A" }]);
      return new Promise<Response>((resolve) => { resolveNodeB = resolve; });
    });
    vi.stubGlobal("fetch", fetchMock);

    const render = (nodeId: string, agentId: string) =>
      renderFields({ nodeId, agentId, fallbackToAvailable: true, onAgentInfoChange: vi.fn(), onError: vi.fn() });

    render("node-a", "agent-a");
    await waitFor(() => expect(container.textContent).toContain("에이전트 A"));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    render("node-a", "agent-a");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("에이전트 A");

    render("node-b", "agent-a");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    expect(container.textContent).toContain("에이전트 A");

    resolveNodeB(jsonResponse({ agents: [{ id: "agent-b", name: "에이전트 B" }] }));
    render("node-b", "agent-b");
    await waitFor(() => expect(container.textContent).toContain("에이전트 B"));
    expect(container.textContent).not.toContain("에이전트 A");
  });

  it("renders node, agent and model in that order in every window", () => {
    stubApi(undefined, []);
    renderFields({ agentId: "" });

    const labels = [...container.querySelectorAll("label")].map((label) =>
      label.firstChild?.textContent?.trim(),
    );
    expect(labels).toEqual(["노드", "에이전트", "모델"]);
    expect(container.textContent).not.toContain("실행");
  });

  it("uses the catalog trigger for nodes and preserves an unavailable current selection", async () => {
    const onNodeIdChange = vi.fn();
    stubApi(undefined, []);
    renderFields({ nodeId: "offline-node", agentId: "", onNodeIdChange });
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="노드 선택"]');
    expect(trigger?.textContent).toContain("offline-node");
    trigger!.click();
    const items = await waitForSelectItem("node-b");
    expect(selectItems().map(item => item.textContent?.trim()))
      .toEqual(["미지정", "offline-node", "node-a", "node-b"]);
    flushSync(() => items.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })));
    flushSync(() => items.click());
    await waitFor(() => expect(onNodeIdChange).toHaveBeenCalledWith("node-b"));
  });

  it("does not write an empty node over a caller-managed persisted selection", async () => {
    const onNodeIdChange = vi.fn();
    stubApi(undefined, []);
    renderFields({ nodeId: "", agentId: "", onNodeIdChange });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onNodeIdChange).not.toHaveBeenCalled();
  });

  it("reuses a provided node preset catalog without fetching the same API again", async () => {
    const fetchMock = stubApi(() => { throw new Error("model preset API must not be fetched twice"); });
    renderFields({
      modelPreset: "preset-sol",
      modelPresetCatalog: { status: "ready", nodeId: "node-a", presets: [preset("preset-sol", "Codex - 5.6 Quebec", { backend: "codex" })] },
    });

    await waitFor(() => expect(modelTrigger().textContent).toContain("Codex - 5.6 Quebec"));
    expect(fetchMock.mock.calls.every(([input]) => !String(input).includes("model-presets"))).toBe(true);
  });

  it("shows unavailable presets as disabled and keeps usage warnings selectable", async () => {
    const onValidityChange = vi.fn();
    stubApi(() => presetResponse([
      preset("preset-limited", "프리셋 제한", { available: false, reason: "quota_exhausted", reason_label: "주간 사용량 제한" }),
      preset("preset-warning", "프리셋 경고", { usage_warning: true }),
    ]));
    const render = (modelPreset: string) => renderFields({ modelPreset, onModelPresetValidityChange: onValidityChange });

    render("preset-limited");
    await waitFor(() => expect(modelTrigger().textContent).toContain("프리셋 제한"));
    modelTrigger().click();
    const limitedItem = await waitForSelectItem("프리셋 제한");
    expect(limitedItem.hasAttribute("data-disabled")).toBe(true);
    expect(container.textContent).toContain(
      "선택한 모델을 이 노드에서 사용할 수 없습니다. 모델을 다시 선택해 주세요.",
    );
    await waitFor(() => expect(onValidityChange).toHaveBeenLastCalledWith(false));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    render("preset-warning");
    await waitFor(() => expect(container.textContent).toContain("사용량 확인 지연"));
    modelTrigger().click();
    const warningItem = await waitForSelectItem("프리셋 경고 (사용량 확인 지연)");
    expect(warningItem.hasAttribute("data-disabled")).toBe(false);
    await waitFor(() => expect(onValidityChange).toHaveBeenLastCalledWith(true));
  });

  it("keeps the model picker usable while availability is still loading", async () => {
    stubApi(() => new Promise<Response>(() => undefined));
    renderFields({ modelPreset: "preset-inherited" });

    await waitFor(() => expect(modelTrigger().textContent).toContain("선택한 모델 확인 중"));
    expect(modelTrigger().disabled).toBe(false);
    modelTrigger().click();
    expect((await waitForSelectItem("미지정")).hasAttribute("data-disabled")).toBe(false);
  });

  it("removes the previous node presets as soon as the node changes", async () => {
    stubApi((url) => url.includes("node-a")
      ? presetResponse([preset("old-preset", "이전 노드 모델")])
      : new Promise<Response>(() => undefined));
    const render = (nodeId: string) => renderFields({ nodeId });

    render("node-a");
    await waitFor(() => expect(modelTrigger().textContent).toContain("미지정"));
    modelTrigger().click();
    await waitForSelectItem("이전 노드 모델");

    render("node-b");
    await waitFor(() => {
      const itemText = selectItems().map((item) => item.textContent);
      expect(itemText).not.toContain("이전 노드 모델");
      expect(itemText).toContain("미지정");
    });
  });

  it("keeps submission valid when preset availability cannot be loaded", async () => {
    const onValidityChange = vi.fn();
    const onError = vi.fn();
    stubApi(() => Promise.reject(new Error("catalog unavailable")));
    renderFields({ modelPreset: "preset-inherited", onModelPresetValidityChange: onValidityChange, onError });

    await waitFor(() => expect(onError).toHaveBeenCalledWith("모델 목록을 불러오지 못했습니다"));
    await waitFor(() => expect(onValidityChange).toHaveBeenLastCalledWith(true));
    expect(modelTrigger().textContent).toContain("모델 목록을 불러오지 못했습니다");
    expect(container.textContent).not.toContain("이 노드에서 사용할 수 없습니다");
  });

  function modelTrigger(): HTMLButtonElement {
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="모델"]');
    if (!trigger) throw new Error("모델 선택 트리거가 없습니다.");
    return trigger;
  }

  async function waitForSelectItem(text: string): Promise<HTMLElement> {
    let matched: HTMLElement | null = null;
    await waitFor(() => {
      matched = selectItems()
        .find((item) => item.textContent?.includes(text)) ?? null;
      expect(matched).not.toBeNull();
    });
    return matched!;
  }
});
