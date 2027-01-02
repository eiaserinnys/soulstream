/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callouts } from "./callouts";
import * as router from "./router";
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

    const before = hud.orbits.map(a => a.b);
    expect(before).toHaveLength(3);
    const target = before.find((button) => button.textContent?.includes("두 번째 메시지"));
    expect(target).toBeTruthy();

    const next = system("첫 번째 메시지", "새로 온 메시지", "세 번째 메시지");
    hud.setModels([makeSystem(next)], [next.state]);

    const after = hud.orbits.map(a => a.b);
    const updated = after.find((button) => button.textContent?.includes("새로 온 메시지"));
    expect(updated).toBe(target);
    expect(target!.querySelector(".last")?.textContent).toBe("새로 온 메시지");
  });

  it("행성 이름표는 보이는 역할 표식이 없고 aria-label에 행성 문구를 두며, 위성 이름표에는 위성 표식을 붙이고 담당 문구는 항성에만 둔다", () => {
    const hud = new Hud(host, { text });
    const withParent = (id: string, message: string, parentId: string | null): SessionSnapshot => ({
      ...session(id, message),
      parentId,
    });
    const snapshot: SystemSnapshot = {
      cardId: "card-a",
      no: 12,
      title: "카드",
      state: "run",
      owner: session("A", "담당 메시지"),
      sessions: [
        withParent("B", "B 메시지", null),
        withParent("C", "C 메시지", null),
        withParent("D", "D 메시지", "B"),
        withParent("E", "E 메시지", "D"),
        withParent("F", "F 메시지", null),
      ],
    };
    hud.setModels([makeSystem(snapshot)], [snapshot.state]);
    hud.select(0);

    const labels = hud.orbits.map(a => a.b);
    const labelOf = (title: string) => labels.find((button) => button.textContent?.includes(title))!;
    for (const title of ["B 메시지", "C 메시지", "F 메시지"]) {
      const button = labelOf(title);
      expect(button.querySelector(".readout i")).toBeNull();
      expect(button.textContent).not.toContain("본성");
      expect(button.textContent).not.toContain("담당");
      expect(button.getAttribute("aria-label")).toContain("본성");
      expect(button.getAttribute("aria-label")).not.toContain("담당");
    }
    for (const title of ["D 메시지", "E 메시지"]) {
      const button = labelOf(title);
      expect(button.querySelector(".readout i")?.textContent).toBe("위성");
      expect(button.getAttribute("aria-label")).toContain("위성");
    }
    const star = host.querySelector<HTMLElement>('button[data-i="0"]');
    expect(star?.getAttribute("aria-label")).toContain("담당");
  });

  it("세션 깊이가 1에서 2로, 2에서 1로 바뀌면 같은 이름표 요소의 표식이 더해지고 지워진다", () => {
    const hud = new Hud(host, { text });
    const snapshot = (parentId: string | null): SystemSnapshot => ({
      cardId: "card-a",
      no: 12,
      title: "카드",
      state: "run",
      owner: session("A", "담당 메시지"),
      sessions: [{ ...session("P", "부모 메시지"), parentId: null }, { ...session("B", "B 메시지"), parentId }],
    });
    hud.setModels([makeSystem(snapshot(null))], ["run"]);
    hud.select(0);
    const findLabel = () => hud.orbits.map(a => a.b).find((button) => button.textContent?.includes("B 메시지"))!;
    const label = findLabel();
    expect(label.querySelector(".readout i")).toBeNull();
    expect(label.getAttribute("aria-label")).toContain("본성");

    hud.setModels([makeSystem(snapshot("P"))], ["run"]);
    const deeper = findLabel();
    expect(deeper).toBe(label);
    expect(deeper.querySelector(".readout i")?.textContent).toBe("위성");
    expect(deeper.getAttribute("aria-label")).toContain("위성");

    hud.setModels([makeSystem(snapshot(null))], ["run"]);
    const shallower = findLabel();
    expect(shallower).toBe(label);
    expect(shallower.querySelector(".readout i")).toBeNull();
    expect(shallower.getAttribute("aria-label")).toContain("본성");
    expect(shallower.getAttribute("aria-label")).not.toContain("담당");
  });
});

