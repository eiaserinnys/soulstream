/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const renderer = vi.hoisted(() => ({ time: 0, defer: false, flight: false, draws: 0, instances: [] as unknown[] }));

vi.mock("./renderer", () => ({
  ConstellationRenderer: class {
    dpr = 1;
    gl = {
      SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
      TIMEOUT_EXPIRED: 0x9119,
      fenceSync: () => {
        renderer.draws += 1;
        return {};
      },
      clientWaitSync: () => 0,
      deleteSync: () => undefined,
      flush: () => undefined,
    };
    constructor() {
      renderer.instances.push(this);
    }
    resize() {}
    prepare(ready: () => void) { if (renderer.defer) requestAnimationFrame(ready); else ready(); }
    draw(frame: { time: number; selected: number; warpSpeed: number }) { renderer.time = frame.time; renderer.flight ||= frame.selected === 0 && frame.warpSpeed > 0; }
    dispose() {}
  },
}));

import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui/shared/session-types";
import { buildSystems } from "../index/adapter";
import { ConstellationEngine, type CameraState, type HudText, type SpotlightTarget, type SystemSnapshot } from "./index";

const text: HudText = {
  states: { draft: "초안", queue: "대기", run: "진행", block: "막힘", ask: "질문", review: "검토" },
  roles: { owner: "담당", planet: "본성", moon: "위성" },
  sessionStatus: { completed: "완료", running: "실행", error: "오류" },
  events: { birth: "탄생", run: "실행", death: "소멸" },
};

const failure = { message: "실패", retry: "다시" };

function session(id: string, message: string, parentId: string | null = null) {
  return {
    id,
    parentId,
    displayName: id,
    agentName: "에이전트",
    node: "node-1",
    modelLabel: "opus",
    message,
    status: "completed" as const,
    updatedAt: "2026-12-13T12:00:00Z",
  };
}

function system(): SystemSnapshot {
  return {
    cardId: "card-a",
    no: 7,
    title: "카드",
    state: "run",
    owner: null,
    sessions: [session("child", "자식 메시지", "parent"), session("parent", "부모 메시지"), session("other", "다른 뿌리 메시지")],
  };
}

let frames: FrameRequestCallback[];
let now: number;
let camera: CameraState | null;
let hosts: HTMLElement[];

function step(count = 1): void {
  for (let index = 0; index < count; index += 1) {
    now += 16;
    const pending = frames;
    frames = [];
    for (const callback of pending) callback(now);
  }
}

function create(onSelect: (target: SpotlightTarget) => void = () => undefined) {
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 1200 });
  Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 800 });
  Object.defineProperty(canvas, "setPointerCapture", { configurable: true, value: () => undefined });
  Object.defineProperty(canvas, "releasePointerCapture", { configurable: true, value: () => undefined });
  const hud = document.createElement("div");
  hosts.push(canvas, hud);
  const engine = new ConstellationEngine({
    canvas,
    hud,
    text,
    failure,
    onSelect,
    onCamera: (state) => {
      camera = state;
    },
  });
  return { engine, canvas, hud };
}

function label(engine: ConstellationEngine, title: string): HTMLElement {
  const button = engine["hud"].orbits.map(a => a.b)
    .find((element) => element.textContent?.includes(title));
  expect(button).toBeTruthy();
  return button!;
}

beforeEach(() => {
  frames = [];
  now = 5000;
  camera = null;
  hosts = [];
  renderer.draws = 0;
  renderer.defer = false;
  renderer.flight = false;
  renderer.instances = [];
  for (const [name, value] of Object.entries({ tick: 6, key: 10, node: 3, lock: 140, interval: 900, flash: 140, star: 18, planet: 9 })) {
    document.documentElement.style.setProperty(`--ar-${name}`, String(value));
  }
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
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
});

afterEach(() => {
  for (const host of hosts) host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ConstellationEngine 위성 선택", () => {
  it("목록이 [자식, 부모, 다른 뿌리]여도 각 위성 레이블을 누르면 그 세션이 골라진다", () => {
    const selected: SpotlightTarget[] = [];
    const { engine, hud } = create((target) => selected.push(target));
    engine.update({ systems: [system()], reconnect: true });
    hud.querySelector<HTMLElement>('button[data-i="0"]')!.click();

    label(engine, "자식").click();
    expect(selected.at(-1)?.sessionId).toBe("child");

    label(engine, "부모").click();
    expect(selected.at(-1)?.sessionId).toBe("parent");

    label(engine, "다른 뿌리").click();
    expect(selected.at(-1)?.sessionId).toBe("other");

    engine.dispose();
  });
});

