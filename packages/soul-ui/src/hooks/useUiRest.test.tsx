/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { startUiRest, subscribeUiRest } from "./useUiRest";

it("입력이 없으면 새로 시작하는 무한 반복까지 쉬고 직접 멈춘 것만 재생한다", () => {
  vi.useFakeTimers();
  const animation = (iterations = Infinity, playState = "running") => ({
    effect: { getTiming: () => ({ iterations }) }, playState, pause: vi.fn(), play: vi.fn(),
  });
  const loop = animation(), finite = animation(1), paused = animation(Infinity, "paused"), late = animation();
  const animations = [loop, finite, paused];
  Object.defineProperty(document, "getAnimations", { configurable: true, value: () => animations });
  startUiRest();
  const listener = vi.fn();
  const off = subscribeUiRest(listener);
  const move = (screenX: number) => window.dispatchEvent(new MouseEvent("pointermove", { screenX }));
  move(1);
  vi.advanceTimersByTime(59999);
  expect(loop.pause).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(listener).toHaveBeenLastCalledWith(true);
  expect(loop.pause).toHaveBeenCalled();
  move(1);
  expect(loop.play).not.toHaveBeenCalled();
  animations.push(late);
  document.dispatchEvent(new Event("animationstart"));
  expect(late.pause).toHaveBeenCalled();
  move(2);
  expect(listener).toHaveBeenLastCalledWith(false);
  expect(loop.play).toHaveBeenCalledOnce();
  expect(late.play).toHaveBeenCalledOnce();
  for (const other of [finite, paused]) {
    expect(other.pause).not.toHaveBeenCalled();
    expect(other.play).not.toHaveBeenCalled();
  }
  off();
  Reflect.deleteProperty(document, "getAnimations");
  vi.useRealTimers();
});
