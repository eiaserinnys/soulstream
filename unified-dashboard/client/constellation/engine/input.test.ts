/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Camera } from "./camera";
import { bindInput, type InputHost } from "./input";

function createHost(overrides: Partial<InputHost> = {}) {
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  document.body.append(canvas);
  const camera = new Camera();
  const abort = new AbortController();
  const zoomBy = vi.fn();
  const clear = vi.fn();
  const turn = vi.spyOn(camera, "turn");
  const nudgeTurn = vi.spyOn(camera, "nudgeTurn");
  const magnify = vi.spyOn(camera, "magnify");
  const host: InputHost = {
    canvas,
    signal: abort.signal,
    camera,
    isReduced: () => false,
    setReduced: vi.fn(),
    hit: () => null,
    hover: vi.fn(),
    select: vi.fn(),
    clear,
    hasSelection: () => true,
    zoomBy,
    invalidate: vi.fn(),
    pauseLoop: vi.fn(),
    restart: vi.fn(),
    ...overrides,
  };
  bindInput(host);
  return { canvas, camera, abort, zoomBy, clear, turn, nudgeTurn, magnify, host };
}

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
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("constellation engine keyboard scope", () => {
  it("글 입력 칸에 초점이 있으면 방향키와 +/-에 반응하지 않는다", () => {
    const { zoomBy, nudgeTurn, turn } = createHost();
    const textarea = document.createElement("textarea");
    document.body.append(textarea);
    textarea.focus();

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "-", bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(zoomBy).not.toHaveBeenCalled();
    expect(nudgeTurn).not.toHaveBeenCalled();
    expect(turn).not.toHaveBeenCalled();
  });

  it("캔버스에 초점이 있으면 방향키와 +/-가 카메라를 움직인다", () => {
    const { canvas, zoomBy, nudgeTurn, clear } = createHost();

    canvas.focus();
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "-", bubbles: true }));

    expect(nudgeTurn).toHaveBeenCalledTimes(1);
    expect(zoomBy).toHaveBeenNthCalledWith(1, 1.2);
    expect(zoomBy).toHaveBeenNthCalledWith(2, 1 / 1.2);
    expect(clear).not.toHaveBeenCalled();
  });

  it("대화상자나 팝오버가 열려 있는 동안에는 반응하지 않는다", () => {
    let blocked = true;
    const { canvas, zoomBy, nudgeTurn, clear } = createHost({ isBlocked: () => blocked });

    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    expect(nudgeTurn).not.toHaveBeenCalled();
    expect(zoomBy).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();

    blocked = false;
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(nudgeTurn).toHaveBeenCalledTimes(1);
  });

  it("Esc는 화면이 먼저 소비하고, 소비하지 않았을 때만 엔진 선택을 푼다", () => {
    let consumed = true;
    const { canvas, clear } = createHost({ escape: () => consumed });

    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(clear).not.toHaveBeenCalled();

    consumed = false;
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
