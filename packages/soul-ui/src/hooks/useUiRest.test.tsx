/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";

function animation(iterations = Infinity, playState = "running") {
  return {
    effect: { getTiming: () => ({ iterations }) },
    playState,
    pause: vi.fn(function (this: { playState: string }) { this.playState = "paused"; }),
    play: vi.fn(function (this: { playState: string }) { this.playState = "running"; }),
  };
}

async function start(initial: DocumentVisibilityState = "visible") {
  vi.resetModules();
  const doc = document.implementation.createHTMLDocument();
  vi.stubGlobal("document", doc);
  let visibility = initial;
  const loop = animation(), finite = animation(1), paused = animation(Infinity, "paused");
  const animations = [loop, finite, paused];
  Object.defineProperties(doc, {
    visibilityState: { get: () => visibility },
    getAnimations: { value: () => animations },
  });
  const { startUiRest, subscribeUiRest } = await import("./useUiRest");
  startUiRest();
  const listener = vi.fn();
  subscribeUiRest(listener);
  function change(state: DocumentVisibilityState) {
    visibility = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  }
  return { listener, change, animations, loop, finite, paused };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("보이는 동안 입력이 10분 없어도 계속 움직인다", async () => {
  vi.useFakeTimers();
  const { listener, loop } = await start();
  vi.advanceTimersByTime(600_000);
  expect(listener).not.toHaveBeenCalledWith(true);
  expect(loop.playState).toBe("running");
});

it("숨기면 새로 시작하는 무한 반복까지 쉬고 다시 보이면 직접 멈춘 것만 재생한다", async () => {
  const { listener, change, animations, loop, finite, paused } = await start();
  change("hidden");
  expect(listener).toHaveBeenLastCalledWith(true);
  expect(loop.playState).toBe("paused");
  const late = animation();
  animations.push(late);
  document.dispatchEvent(new Event("animationstart"));
  expect(late.playState).toBe("paused");
  change("visible");
  expect(listener).toHaveBeenLastCalledWith(false);
  expect(loop.playState).toBe("running");
  expect(loop.play).toHaveBeenCalledOnce();
  expect(late.play).toHaveBeenCalledOnce();
  for (const other of [finite, paused]) {
    expect(other.pause).not.toHaveBeenCalled();
    expect(other.play).not.toHaveBeenCalled();
  }
});

it("이미 숨겨진 문서에서는 시작부터 쉰다", async () => {
  const { listener, loop } = await start("hidden");
  expect(listener).toHaveBeenLastCalledWith(true);
  expect(loop.playState).toBe("paused");
});

it("keeps nested pauses until the last release", async () => {
  const { listener } = await start();
  const { acquireUiRestPause } = await import("./useUiRest");
  const first = acquireUiRestPause(), second = acquireUiRestPause();
  first();
  first();
  expect(listener).toHaveBeenLastCalledWith(true);
  second();
  expect(listener).toHaveBeenLastCalledWith(false);
});
it("rests when minimized", async () => {
  const { listener } = await start();
  const width = window.innerWidth;
  try {
    vi.stubGlobal("innerWidth", 0);
    window.dispatchEvent(new Event("resize"));
    expect(listener).toHaveBeenLastCalledWith(true);
  } finally {
    vi.stubGlobal("innerWidth", width);
    window.dispatchEvent(new Event("resize"));
  }
  expect(listener).toHaveBeenLastCalledWith(false);
});
