import { useCallback, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useStoredPreference } from "../../v3/useCardChatColumn";
import {
  readConstellationLeftWidth,
  readConstellationRightWidth,
  writeConstellationLeftWidth,
  writeConstellationRightWidth,
} from "./constellation-panel-widths";

export const DEFAULT_LEFT = 300;
export const DEFAULT_RIGHT = 420;
export const MIN_LEFT = 250;
export const MAX_LEFT = 380;
export const MIN_RIGHT = 340;
export const MAX_RIGHT = 520;

const KEY_STEP = 16;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function useConstellationPanelResize() {
  const [leftWidth, leftWidthLatest, setLeftWidth] = useStoredPreference(
    () => clamp(readConstellationLeftWidth() ?? DEFAULT_LEFT, MIN_LEFT, MAX_LEFT),
    writeConstellationLeftWidth,
  );
  const [rightWidth, rightWidthLatest, setRightWidth] = useStoredPreference(
    () => clamp(readConstellationRightWidth() ?? DEFAULT_RIGHT, MIN_RIGHT, MAX_RIGHT),
    writeConstellationRightWidth,
  );
  const leftDragResidual = useRef(0);
  const rightDragResidual = useRef(0);

  const resizeLeft = useCallback((deltaPercent: number) => {
    const delta = deltaPercent * document.documentElement.clientWidth / 100;
    const target = leftWidthLatest.current + delta + leftDragResidual.current;
    const width = clamp(target, MIN_LEFT, MAX_LEFT);
    leftDragResidual.current = width === target ? target - Math.round(target) : 0;
    setLeftWidth(Math.round(width));
  }, [leftWidthLatest, setLeftWidth]);
  const resizeRight = useCallback((deltaPercent: number) => {
    const delta = deltaPercent * document.documentElement.clientWidth / 100;
    const target = rightWidthLatest.current - delta + rightDragResidual.current;
    const width = clamp(target, MIN_RIGHT, MAX_RIGHT);
    rightDragResidual.current = width === target ? target - Math.round(target) : 0;
    setRightWidth(Math.round(width));
  }, [rightWidthLatest, setRightWidth]);
  const onLeftResizerKey = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    leftDragResidual.current = 0;
    const step = event.key === "ArrowLeft" ? -KEY_STEP : KEY_STEP;
    setLeftWidth(clamp(leftWidthLatest.current + step, MIN_LEFT, MAX_LEFT));
  }, [leftWidthLatest, setLeftWidth]);
  const onRightResizerKey = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    rightDragResidual.current = 0;
    const step = event.key === "ArrowLeft" ? KEY_STEP : -KEY_STEP;
    setRightWidth(clamp(rightWidthLatest.current + step, MIN_RIGHT, MAX_RIGHT));
  }, [rightWidthLatest, setRightWidth]);
  const resetLeftWidth = useCallback(() => {
    leftDragResidual.current = 0;
    setLeftWidth(DEFAULT_LEFT);
  }, [setLeftWidth]);
  const resetRightWidth = useCallback(() => {
    rightDragResidual.current = 0;
    setRightWidth(DEFAULT_RIGHT);
  }, [setRightWidth]);

  return {
    leftWidth,
    rightWidth,
    leftResize: { onDrag: resizeLeft, onKeyDown: onLeftResizerKey, onReset: resetLeftWidth },
    rightResize: { onDrag: resizeRight, onKeyDown: onRightResizerKey, onReset: resetRightWidth },
  };
}
