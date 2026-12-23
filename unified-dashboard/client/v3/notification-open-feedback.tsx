import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Button, FrameLoading, FrameNotice, useGlassSurface } from "@seosoyoung/soul-ui";
import { DEFAULT_WORKSPACE_SPLIT } from "./folder-workspace-run-model";

const FRAME_DELAY_MS = 200;
const WORKSPACE_COLUMNS = { gridTemplateColumns: `minmax(0, calc(${DEFAULT_WORKSPACE_SPLIT}% - 8px)) 16px minmax(0, 1fr)` };

interface LookupFrame {
  status: "loading" | "error";
  shown: boolean;
  retry(): void;
  trigger: HTMLElement | null;
}

export type NoticeLookup = (open: () => Promise<boolean>, trigger?: HTMLElement | null) => Promise<boolean>;

function settleArrivedWorkspaces(parent: Element) {
  for (const workspace of parent.querySelectorAll(":scope > .v3-workspace-scrim:not([data-notice-status]) > .v3-workspace")) {
    for (const animation of workspace.getAnimations?.() ?? []) animation.finish();
  }
}

function NoticeLookupFrame({ frame, frameRef, onDismiss }: { frame: LookupFrame; frameRef: RefObject<HTMLDivElement | null>; onDismiss(): void }) {
  const { t } = useTranslation();
  const surfaceRef = useRef<HTMLElement>(null);
  const webglActive = useGlassSurface(surfaceRef, { enabled: true });
  return (
    <div ref={frameRef} className="v3-workspace-scrim is-chat-open" data-notice-status={frame.status}>
      <div className="v3-workspace is-chat-open" style={WORKSPACE_COLUMNS}>
        <section ref={surfaceRef} className="v3-chat-pane border border-glass-border glass-strong glass-chrome lg-rim" data-liquid-glass-webgl={webglActive ? "true" : undefined}>
          {frame.status === "loading" ? <FrameLoading label={t("sessions.loading")} /> :
            <FrameNotice><div className="flex flex-col items-center gap-3"><div role="alert">{t("sessions.lookupFailed")}</div>
              <div className="flex gap-2">
                <Button variant="outline" autoFocus onClick={frame.retry}>{t("sessions.retry")}</Button>
                <Button variant="outline" onClick={onDismiss}>{t("ui.common.close")}</Button>
              </div></div>
            </FrameNotice>}
        </section>
      </div>
    </div>
  );
}

export function useNoticeLookup(focusAfterDismiss: (trigger: HTMLElement | null) => void) {
  const [frame, setFrame] = useState<LookupFrame | null>(null);
  const sequence = useRef(0);
  const mounted = useRef(true);
  const delayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const frameParent = useRef<Element | null>(null);
  const focusRef = useRef(focusAfterDismiss);
  useEffect(() => { focusRef.current = focusAfterDismiss; });
  const clearDelayTimer = useCallback(() => {
    if (delayTimer.current === null) return;
    clearTimeout(delayTimer.current);
    delayTimer.current = null;
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current += 1;
      clearDelayTimer();
    };
  }, [clearDelayTimer]);
  const visible = Boolean(frame && (frame.status === "error" || frame.shown));

  useLayoutEffect(() => {
    if (!visible) {
      if (frameParent.current) settleArrivedWorkspaces(frameParent.current);
      frameParent.current = null;
      return;
    }
    const parent = frameRef.current?.parentElement;
    if (!parent) return;
    frameParent.current = parent;
    const observer = new MutationObserver(() => settleArrivedWorkspaces(parent));
    observer.observe(parent, { childList: true });
    return () => observer.disconnect();
  }, [visible]);

  const dismiss = useCallback(() => {
    sequence.current += 1;
    clearDelayTimer();
    const trigger = frame?.trigger ?? null;
    setFrame(null);
    focusRef.current(trigger);
  }, [clearDelayTimer, frame]);

  useEffect(() => {
    if (frame?.status !== "error") return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [dismiss, frame?.status]);

  const track: NoticeLookup = useCallback(async (open, trigger = null) => {
    if (!mounted.current) return await open().catch(() => false);
    const current = ++sequence.current;
    const retry = () => { void track(open, trigger); };
    setFrame((previous) => ({ status: "loading", shown: Boolean(previous && (previous.status === "error" || previous.shown)), retry, trigger }));
    clearDelayTimer();
    delayTimer.current = setTimeout(() => {
      delayTimer.current = null;
      if (current === sequence.current) setFrame((pending) => pending?.status === "loading" ? { ...pending, shown: true } : pending);
    }, FRAME_DELAY_MS);
    const opened = await open().catch(() => false);
    if (current === sequence.current) {
      clearDelayTimer();
      setFrame(opened ? null : { status: "error", shown: true, retry, trigger });
    }
    return opened;
  }, [clearDelayTimer]);

  const feedback = frame && visible ? <NoticeLookupFrame frame={frame} frameRef={frameRef} onDismiss={dismiss} /> : null;
  return { feedback, track };
}