it("닫을 때 투명한 궤도는 즉시 없애고 보이는 궤도만 페이드한다", async () => {
  const hud = new Hud(host, { text });
  const card = system("첫째", "둘째");
  hud.setModels([makeSystem(card)], [card.state]);
  hud.select(0);
  const hidden = hud.orbits[0]!.frame;
  const visible = hud.orbits[1]!.frame;
  hidden.style.opacity = "0";
  visible.style.opacity = "1";
  const skip = vi.spyOn(hidden, "animate");
  const fade = vi.spyOn(visible, "animate");
  hud.removeOrbits();
  await Promise.resolve();
  expect(skip).not.toHaveBeenCalled();
  expect(hidden.isConnected).toBe(false);
  expect(fade).toHaveBeenCalledOnce();
  expect(visible.isConnected).toBe(true);
  await Promise.resolve();
  expect(visible.isConnected).toBe(false);
});

it("연결선의 그리기가 끝나야 다음 꼬리를 만든다", () => {
  const hud = new Hud(host, { text });
  const tag = hud.pasSpring;
  hud.points = [[20, 20, 1]];
  let x = 20;
  vi.spyOn(router, "routeLeaders").mockImplementation(([entry]) => {
    entry!.path = [[x += 50, 20], [0, 0]];
    return () => true;
  });
  const reads = vi.spyOn(tag.line, "getAnimations");
  let progress = 0.5;
  const draw = vi.spyOn(tag.line, "animate").mockImplementation(() => ({
    effect: { getComputedTiming: () => ({ progress }) },
  } as Animation));
  const update = () => callouts(hud, [tag], []);
  update();
  tag.line.dispatchEvent(new Event("transitionrun"));
  update();
  expect(draw).not.toHaveBeenCalled();
  tag.line.dispatchEvent(new Event("transitionend"));
  update();
  const first = tag.tail?.el;
  expect(first).toBeDefined();
  update();
  expect(reads).not.toHaveBeenCalled();
  expect(tag.tail?.el).toBe(first);
  progress = 1;
  update();
  expect(tag.tail?.el).not.toBe(first);
  expect(draw).toHaveBeenCalledTimes(2);
  expect(reads).not.toHaveBeenCalled();
});

it("전이 이벤트가 오지 않은 새 선도 다음 프레임 뒤에는 경로가 바뀌면 다시 그린다", () => {
  const hud = new Hud(host, { text });
  const tag = hud.pasSpring;
  hud.points = [[20, 20, 1]];
  let x = 20;
  vi.spyOn(router, "routeLeaders").mockImplementation(([entry]) => {
    entry!.path = [[x += 50, 20], [0, 0]];
    return () => true;
  });
  const draw = vi.spyOn(tag.line, "animate").mockImplementation(() => ({
    effect: { getComputedTiming: () => ({ progress: 1 }) },
  } as Animation));
  callouts(hud, [tag], []);
  expect(tag.line.classList.contains("linked")).toBe(true);
  callouts(hud, [tag], []);
  expect(draw).toHaveBeenCalledOnce();
  expect(tag.tail?.el.isConnected).toBe(true);
});

it("--ar-lock 이 140ms 여도 .14s 여도 lockMs 는 140", () => {
  const lockMs = (value: string) => {
    document.documentElement.style.setProperty("--ar-lock", value);
    const { metrics } = new Hud(host, { text });
    document.documentElement.style.removeProperty("--ar-lock");
    return metrics.lockMs;
  };
  expect(lockMs("140ms")).toBe(140);
  expect(lockMs(".14s")).toBe(140);
});

