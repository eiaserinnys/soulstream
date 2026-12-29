/**
 * @vitest-environment happy-dom
 */
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { jsonResponse } from "../../../tests/dom_test_helpers";
import {
  chooseOption, choiceTrigger, click, clickAndSettle, connectNodes, disposeAgentSettings, field, footer,
  renderEditor, resetPortraits, sampleProfile, save, setInput, settle, stubEditorFetch, tabs,
} from "./agent-test-support";

const overrideProfile = {
  ...sampleProfile,
  default_preset: "preset-a",
  backend: "claude",
  max_turns: 12,
  disallowed_tools: ["Write", "Edit"],
  node_bindings: [
    { node_id: "node-a", workspace_dir: "/workspace/a", overrides: {} },
    { node_id: "node-b", workspace_dir: "/workspace/b", overrides: { max_turns: 40, disallowed_tools: ["Bash"] } },
    { node_id: "node-off", workspace_dir: "/workspace/off", overrides: { backend: "codex" } },
  ],
};

const preset = (id: string) => ({ id, label: id, backend: "claude", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false });

function stubOverrides() {
  const writes: any[] = [];
  stubEditorFetch({ profiles: [overrideProfile], handle: ({ url, method, body }) => {
    if (url.endsWith("/model-presets")) return jsonResponse({ model_presets: [preset("preset-a"), preset("preset-b")] });
    if (method !== "PUT") return undefined;
    writes.push(body);
    return jsonResponse({ ...overrideProfile, ...body, version: 3 + writes.length });
  } });
  return writes;
}

const overridesOf = (write: any, nodeId: string) =>
  write.node_bindings.find((binding: any) => binding.node_id === nodeId).overrides;

const pill = (field: string) => document.body.querySelector<HTMLButtonElement>(`[data-scope-field="${field}"] [data-scope-pill]`)!;

async function togglePill(field: string) {
  flushSync(() => pill(field).click());
  await settle();
}

const footerText = () => footer().textContent ?? "";
const tabDot = (label: string) => tabs().find((tab) => tab.textContent === label)!.querySelector('[role="img"]');

beforeEach(() => {
  resetPortraits();
  connectNodes("node-a", "node-b", "node-c");
});
afterEach(disposeAgentSettings);

describe("노드별 덮어쓰기", () => {
  it("노드 줄에서 모델을 바꿔 저장하면 그 노드의 overrides 에만 실린다", async () => {
    const writes = stubOverrides();
    await renderEditor("실행");
    expect(pill("default_preset").textContent).toBe("모든 노드 같음");
    await togglePill("default_preset");
    await clickAndSettle("node-a 모델");
    flushSync(() => document.body.querySelector<HTMLButtonElement>('[data-testid="model-preset-popup"] [data-preset-id="preset-b"]')!.click());
    await settle();
    expect(pill("default_preset").textContent).toBe("노드별 다름 1");
    await save();
    expect(overridesOf(writes[0], "node-a")).toEqual({ default_preset: "preset-b" });
    expect(overridesOf(writes[0], "node-b")).toEqual({ max_turns: 40, disallowed_tools: ["Bash"] });
    expect(overridesOf(writes[0], "node-off")).toEqual({ backend: "codex" });
    expect(pill("default_preset").textContent).toBe("노드별 다름 1");
  });

  it("기본값 따름이나 기본값과 같은 값으로 돌려 저장하면 그 키가 빠진다", async () => {
    const writes = stubOverrides();
    await renderEditor("실행");
    expect(pill("backend").textContent).toBe("노드별 다름 1");
    await togglePill("backend");
    await chooseOption("node-off 백엔드", "기본값 따름");
    await togglePill("max_turns");
    setInput("node-b 최대 턴", "12");
    await save();
    expect(overridesOf(writes[0], "node-off")).toEqual({});
    expect(overridesOf(writes[0], "node-b")).toEqual({ disallowed_tools: ["Bash"] });
    expect(pill("backend").textContent).toBe("모든 노드 같음");
    expect(pill("max_turns").textContent).toBe("모든 노드 같음");
  });

  it("덮어쓰기만 바꿔도 그 칸의 탭에 변경이 잡히고 버리기로 되돌아간다", async () => {
    stubOverrides();
    await renderEditor("실행");
    await togglePill("backend");
    await chooseOption("node-a 백엔드", "codex");
    expect(pill("backend").textContent).toBe("노드별 다름 2");
    expect(tabDot("실행")).not.toBeNull();
    expect(tabDot("노드")).toBeNull();
    expect(footerText()).toContain("실행 1곳");
    expect(footerText()).not.toContain("노드 1곳");
    await clickAndSettle("버리기", footer());
    expect(pill("backend").textContent).toBe("노드별 다름 1");
    expect(choiceTrigger("node-a 백엔드").textContent).toBe("기본값 따름");
    expect(tabDot("실행")).toBeNull();
    expect(footerText()).not.toContain("실행 1곳");
  });

  it("이름만 바꿔 저장해도 overrides 가 읽은 값 그대로 실린다", async () => {
    const writes = stubOverrides();
    await renderEditor("개요");
    setInput("이름", "바뀐 이름");
    await save();
    expect(writes[0].node_bindings).toEqual(overrideProfile.node_bindings);
  });

  it("금지 도구를 이 노드만 직접 정하면 기본 목록을 복사해 고쳐 싣는다", async () => {
    const writes = stubOverrides();
    await renderEditor("도구와 권한");
    await togglePill("disallowed_tools");
    await chooseOption("node-a 금지 도구", "이 노드만 직접 정함");
    const list = document.body.querySelector<HTMLElement>('[data-testid="tool-list-disallowed-node-a"]')!;
    expect(Array.from(list.querySelectorAll("[data-tool]"), (item) => item.getAttribute("data-tool"))).toEqual(["Write", "Edit"]);
    await clickAndSettle("Write 빼기", list);
    await save();
    expect(overridesOf(writes[0], "node-a")).toEqual({ disallowed_tools: ["Edit"] });
    expect(writes[0].disallowed_tools).toEqual(["Write", "Edit"]);
  });

  it("노드 비교표가 노드별 차이를 보이고 배치를 누르면 작업 폴더에 초점이 간다", async () => {
    stubOverrides();
    await renderEditor("노드");
    const matrix = () => document.body.querySelector<HTMLElement>('[data-testid="agent-node-matrix"]')!;
    const cell = (row: string, nodeId: string) =>
      matrix().querySelector<HTMLElement>(`[data-matrix-row="${row}"] [data-matrix-node="${nodeId}"]`)!;
    expect(Array.from(matrix().querySelectorAll("thead [data-matrix-node]"), (head) => head.getAttribute("data-matrix-node")))
      .toEqual(["node-a", "node-b", "node-off", "node-c"]);
    expect(cell("max_turns", "node-b").textContent).toBe("40");
    expect(cell("max_turns", "node-a").textContent).toBe("같음");
    expect(cell("backend", "node-off").textContent).toBe("codex");
    expect(cell("placement", "node-c").textContent).toContain("없음");
    expect(matrix().querySelector('thead [data-matrix-node="node-off"]')!.textContent).toContain("연결 끊김");
    click("node-c에 배치");
    await settle();
    expect(cell("placement", "node-c").textContent).toBe("있음");
    expect(document.activeElement).toBe(field("작업 폴더 4"));
  });
});
