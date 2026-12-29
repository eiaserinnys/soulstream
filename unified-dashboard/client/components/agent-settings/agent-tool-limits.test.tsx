/**
 * @vitest-environment happy-dom
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { jsonResponse } from "../../tests/dom_test_helpers";
import { profile } from "./__tests__/agent-test-fixtures";
import {
  clickAndSettle,
  agentRow, choiceText, chooseOption, click, connectNodes, disposeAgentSettings, openOptions, openTab,
  renderEditor, resetPortraits, save, setInput, stubEditorFetch,
} from "./__tests__/agent-test-support";

const toolLimitProfile = {
  ...profile,
  allowed_tools: null,
  disallowed_tools: [],
  claude_permission_mode: "dontAsk",
};

function stubProfiles(profiles: unknown[]) {
  const writes: Array<Record<string, unknown>> = [];
  stubEditorFetch({ profiles, handle: ({ method, body }) => {
    if (method !== "PUT") return undefined;
    writes.push(body);
    return jsonResponse({ ...(profiles[0] as object), ...body, version: 3 + writes.length });
  } });
  return writes;
}

const toolItems = (list: string) =>
  Array.from(document.body.querySelectorAll(`[data-testid="tool-list-${list}"] [data-tool]`), (item) => item.getAttribute("data-tool"));

function addTool(list: string, value: string) {
  setInput(`${list}에 추가할 도구`, value);
  click(`${list}: 도구 추가`);
}

async function saveAfterRename(name: string) {
  openTab("개요");
  setInput("이름", name);
  await save();
  openTab("도구와 권한");
}

beforeEach(() => {
  resetPortraits();
  connectNodes("node-a");
});
afterEach(disposeAgentSettings);

describe("에이전트 도구와 권한", () => {
  it("shows follow-node, empty custom list and permission mode from the loaded profile", async () => {
    stubProfiles([toolLimitProfile, { ...profile, agent_id: "agent-q", name: "라온빈" }]);
    await renderEditor("도구와 권한");

    expect(choiceText("허용 도구")).toBe("미설정");
    expect(choiceText("금지 도구")).toBe("직접 정함");
    expect(toolItems("disallowed")).toEqual([]);
    expect(choiceText("권한 모드")).toBe("dontAsk");

    flushSync(() => agentRow("라온빈").click());
    expect(choiceText("허용 도구")).toBe("미설정");
    expect(choiceText("금지 도구")).toBe("미설정");
    expect(choiceText("권한 모드")).toBe("미설정");
  });

  it("sends the three tool limit fields unchanged when the loaded values are not edited", async () => {
    const writes = stubProfiles([{ ...toolLimitProfile, allowed_tools: ["Read", "Bash"] }]);
    await renderEditor();
    await saveAfterRename("새 이름");

    expect(writes[0]).toMatchObject({ allowed_tools: ["Read", "Bash"], disallowed_tools: [], claude_permission_mode: "dontAsk" });
  });

  it("separates follow-node, empty custom list and trimmed items in the saved body", async () => {
    const writes = stubProfiles([profile]);
    await renderEditor();
    await saveAfterRename("새 이름");
    expect(writes[0]).toMatchObject({ allowed_tools: null, disallowed_tools: null, claude_permission_mode: null });

    await chooseOption("허용 도구", "직접 정함");
    await chooseOption("금지 도구", "직접 정함");
    for (const value of ["  Write  ", "   ", "mcp__soulstream__create_agent_session"]) {
      addTool("금지 도구", value);
    }
    await chooseOption("권한 모드", "plan");
    await save();
    expect(writes[1]).toMatchObject({
      allowed_tools: [],
      disallowed_tools: ["Write", "mcp__soulstream__create_agent_session"],
      claude_permission_mode: "plan",
    });

    click("Write 빼기");
    await chooseOption("허용 도구", "미설정");
    await chooseOption("권한 모드", "미설정");
    await save();
    expect(writes[2]).toMatchObject({
      allowed_tools: null,
      disallowed_tools: ["mcp__soulstream__create_agent_session"],
      claude_permission_mode: null,
    });
  });

  it("shows the always-loaded tools list and sends it in the saved body", async () => {
    const writes = stubProfiles([{ ...toolLimitProfile, always_load_tools: ["mcp__soulstream__load_skill"] }]);
    await renderEditor("도구와 권한");

    expect(choiceText("처음부터 싣는 도구")).toBe("직접 정함");
    expect(toolItems("always-load")).toEqual(["mcp__soulstream__load_skill"]);

    addTool("처음부터 싣는 도구", "  mcp__soulstream__create_card  ");
    await save();
    expect(writes[0]).toMatchObject({
      always_load_tools: ["mcp__soulstream__load_skill", "mcp__soulstream__create_card"],
    });
  });

  it("shows an unset always-loaded tools list and sends null for it", async () => {
    const writes = stubProfiles([profile]);
    await renderEditor("도구와 권한");

    expect(choiceText("처음부터 싣는 도구")).toBe("미설정");
    await saveAfterRename("새 이름");
    expect(writes[0]).toMatchObject({ always_load_tools: null });
  });

  it("deletes list rows and alias rows with named icon buttons and keeps focus on the same row", async () => {
    const writes = stubProfiles([{
      ...toolLimitProfile,
      aliases: [{ id: "first", default_preset: "" }, { id: "second", default_preset: "p" }],
      disallowed_tools: ["Write", "Read"],
    }]);
    await renderEditor();
    const expectIconCap = (label: string) => {
      const button = document.body.querySelector(`button[aria-label="${label}"]`);
      expect(button?.getAttribute("data-slot"), label).toBe("dashboard-icon-cap");
      expect(button?.textContent, label).toBe("");
    };

    expectIconCap("별칭 1 삭제");
    click("별칭 1 삭제");
    expect((document.activeElement as HTMLInputElement).value).toBe("second");
    openTab("도구와 권한");
    expectIconCap("Write 빼기");
    click("Write 빼기");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Read 빼기");
    await save();
    expect(writes[0]).toMatchObject({ aliases: [{ id: "second", default_preset: "p" }], disallowed_tools: ["Read"] });
  });

  it("focuses a newly added alias or atom source and returns to the add button after deleting it", async () => {
    stubProfiles([{ ...profile, aliases: [], atom_contexts: [] }]);
    await renderEditor();
    const focused = () => document.activeElement as HTMLElement;

    click("별칭 추가");
    expect(focused().getAttribute("aria-label")).toBe("별칭 ID");
    openTab("지침");
    click("소스 추가");
    click("소스 추가");
    const sources = document.body.querySelectorAll('input[aria-label="Atom node UUID"]');
    expect(focused()).toBe(sources[1]);

    const remove = document.body.querySelector('button[aria-label="Atom 컨텍스트 1 삭제"]');
    expect(remove?.getAttribute("data-slot")).toBe("dashboard-icon-cap");
    expect(remove?.textContent).toBe("");
    click("Atom 컨텍스트 1 삭제");
    expect(focused().getAttribute("aria-label")).toBe("Atom node UUID");
    click("Atom 컨텍스트 1 삭제");
    expect(focused().textContent).toBe("소스 추가");
  });

  it("offers the same permission modes as the agent profile contract", async () => {
    const contract = readFileSync(path.resolve(__dirname, "../../../../packages/agent-profile-contract/src/profile_schema.ts"), "utf8");
    const declared = contract.match(/CLAUDE_PERMISSION_MODES = \[([^\]]*)\]/)?.[1];
    const modes = Array.from(declared!.matchAll(/"([^"]+)"/g), (match) => match[1]);
    stubProfiles([profile]);
    await renderEditor("도구와 권한");

    expect(await openOptions("권한 모드")).toEqual(["미설정", ...modes]);
  });

  it("states which backends each tool limit applies to", async () => {
    stubProfiles([profile]);
    await renderEditor("도구와 권한");

    expect(document.body.textContent).toContain("Claude는 모든 칸, Codex는 MCP 금지와 Bash만 적용");
    await clickAndSettle("자세히");

    expect(document.body.textContent).toContain("Claude는 네 칸이 모두 걸리며, 처음부터 싣는 도구는 Claude 세션의 소울스트림 MCP 도구에만 해당합니다. Gemini는 권한 모드가 dontAsk일 때만 걸리고, Codex는 MCP 도구 금지와 Bash 항목만, OpenCode는 소울스트림 MCP 도구 금지만 걸립니다. 비워 두면 해당 제한을 지정하지 않습니다. 바꾼 값은 새 세션부터 걸립니다.");
  });
});
