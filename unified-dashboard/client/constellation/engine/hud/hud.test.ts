/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hud } from "./index";
import { makeSystem } from "../systems";
import type { HudText, SessionSnapshot, SystemSnapshot } from "../types";

const text: HudText = {
  states: { draft: "초안", queue: "대기", run: "진행", block: "막힘", ask: "질문", review: "검토" },
  roles: { owner: "담당", planet: "본성", moon: "위성" },
  sessionStatus: { completed: "완료", running: "실행", error: "오류" },
  events: { birth: "탄생", run: "실행", death: "소멸" },
};

function session(id: string, message: string): SessionSnapshot {
  return {
    id,
    parentId: null,
    displayName: id,
    agentName: "에이전트",
    node: "node-1",
    modelLabel: "opus",
    message,
    status: "completed",
    updatedAt: "2026-12-13T12:00:00Z",
  };
}

function system(...messages: string[]): SystemSnapshot {
  return {
    cardId: "card-a",
    no: 12,
    title: "카드",
    state: "run",
    owner: null,
    sessions: messages.map((message, index) => session(`s${index}`, message)),
  };
}

let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: () => false,
  }));
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, writable: true, value: () => [] });
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    writable: true,
    value: () => ({ finished: Promise.resolve(), cancel() {} }),
  });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Hud 위성 레이블", () => {
  it("메시지만 바뀐 갱신이 오면 같은 위성 레이블 요소의 글자만 바꾼다", () => {
    const hud = new Hud(host, { text });
    const first = system("첫 번째 메시지", "두 번째 메시지", "세 번째 메시지");
    hud.setModels([makeSystem(first)], [first.state]);
    hud.select(0);

    const before = [...host.querySelectorAll<HTMLElement>(".lbl.orb")];
    expect(before).toHaveLength(3);
    const target = before.find((button) => button.textContent?.includes("두 번째 메시지"));
    expect(target).toBeTruthy();

    const next = system("첫 번째 메시지", "새로 온 메시지", "세 번째 메시지");
    hud.setModels([makeSystem(next)], [next.state]);

    const after = [...host.querySelectorAll<HTMLElement>(".lbl.orb")];
    const updated = after.find((button) => button.textContent?.includes("새로 온 메시지"));
    expect(updated).toBe(target);
    expect(target!.querySelector(".last")?.textContent).toBe("새로 온 메시지");
  });
});
