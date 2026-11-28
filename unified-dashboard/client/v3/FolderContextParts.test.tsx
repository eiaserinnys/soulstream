/**
 * @vitest-environment jsdom
 */

import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FolderContextSummary } from "./FolderContextSummary";
import type { ProjectPageDetails } from "./project-page-details";

const details = (modelPreset: string): ProjectPageDetails => ({
  guidance: [],
  atomReferences: [],
  sessionDefaults: [{ blockId: "d", scope: "session", agentId: "roselin", nodeId: "qa-node", modelPreset }],
});

function stubFetch(presets: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => String(input).includes("/agents")
    ? Promise.resolve(Response.json({ agents: [{ id: "roselin", name: "로젤린" }] }))
    : presets()));
}

describe("execution environment line without a known model", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const environment = () => document.body.querySelectorAll("dd")[2]!.textContent ?? "";
  const render = (modelPreset: string) => flushSync(() => root.render(
    <FolderContextSummary load={{ status: "ready", details: details(modelPreset) }} inherited={null} onOpenSettings={vi.fn()} />,
  ));

  it("says the model is being checked while the catalog loads", async () => {
    stubFetch(() => new Promise<Response>(() => undefined));
    render("preset-pending");
    await vi.waitFor(() => expect(environment()).toContain("선택한 모델 확인 중…"));
    expect(environment()).not.toContain("preset-pending");
  });

  it("says the catalog failed instead of showing the preset id", async () => {
    stubFetch(() => Promise.reject(new Error("catalog unavailable")));
    render("preset-failed");
    await vi.waitFor(() => expect(environment()).toContain("모델 목록을 불러오지 못했습니다"));
    expect(environment()).not.toContain("preset-failed");
  });

  it("says a retired model is not on the node instead of showing its id", async () => {
    stubFetch(() => Promise.resolve(Response.json({ model_presets: [] })));
    render("retired-preset");
    await vi.waitFor(() => expect(environment()).toContain("이 노드 목록에 없음"));
    expect(environment()).toContain("로젤린 · qa-node");
    expect(environment()).not.toContain("retired-preset");
  });
});
