import { CARD_DETAIL_MIN_WIDTH } from "../../v3/card-workspace-layout";
import { V3_PANEL_GAP_PX } from "../../v3/v3-layout-metrics";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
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
export const MAX_LEFT = 720;
export const MIN_RIGHT = 340;
export const MAX_RIGHT = 960;

const KEY_STEP = 16;
const CENTER_MIN = 436;
const FLOAT = 28;
const FLOAT_COMPACT = 16;
const COMPACT_MAX_WIDTH = 1350;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const COLLAPSED_LEFT = 42;

export function constellationPanelMetrics(viewport: number, leftPref: number, rightPref: number, rightOpen: boolean,
  manual = false, chat: number | null = null, keepLeft = false) {
  const float = viewport <= COMPACT_MAX_WIDTH ? FLOAT_COMPACT : FLOAT;
  const budget = viewport > 0 ? viewport - float * 2 - CENTER_MIN : Infinity;
  const leftStored = clamp(leftPref, MIN_LEFT, MAX_LEFT);
  const minimum = manual ? COLLAPSED_LEFT : MIN_LEFT;
  const right = clamp(rightPref, MIN_RIGHT, Math.min(MAX_RIGHT, Math.max(MIN_RIGHT, budget - minimum)));
  const room = budget - (rightOpen ? right : 0);
  const requested = Math.max(CARD_DETAIL_MIN_WIDTH, chat ?? 0);
  const fold = chat !== null && !keepLeft && room < MIN_LEFT + requested + V3_PANEL_GAP_PX;
  const chatMax = room - (manual || fold ? COLLAPSED_LEFT : MIN_LEFT) - V3_PANEL_GAP_PX;
  const column = chat !== null && chatMax >= CARD_DETAIL_MIN_WIDTH;
  const collapsed = manual || (column && fold);
  const chatWidth = column ? Math.min(chatMax, requested) : 0;
  const extra = column ? chatWidth + V3_PANEL_GAP_PX : 0;
  const leftMax = clamp(room - extra, MIN_LEFT, MAX_LEFT);
  const left = Math.min(leftStored, leftMax);
  const rightMax = clamp(budget - (collapsed ? COLLAPSED_LEFT : left) - extra, MIN_RIGHT, MAX_RIGHT);
  return { left, right, leftMax, rightMax, collapsed, chatWidth, chatMax, extra,
    layout: column ? "column" as const : "cover" as const };
}

export function useConstellationPanelResize(rightOpen: boolean, manual: boolean, chat: number | null, keepLeft: boolean) {
  const [leftWidth, leftWidthLatest, setLeftWidth] = useStoredPreference(
    () => clamp(readConstellationLeftWidth() ?? DEFAULT_LEFT, MIN_LEFT, MAX_LEFT),
    writeConstellationLeftWidth,
  );
  const [rightWidth, rightWidthLatest, setRightWidth] = useStoredPreference(
    () => clamp(readConstellationRightWidth() ?? DEFAULT_RIGHT, MIN_RIGHT, MAX_RIGHT),
    writeConstellationRightWidth,
  );
  const [viewport, setViewport] = useState(() => document.documentElement.clientWidth);
  const viewportRef = useRef(viewport);
  const rightOpenRef = useRef(rightOpen);
  rightOpenRef.current = rightOpen;
  const leftDragResidual = useRef(0);
  const rightDragResidual = useRef(0);

  useEffect(() => {
    const onResize = () => {
      const next = document.documentElement.clientWidth;
      viewportRef.current = next;
      setViewport(next);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const resizeLeft = useCallback((deltaPercent: number) => {
    const width = document.documentElement.clientWidth;
    const delta = deltaPercent * width / 100;
    const current = constellationPanelMetrics(viewportRef.current, leftWidthLatest.current, rightWidthLatest.current, rightOpenRef.current, manual, chat, keepLeft);
    const target = current.left + delta + leftDragResidual.current;
    const next = clamp(target, MIN_LEFT, current.leftMax);
    leftDragResidual.current = next === target ? target - Math.round(target) : 0;
    setLeftWidth(Math.round(next));
  }, [leftWidthLatest, rightWidthLatest, setLeftWidth, manual, chat, keepLeft]);
  const resizeRight = useCallback((deltaPercent: number) => {
    const width = document.documentElement.clientWidth;
    const delta = deltaPercent * width / 100;
    const current = constellationPanelMetrics(viewportRef.current, leftWidthLatest.current, rightWidthLatest.current, rightOpenRef.current, manual, chat, keepLeft);
    const target = current.right - delta + rightDragResidual.current;
    const next = clamp(target, MIN_RIGHT, current.rightMax);
    rightDragResidual.current = next === target ? target - Math.round(target) : 0;
    setRightWidth(Math.round(next));
  }, [leftWidthLatest, rightWidthLatest, setRightWidth, manual, chat, keepLeft]);
  const onLeftResizerKey = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    leftDragResidual.current = 0;
    const current = constellationPanelMetrics(viewportRef.current, leftWidthLatest.current, rightWidthLatest.current, rightOpenRef.current, manual, chat, keepLeft);
    const step = event.key === "ArrowLeft" ? -KEY_STEP : KEY_STEP;
    setLeftWidth(Math.round(clamp(current.left + step, MIN_LEFT, current.leftMax)));
  }, [leftWidthLatest, rightWidthLatest, setLeftWidth, manual, chat, keepLeft]);
  const onRightResizerKey = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    rightDragResidual.current = 0;
    const current = constellationPanelMetrics(viewportRef.current, leftWidthLatest.current, rightWidthLatest.current, rightOpenRef.current, manual, chat, keepLeft);
    const step = event.key === "ArrowLeft" ? KEY_STEP : -KEY_STEP;
    setRightWidth(Math.round(clamp(current.right + step, MIN_RIGHT, current.rightMax)));
  }, [leftWidthLatest, rightWidthLatest, setRightWidth, manual, chat, keepLeft]);
  const resetLeftWidth = useCallback(() => {
    leftDragResidual.current = 0;
    setLeftWidth(DEFAULT_LEFT);
  }, [setLeftWidth]);
  const resetRightWidth = useCallback(() => {
    rightDragResidual.current = 0;
    setRightWidth(DEFAULT_RIGHT);
  }, [setRightWidth]);

  const metrics = constellationPanelMetrics(viewport, leftWidth, rightWidth, rightOpen, manual, chat, keepLeft);
  return {
    ...metrics,
    viewport,
    leftWidth: metrics.left,
    rightWidth: metrics.right,
    leftMax: metrics.leftMax,
    rightMax: metrics.rightMax,
    leftResize: { onDrag: resizeLeft, onKeyDown: onLeftResizerKey, onReset: resetLeftWidth },
    rightResize: { onDrag: resizeRight, onKeyDown: onRightResizerKey, onReset: resetRightWidth },
  };
}
