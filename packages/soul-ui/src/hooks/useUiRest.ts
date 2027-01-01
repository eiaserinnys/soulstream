import { useSyncExternalStore } from "react";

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
  function syncVisibility() {
    const hidden = document.visibilityState === "hidden";
    if (hidden !== resting) setResting(hidden);
  }
  document.addEventListener("visibilitychange", syncVisibility);
  syncVisibility();
}
