import { useSyncExternalStore } from "react";

const idleMs = 60_000;
const listeners = new Set<(resting: boolean) => void>();
let resting = false;
let started = false;
let paused = new WeakSet<Animation>();

export function subscribeUiRest(listener: (value: boolean) => void) {
  listeners.add(listener);
  listener(resting);
  return () => { listeners.delete(listener); };
}

export function useUiRest() {
  return useSyncExternalStore(subscribeUiRest, () => resting, () => false);
}

function pauseLoops() {
  for (const animation of document.getAnimations?.() ?? []) {
    if (animation.playState === "running" && animation.effect?.getTiming().iterations === Infinity) {
      animation.pause();
      paused.add(animation);
    }
  }
}

function setResting(value: boolean) {
  resting = value;
  if (value) {
    pauseLoops();
    document.addEventListener("animationstart", pauseLoops, true);
  } else {
    document.removeEventListener("animationstart", pauseLoops, true);
    for (const animation of document.getAnimations?.() ?? []) {
      if (paused.has(animation)) animation.play();
    }
    paused = new WeakSet();
  }
  for (const listener of listeners) listener(value);
}

export function startUiRest() {
  if (started) return;
  started = true;
  let last = performance.now();
  let x: number | undefined, y: number | undefined;
  function expire() {
    const remaining = idleMs - (performance.now() - last);
    if (remaining > 0) window.setTimeout(expire, remaining);
    else setResting(true);
  }
  function wake() {
    last = performance.now();
    if (!resting) return;
    setResting(false);
    window.setTimeout(expire, idleMs);
  }
  const options = { capture: true, passive: true };
  for (const type of ["pointerdown", "wheel", "keydown", "touchstart", "focus"]) {
    window.addEventListener(type, wake, options);
  }
  window.addEventListener("pointermove", (event) => {
    if (event.screenX === x && event.screenY === y) return;
    x = event.screenX;
    y = event.screenY;
    wake();
  }, options);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) wake();
  }, options);
  window.setTimeout(expire, idleMs);
}