describe("ConstellationEngine 담당 세션 선택", () => {
  it("담당 세션으로 고르면 그 카드 항성이 선택되고 담당 표시가 항성에 남는다", () => {
    const now = "2026-12-13T12:00:00Z";
    const card: CardRow = {
      id: "card-a",
      folderId: "folder-1",
      title: "카드",
      request: "",
      brief: "",
      attachments: [],
      status: "running",
      blockedKind: null,
      blockedDetail: null,
      positionKey: "card-a",
      queuePositionKey: null,
      assigneeKind: null,
      assigneeAgentId: null,
      assigneeUserId: null,
      assigneeSessionId: "A",
      nodeId: null,
      modelPreset: null,
      version: 1,
      archived: false,
      createdAt: now,
      updatedAt: now,
      number: 7,
    };
    const summary = (id: string, callerSessionId: string | undefined = undefined): SessionSummary => ({
      agentSessionId: id,
      cardId: "card-a",
      callerSessionId,
      displayName: id,
      status: id === "A" ? "running" : "completed",
      eventCount: 1,
      updatedAt: now,
    });
    const systems = buildSystems(
      [card],
      [summary("A"), summary("B", "A"), summary("C", "A"), summary("D", "B"), summary("E", "D"), summary("F", "outside")],
      {},
    );
    const { engine, hud } = create();
    engine.update({ systems, reconnect: true });

    expect(() => engine.select("card-a", "A")).not.toThrow();

    const star = hud.querySelector<HTMLElement>('button[data-i="0"]');
    expect(star?.classList.contains("is-sel")).toBe(true);
    expect(star?.getAttribute("aria-label")).toContain("담당");
    expect([...hud.querySelectorAll<HTMLElement>(".lbl.orb")].map((button) => button.dataset.sid)).not.toContain("A");
    engine.dispose();
  });
});

describe("ConstellationEngine 정지", () => {
  it.each(["세션 상태", "카드 순서", "최근 글과 시각", "렌더러 재준비"])("쉬는 중 %s 변경을 반영한다", (change) => {
    const { engine } = create();
    const a = system();
    const b = { ...system(), cardId: "card-b", no: 8, sessions: [] };
    engine.update({ systems: [a, b], reconnect: true });
    engine.setResting(true);
    step(200);
    expect(frames).toHaveLength(0);
    const draws = renderer.draws;
    if (change === "렌더러 재준비") engine.retry();
    else if (change === "카드 순서") engine.update({ systems: [b, a] });
    else {
      const sessions = [...a.sessions];
      const patch = change === "세션 상태"
        ? { status: "running" as const }
        : { message: "새 글", updatedAt: "2026-12-13T12:01:00Z" };
      sessions[0] = { ...sessions[0]!, ...patch };
      engine.update({ systems: [{ ...a, sessions }, b] });
    }
    step(200);
    engine.dispose();
    if (change === "최근 글과 시각") expect(renderer.draws).toBe(draws);
    else expect(renderer.draws).toBeGreaterThan(draws);
    expect(frames).toHaveLength(0);
  });

  it("쉬는 동안 상태 연출만 마치고 복귀할 때 시각과 일시정지를 보존한다", () => {
    const { engine } = create();
    engine.update({ systems: [system()], reconnect: true });
    step(3);
    const time = renderer.time;
    engine.setResting(true);
    step(200);
    expect(frames).toHaveLength(0);
    const draws = renderer.draws;
    step(4000);
    expect(renderer.draws).toBe(draws);
    engine.update({ systems: [{ ...system(), state: "block" }] });
    step(400);
    expect(renderer.draws).toBeGreaterThan(draws + 1);
    expect(frames).toHaveLength(0);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    engine.setResting(false);
    expect(frames).toHaveLength(1);
    step();
    expect(renderer.time).toBe(time);
    step();
    expect(renderer.time).toBeGreaterThan(time);
    engine.setPaused(true);
    engine.setResting(true);
    step(200);
    engine.setResting(false);
    step(200);
    const paused = renderer.draws;
    step(10);
    expect(renderer.draws).toBe(paused);
    engine.dispose();
  });

  it("카드를 고른 뒤 정지하면 제출이 멈추고, 정지한 채 끌면 다시 그린다", () => {
    const { engine, canvas, hud } = create();
    engine.update({ systems: [system()], reconnect: true });
    engine.select("card-a");
    engine.setPaused(true);
    step(150);

    const settled = renderer.draws;
    step(20);
    expect(renderer.draws).toBe(settled);

    const before = camera;
    canvas.dispatchEvent(new MouseEvent("pointerdown", { clientX: 10, clientY: 10, bubbles: true }));
    canvas.dispatchEvent(new MouseEvent("pointermove", { clientX: 60, clientY: 40, bubbles: true }));
    step(2);

    expect(renderer.draws).toBeGreaterThan(settled);
    expect(camera).not.toBeNull();
    expect(camera).not.toEqual(before);

    engine.dispose();
    expect(hud.querySelectorAll(".lbl.orb")).toHaveLength(0);
  });
});

it("준비 중 갱신하고 고른 카드로 첫 그림부터 비행한다", () => {
  renderer.defer = true;
  const { engine } = create();
  engine.update({ systems: [system()], reconnect: true });
  engine.select("card-a");
  step();
  expect(renderer.draws).toBe(0);
  step(4);
  expect(renderer.flight).toBe(true);
  engine.dispose();
});

it("준비 중 닫으면 늦은 완료가 렌더러를 되살리지 않는다", () => {
  renderer.defer = true;
  const { engine } = create();
  engine.dispose();
  const count = renderer.instances.length;
  step(4);
  expect(renderer.instances).toHaveLength(count);
  expect(renderer.draws).toBe(0);
  expect(frames).toHaveLength(0);
});