it("다이얼은 같은 글 노드에 새 방위각을 쓴다", () => {
  const hud = new Hud(host, { text });
  hud.annotate([]);
  const node = hud.dial!.firstChild;
  hud.basis[2] = [1, 0, 0];
  hud.annotate([]);
  expect(hud.dial!.firstChild).toBe(node);
  expect(node?.textContent).toContain("AZ 090°");
});

it("궤도 제거 시 연결된 선만 투명해진 뒤 지운다", async () => {
  const hud = styledHud();
  const card = system("첫째", "둘째");
  hud.setModels([makeSystem(card)], [card.state]);
  hud.select(0);
  hud.width = 1440;
  hud.height = 900;
  hud.points = [[720, 450, 1], [100, 100, 1]];
  hud.moons = [[300, 300, 1], [350, 300, -1]];
  hud.annotate([]);
  const linked = hud.orbits[0]!.line;
  const hidden = hud.orbits[1]!.line;
  linked.classList.add("linked");
  const fade = vi.spyOn(linked, "animate");
  const skip = vi.spyOn(hidden, "animate");
  hud.removeOrbits();
  await Promise.resolve();
  expect(fade).toHaveBeenCalledWith([{ opacity: 0 }], expect.objectContaining({ duration: 180 }));
  expect(linked.isConnected).toBe(true);
  expect(skip).not.toHaveBeenCalled();
  expect(hidden.isConnected).toBe(false);
  await Promise.resolve();
  expect(linked.isConnected).toBe(false);
});

function styledHud() {
  const style = document.createElement("style");
  style.textContent = readFileSync(import.meta.dirname + "/../../constellation-tokens.css", "utf8");
  host.append(style);
  return Object.assign(new Hud(host, { text }), { rightEdge: 1440, centerOffsetX: 720, originY: 450 });
}

function detail(count: number, moons = false) {
  const hud = styledHud();
  const card = system(...Array(count).fill("메시지"));
  card.sessions[0]!.status = "running";
  card.sessions[1]!.status = "error";
  if (moons) {
    card.sessions[0]!.parentId = card.sessions[2]!.id;
    card.sessions[1]!.parentId = card.sessions[2]!.id;
  }
  hud.setModels([makeSystem(card)], ["run"]);
  hud.select(0);
  hud.width = 1440;
  hud.height = 900;
  hud.points = [[720, 450, 1], [100, 100, 1]];
  hud.moons = hud.orbits.map((_, i) => [300 + i * 10, 300, 1]);
  hud.annotate([]);
  const running = hud.orbits.find(a => a.node.session.status === "running")!;
  return { hud, card, running };
}

it("실행 위성만 호를 보이고 완료 갱신에서 지운다", () => {
  const { hud, card, running } = detail(3);
  expect(running.frame.querySelector(".running-mark")).toBeTruthy();
  for (const a of hud.orbits) {
    if (a !== running) expect(a.frame.querySelector(".running-mark")).toBeNull();
  }
  const done = { ...card, sessions: card.sessions.map(s => ({ ...s, status: "completed" as const })) };
  hud.setModels([makeSystem(done)], ["run"]);
  expect(host.querySelector(".running-mark")).toBeNull();
});

it("엔진 시간에 따라 호가 돌고 동작 줄이기에서는 멈춘다", () => {
  const { hud, running } = detail(3);
  const angle = (time: number) => {
    hud.time = time;
    hud.annotate([]);
    return running.frame.querySelector(".running-mark")?.getAttribute("transform");
  };
  expect(angle(0)).not.toBe(angle(0.3));
  hud.reduced = true;
  expect(angle(0.6)).toBe(angle(0.9));
});

it("큰 카드에서 실행 위성만 축소를 면제한다", () => {
  const { hud, running } = detail(61);
  expect(running.frame.classList.contains("minor")).toBe(false);
  expect(hud.orbits.filter(a => a !== running).every(a => a.frame.classList.contains("minor"))).toBe(true);
});

