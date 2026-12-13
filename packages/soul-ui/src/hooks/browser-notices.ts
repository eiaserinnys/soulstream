import { useEffect, useRef } from "react";

export interface BrowserNoticeTarget {
  sessionId: string;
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
