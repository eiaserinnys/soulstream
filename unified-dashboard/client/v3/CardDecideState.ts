import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { cardCommentDraftKey } from "./CardCommentInput";
import { usePersistentCardCompletion, type CardCompletionTarget } from "./usePersistentCardCompletion";

export type CardEscapeLayer = { dismiss(): boolean };

const hasDraft = (cardId: string) => {
  const base = cardCommentDraftKey(cardId);
  return Object.keys(useDashboardStore.getState().drafts).some(key => key === base || key.startsWith(`${base}:question:`));
};
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable=false])";
const INSTRUCT = "[data-card-instruct]";

function dialogOpenOver(surface: HTMLElement | null) {
  // A closed popover stays mounted with data-closed, and the expanded board sits behind the card detail.
  return [...document.querySelectorAll('[role="dialog"]:not([data-closed]), [role="alertdialog"]:not([data-closed])')]
    .some(dialog => !dialog.closest('[data-slot="toast-viewport"]') && !dialog.contains(surface) && !dialog.classList.contains("v3-card-board-workspace"));
}

export function useCardComposerFold({ cardId, surface, dock, escapeRef, focus }: {
  cardId: string; surface: RefObject<HTMLElement | null>; dock: RefObject<HTMLElement | null>; escapeRef?: Ref<CardEscapeLayer>; focus(): void;
}) {
  const [state, setState] = useState(() => ({ cardId, open: hasDraft(cardId) }));
  if (state.cardId !== cardId) setState({ cardId, open: hasDraft(cardId) });
  const open = state.cardId === cardId ? state.open : hasDraft(cardId);
  const returnFocus = useRef(false);
  const opener = useRef(INSTRUCT);
  const [menuOpen, setMenuOpen] = useState(false);
  const unfold = useCallback((from = INSTRUCT) => {
    opener.current = from;
    setMenuOpen(false);
    setState({ cardId, open: true });
  }, [cardId]);
  const fold = useCallback((foldedCardId: string) => {
    const active = document.activeElement;
    returnFocus.current = !active || active === document.body || Boolean(dock.current?.contains(active));
    setState(current => current.cardId === foldedCardId ? { cardId: foldedCardId, open: false } : current);
  }, [dock]);
  useLayoutEffect(() => {
    if (open || !returnFocus.current) return;
    returnFocus.current = false;
    const target = surface.current?.querySelector<HTMLButtonElement>(opener.current)
      ?? dock.current?.querySelector<HTMLButtonElement>(opener.current)
      ?? dock.current?.querySelector<HTMLButtonElement>("[data-card-answer-freely]");
    target?.focus({ preventScroll: true });
  }, [dock, open, surface]);
  const dismiss = () => {
    if (dialogOpenOver(surface.current)) return false;
    if (open) fold(cardId);
    else if (menuOpen) setMenuOpen(false);
    else return false;
    return true;
  };
  useImperativeHandle(escapeRef, () => ({ dismiss }));
  useEffect(() => {
    // On the document so that it runs ahead of the dashboard's window shortcuts.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (event.key === "Escape") {
        const ours = !target || target === document.body || Boolean(surface.current?.contains(target));
        if (ours && dismiss()) { event.preventDefault(); event.stopPropagation(); }
        return;
      }
      if (event.key !== "c" && event.key !== "C" || target?.closest(TYPING)) return;
      event.preventDefault();
      if (menuOpen || dialogOpenOver(surface.current)) return;
      unfold();
      focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });
  return { open, unfold, fold, menuOpen, setMenuOpen };
}

export function useCardDecision(cardId: string, card: CardRow | undefined, changeSample?: (patch: Partial<CardRow>) => void) {
  const { t } = useTranslation();
  const [snoozing, setSnoozing] = useState(false);
  const [failure, setFailure] = useState<{ cardId: string; text: string } | null>(null);
  const report = useCallback((text: string) => setFailure({ cardId, text }), [cardId]);
  const completion = usePersistentCardCompletion(report);
  const decide = async (target: CardCompletionTarget, onUndoWindowEnd?: () => void) => {
    if (!card) return;
    setFailure(null);
    if (changeSample) { changeSample({ status: target }); return; }
    await completion.complete({ card_id: cardId, card_numbers: card.number == null ? [] : [card.number] }, undefined, target, undefined, card.status, onUndoWindowEnd);
  };
  const undo = async () => {
    setFailure(null);
    await completion.undo(report);
  };
  const snooze = async (until: string | null) => {
    setFailure(null);
    if (changeSample) { changeSample({ snoozedUntil: until }); return false; }
    setSnoozing(true);
    try {
      await useCardStore.getState().mutate(cardId, "", { snoozedUntil: until }, "PATCH", t);
      return true;
    } catch {
      report(t(until === null ? "cards.unsnoozeFailed" : "cards.snoozeFailed"));
      return false;
    } finally {
      setSnoozing(false);
    }
  };
  return {
    decide, undo, snooze, report, clear: () => setFailure(null), busy: completion.busy || snoozing,
    recent: completion.recent?.cardId === cardId ? completion.recent : null,
    failure: failure?.cardId === cardId ? failure.text : null,
  };
}