it("실행 중인 달만 행성 최소 크기로 표시한다", () => {
  const { hud, running } = detail(3, true);
  const inactive = hud.orbits.find(a => a.node.session.status === "error")!;
  expect(running.radius).toBe(hud.metrics.planetRadius + 0.5);
  expect(inactive.radius).toBe(hud.metrics.key + 0.5);
});

it("실행 중에는 호 묶음의 회전만 바꾸고 완료하면 실행 클래스와 받침선을 지운다", () => {
  const { hud, card, running } = detail(3, true);
  const { frame } = running;
  expect(frame.classList.contains("running")).toBe(true);
  const mark = frame.querySelector("g.running-mark")!;
  expect(mark.querySelector(".running-halo")).toBeTruthy();
  const observer = new MutationObserver(() => {});
  observer.observe(frame, { attributes: true, subtree: true });
  hud.time += 0.3;
  hud.annotate([]);
  const writes = observer.takeRecords();
  observer.disconnect();
  expect(writes.map(write => write.attributeName)).toEqual(["transform"]);
  expect(writes[0]!.target).toBe(mark);
  const sessions = card.sessions.map(s => ({ ...s, status: "completed" as const }));
  hud.setModels([makeSystem({ ...card, sessions })], ["run"]);
  expect(frame.classList.contains("running")).toBe(false);
  expect(frame.querySelector(".running-halo")).toBeNull();
});

it("조준선은 즉시 붙이고 처음 보이는 위성의 이름표와 선만 순서대로 붙인다", async () => {
  const hud = styledHud();
  const card = system("앞", "뒤");
  hud.setModels([makeSystem(card)], ["run"]);
  hud.select(0);
  const labels = () => [...host.querySelectorAll(".lbl.orb")];
  expect(labels()).toHaveLength(0);
  expect(host.querySelectorAll(".frame[data-j]")).toHaveLength(2);
  hud.width = 1440;
  hud.height = 900;
  hud.points = [[720, 450, 1], [100, 100, 1]];
  for (const a of hud.orbits) {
    vi.spyOn(a.b, "getBoundingClientRect").mockImplementation(() => new DOMRect(a.x - a.rx, a.y - a.ry, 2 * a.rx, 2 * a.ry));
  }
  const place = (first: number, second: number) => {
    hud.moons = [[610, 415, first], [830, 480, second]];
    hud.annotate([]);
  };
  place(-1, 1);
  const back = labels()[0]!;
  expect(labels()).toHaveLength(1);
  expect(back.matches(":not([hidden])")).toBe(true);
  expect(hud.orbits[1]!.line.isConnected).toBe(true);
  place(1, -1);
  expect(back.hasAttribute("hidden")).toBe(true);
  hud.setModels([makeSystem(system("앞", "새 내용"))], ["run"]);
  place(1, 1);
  expect(labels().map(b => b.getAttribute("data-sid"))).toEqual(["s0", "s1"]);
  expect(labels()[1]).toBe(back);
  expect(back.hasAttribute("hidden")).toBe(false);
  expect(back.textContent).toContain("새 내용");
  hud.removeOrbits();
  await Promise.resolve();
  await Promise.resolve();
  expect(labels()).toHaveLength(0);
});

it("remeasures labels only after resize", () => {
  const hud = styledHud();
  hud.setModels([makeSystem(system("test"))], ["run"]);
  hud.width = 1440;
  hud.height = 900;
  hud.points = [[610, 415, 1], [100, 100, 1]];
  const label = hud.springs[0]!.b;
  const rect = vi.spyOn(label, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 80, 24));
  const width = vi.spyOn(label, "offsetWidth", "get");
  const height = vi.spyOn(label, "offsetHeight", "get");
  hud.annotate([]);
  expect(rect).toHaveBeenCalled();
  rect.mockClear();
  width.mockClear();
  height.mockClear();
  hud.annotate([]);
  expect(rect).not.toHaveBeenCalled();
  expect(width).not.toHaveBeenCalled();
  expect(height).not.toHaveBeenCalled();
  hud.width++;
  hud.annotate([]);
  expect(rect).toHaveBeenCalled();
});
