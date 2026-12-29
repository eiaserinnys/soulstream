/** @vitest-environment happy-dom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ChatMessage } from "../../lib/flatten-tree";
import { ChatMessageItem } from "./ChatMessageItem";
import { NoticeInputLinesProvider } from "./NoticeInputRow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const SYSTEM_TEXT = "[하위 세션 확인]\n하위 세션의 응답이 없습니다.\n\n세션: 표본 세션";

function input(role: "user" | "intervention", callerInfo: ChatMessage["callerInfo"], content = SYSTEM_TEXT): ChatMessage {
  return { id: `${role}-${callerInfo?.source}`, role, content, callerInfo, treeNodeId: "node", treeNodeType: role } as ChatMessage;
}

describe("PAS 알림 입력 한 줄", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    host = document.createElement("div");
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
  });

  const render = (msg: ChatMessage, pas: boolean) => {
    const item = <ChatMessageItem msg={msg} presentation="manuscript" />;
    act(() => root.render(pas ? <NoticeInputLinesProvider>{item}</NoticeInputLinesProvider> : item));
  };
  const line = () => host.querySelector<HTMLButtonElement>('[data-slot="notice-input-row"] button[aria-expanded]');
  const bubble = () => host.querySelector("[data-chat-manuscript-user-row]");

  it.each(["user", "intervention"] as const)("PAS의 system %s 입력은 이름표와 요약 한 줄이고 누르면 본문이 보인다", (role) => {
    render(input(role, { source: "system" }), true);

    expect(bubble()).toBeNull();
    expect(line()?.getAttribute("aria-expanded")).toBe("false");
    expect(line()?.querySelector('[data-slot="status-chip"]')?.textContent).toBe("하위 세션 확인");
    expect(line()?.textContent).toContain("하위 세션의 응답이 없습니다.");
    expect(host.textContent).not.toContain("세션: 표본 세션");

    act(() => line()!.click());

    expect(line()?.getAttribute("aria-expanded")).toBe("true");
    expect(bubble()?.textContent).toContain("세션: 표본 세션");
  });

  it("직접 쓴 글은 PAS에서도 말풍선이다", () => {
    render(input("user", { source: "browser", user_id: "user@example.com" }, "직접 쓴 글"), true);

    expect(line()).toBeNull();
    expect(bubble()?.textContent).toContain("직접 쓴 글");
  });

  it("PAS 표시가 없으면 system 입력도 말풍선이다", () => {
    render(input("intervention", { source: "system" }), false);

    expect(line()).toBeNull();
    expect(bubble()?.textContent).toContain("세션: 표본 세션");
  });
});
