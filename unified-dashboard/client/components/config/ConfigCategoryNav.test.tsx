/** @vitest-environment jsdom */

import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfigCategoryNav } from "./ConfigCategoryNav";
import { visibleConfigTabs } from "./configTabs";
import { createI18n } from "@soulstream/i18n";
import { createDomView } from "../../tests/dom_test_helpers";

const ROW_HEIGHT = 44;
const NAV_HEIGHT = 100;
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  ({ container, root } = createDomView());
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.tagName === "NAV" ? NAV_HEIGHT : 0; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.tagName === "NAV") return { top: 0, bottom: NAV_HEIGHT, height: NAV_HEIGHT } as DOMRect;
    const nav = this.closest("nav")!;
    const index = [...nav.querySelectorAll("button")].indexOf(this as HTMLButtonElement);
    const top = index * ROW_HEIGHT - nav.scrollTop;
    return { top, bottom: top + ROW_HEIGHT, height: ROW_HEIGHT } as DOMRect;
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tabs = visibleConfigTabs(true, createI18n("ko").t, false, [], true);
const render = (activeCategory: string, onSelect = vi.fn()) => act(async () => root.render(<ConfigCategoryNav categories={[]} tabs={tabs} activeCategory={activeCategory} onSelect={onSelect} />));
const nav = () => container.querySelector("nav")!;
const row = (name: string) => [...nav().querySelectorAll("button")][tabs.findIndex(tab => tab.id === name)];

it("목차 밖에서 정해진 칸이 안 보이면 목차 스크롤 영역만 움직여 그 칸을 다 보이게 한다", async () => {
  await render("appearance");
  expect(nav().scrollTop).toBe(0);
  await render("coding_agents");
  const box = row("coding_agents").getBoundingClientRect();
  expect(nav().scrollTop).toBeGreaterThan(0);
  expect(box.top).toBeGreaterThanOrEqual(0);
  expect(box.bottom).toBeLessThanOrEqual(NAV_HEIGHT);
  await render("agents");
  const moved = row("agents").getBoundingClientRect();
  expect(moved.top).toBeGreaterThanOrEqual(0);
  expect(moved.bottom).toBeLessThanOrEqual(NAV_HEIGHT);
});

it("처음부터 열린 칸이 안 보이는 자리에 있어도 처음 그릴 때 보이게 한다", async () => {
  await render("coding_agents");
  const box = row("coding_agents").getBoundingClientRect();
  expect(box.top).toBeGreaterThanOrEqual(0);
  expect(box.bottom).toBeLessThanOrEqual(NAV_HEIGHT);
});

it("목차를 직접 누르면 일부만 보이는 칸이어도 목차가 움직이지 않는다", async () => {
  const onSelect = vi.fn();
  await render("appearance", onSelect);
  await act(async () => row("persistent").click());
  await render("persistent", onSelect);
  expect(onSelect).toHaveBeenCalledWith("persistent");
  expect(nav().scrollTop).toBe(0);
});

it("목차는 승인 시안의 다섯 묶음과 항목 순서를 따른다", async () => {
  await render("appearance");
  expect([...nav().querySelectorAll("section")].map(section => [
    section.querySelector("h3")!.textContent,
    [...section.querySelectorAll("button")].map(button => button.textContent),
  ])).toEqual([
    ["개인 환경", ["화면과 읽기", "로그인", "외부 에이전트", "연결된 앱", "접속 링크", "웹훅", "내 활동", "알림"]],
    ["세션과 작업", ["영구 에이전트 세션", "영구 세션 기본 모델", "요약", "카드 실행", "반복 작업", "자동화"]],
    ["에이전트", ["에이전트 팀", "에이전트", "컨텍스트 번들", "MCP", "Atom", "스킬과 카탈로그", "모델 카탈로그"]],
    ["노드와 연결", ["노드", "노드 배치와 격리", "AI 연결과 사용량", "Git과 저장소", "설치 환경", "런타임 설정"]],
    ["기록과 관리", ["세션 통계", "사용 로그", "감사 로그", "요청 검수", "권한 충돌", "폴더 없는 페이지", "사서", "인계", "사용자", "폴더 접근 권한 확인", "파일 저장소"]],
  ]);
});
