/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@soulstream/i18n";
import { getI18n, setI18n } from "react-i18next";

import { jsonResponse } from "../../tests/dom_test_helpers";
import {
  choiceText, chooseOption, click, connectNodes, disposeAgentSettings, field, openTab, renderEditor,
  resetPortraits, save, settle, setInput, stubEditorFetch,
} from "./__tests__/agent-test-support";

const executionProfile = {
  agent_id: "agent-a", name: "Agent A", context_bundles: [], atom_contexts: [], effective_atom_contexts: [],
  default_preset: "preset-a", aliases: [], has_portrait: false, portrait: null, version: 7,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  backend: "claude", model: "model-a", max_turns: 12, context_scope: "full",
  claude_auto_memory_enabled: true,
  requires_trusted_execution: false,
  node_bindings: [{ node_id: "node-a", workspace_dir: "/workspace/a" }, { node_id: "node-b", workspace_dir: "/workspace/b" }],
  env: { KEY: "value" }, mcp_profile: "profile-a", agents_sdk: { entry_agent: "agent-a" },
};

function stubExecutionProfile() {
  const writes: Array<Record<string, unknown>> = [];
  stubEditorFetch({ profiles: [executionProfile], handle: ({ method, body }) => {
    if (method !== "PUT") return undefined;
    writes.push(body);
    return jsonResponse({ ...executionProfile, ...body, version: 7 + writes.length });
  } });
  return writes;
}

beforeEach(() => {
  resetPortraits();
  connectNodes("node-a");
});
afterEach(disposeAgentSettings);

describe("에이전트 실행 설정과 노드", () => {
  it("edits execution fields and preserves both node bindings in a versioned PUT", async () => {
    const writes = stubExecutionProfile();
    await renderEditor("노드");
    expect(choiceText("노드 1")).toBe("node-a");
    expect(choiceText("노드 2")).toBe("node-b");
    expect(field("작업 폴더 2").value).toBe("/workspace/b");
    setInput("작업 폴더 1", "/workspace/changed");
    openTab("실행");
    expect(choiceText("백엔드")).toBe("claude");
    expect(choiceText("컨텍스트 범위")).toBe("full");
    expect(choiceText("자동 메모리")).toBe("켬");
    expect(choiceText("신뢰 실행 필요")).toBe("끔");
    expect(field("최대 턴").value).toBe("12");
    await chooseOption("백엔드", "codex");
    await chooseOption("컨텍스트 범위", "focused");
    await save();
    expect(writes[0]).toMatchObject({ backend: "codex", max_turns: 12, context_scope: "focused",
      claude_auto_memory_enabled: true, requires_trusted_execution: false,
      node_bindings: [{ node_id: "node-a", workspace_dir: "/workspace/changed" }, { node_id: "node-b", workspace_dir: "/workspace/b" }], expected_version: 7 });
    for (const key of ["model", "env", "mcp_profile", "agents_sdk"]) expect(writes[0]).not.toHaveProperty(key);
  });

  it("sends null when an execution field returns to following the node", async () => {
    const writes = stubExecutionProfile();
    await renderEditor("실행");
    await chooseOption("백엔드", "미설정");
    setInput("최대 턴", "");
    await chooseOption("자동 메모리", "미설정");
    await save();
    expect(writes[0]).toMatchObject({ backend: null, max_turns: null, claude_auto_memory_enabled: null });
  });

  it("removes one binding, preserves the disconnected one, and blocks incomplete rows", async () => {
    const writes = stubExecutionProfile();
    await renderEditor("노드");
    click("노드 연결 1 삭제");
    await save();
    expect(writes[0]).toMatchObject({ node_bindings: [{ node_id: "node-b", workspace_dir: "/workspace/b" }] });
    click("노드 연결 추가");
    await save();
    expect(writes).toHaveLength(1);
    expect(document.body.textContent).toContain("노드를 선택하세요");
    expect(document.body.textContent).toContain("작업 폴더를 입력하세요");
    await chooseOption("노드 2", "node-a");
    await save();
    expect(writes).toHaveLength(1);
    expect(document.body.textContent).toContain("작업 폴더를 입력하세요");
  });
});

it("warns before saving host access", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const writes = stubExecutionProfile();
  await renderEditor("실행");
  const toggle = document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="관리자 실행 전용"]')!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  const warning = "관리자 실행에서 지식, 파일, 셸에 접근할 수 있습니다.";
  expect(toggle.closest(".agent-form-control")?.querySelector("p")?.textContent).toBe(warning);
  expect(toggle.closest(".agent-form-control")?.querySelector("p")?.hasAttribute("role")).toBe(false);
  toggle.click();
  await settle();
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(toggle.closest(".agent-form-control")?.querySelector("p")?.textContent).toBe(warning);
  expect(toggle.closest(".agent-form-control")?.querySelector("p")?.getAttribute("role")).toBe("alert");
  await save();
  expect(writes[0]).toMatchObject({ allow_host_and_knowledge: true });
});

it("labels host and knowledge access Admin runs only", async () => {
  const previous = getI18n();
  setI18n(createI18n("en"));
  try {
    stubExecutionProfile();
    await renderEditor("Execution");
    expect(document.querySelector('[role="switch"][aria-label="Admin runs only"]')).not.toBeNull();
  } finally {
    setI18n(previous);
  }
});
