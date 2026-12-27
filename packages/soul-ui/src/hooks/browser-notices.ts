import { useEffect, useRef } from "react";

export type BrowserNoticeTarget = { sessionId: string } | { cardId: string; questionId?: string };

type BrowserAlert = { id: string; title: string; body: string; target?: BrowserNoticeTarget };
const listeners = new Set<(alert: BrowserAlert) => void>();

export function subscribeBrowserAlerts(listener: (alert: BrowserAlert) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function receiveBrowserAlert(raw: string): void {
  let frame;
  try { frame = JSON.parse(raw); } catch { return; }
  if (typeof frame?.id !== "string" || typeof frame.title !== "string" || typeof frame.body !== "string") return;
  const data = frame.data;
  const target = typeof data?.sessionId === "string" ? { sessionId: data.sessionId }
    : typeof data?.cardId === "string" ? { cardId: data.cardId,
        ...(typeof data.questionId === "string" ? { questionId: data.questionId } : {}) }
    : undefined;
  for (const listener of listeners) listener({ id: frame.id, title: frame.title, body: frame.body, target });
}

export type BrowserNoticeOpener = (target: BrowserNoticeTarget) => void;

let activeOpener: BrowserNoticeOpener | null = null;

export function registerBrowserNoticeOpener(opener: BrowserNoticeOpener): () => void {
  activeOpener = opener;
  return () => {
    if (activeOpener === opener) activeOpener = null;
  };
}

export function openBrowserNoticeTarget(target: BrowserNoticeTarget): boolean {
  const opener = activeOpener;
  if (!opener) return false;
  opener(target);
  return true;
}

export function useBrowserNoticeOpener(open: BrowserNoticeOpener): void {
  const latest = useRef(open);
  useEffect(() => { latest.current = open; });
  useEffect(() => registerBrowserNoticeOpener((target) => latest.current(target)), []);
}
