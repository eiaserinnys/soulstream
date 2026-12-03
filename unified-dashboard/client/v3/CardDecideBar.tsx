import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CARD_COMPLETION_UNDO_MS } from "../../../packages/wire-schema/src/persistent_report";
import { UndoCountdownRing } from "./UndoCountdownRing";
import type { CardCompletionTarget } from "./usePersistentCardCompletion";
import "./card-question.css";
import "./v3-card-decide.css";

export type CardDecideMode = "decide" | "working" | "resume" | "idle";
export type CardDecideRecent = { target: CardCompletionTarget; expiresAt: number };

export function cardDecideMode(card: Pick<CardRow, "status" | "blockedKind">, sessions?: CardDetail["sessions"]): CardDecideMode {
  if (card.status === "review" || card.status === "blocked" && card.blockedKind !== "limit") return "decide";
  if (card.status === "running") return sessions && !sessions.some(session => session.status === "running") ? "resume" : "working";
  if (card.status === "awaiting_verification" || card.status === "blocked") return "working";
  return "idle";
}

export function CardDecideBar({ mode, composing = false, busy, recent, error, onComplete, onHold, onInstruct, onUndo }: {
  mode: CardDecideMode;
  composing?: boolean;
  busy: boolean;
  recent: CardDecideRecent | null;
  error: string | null;
  onComplete(): void; onHold(): void; onInstruct(): void; onUndo(): void;
}) {
  const { t } = useTranslation();
  const bar = useRef<HTMLDivElement>(null);
  const shown = useRef(recent?.expiresAt ?? null);
  const follow = useRef(false);
  const undoHeld = useRef(false);
  useLayoutEffect(() => {
    if (busy) return;
    const key = recent?.expiresAt ?? null;
    if (key !== shown.current) {
      if (key !== null || undoHeld.current) follow.current = true;
      if (key === null) undoHeld.current = false;
      shown.current = key;
    }
    if (!follow.current) return;
    follow.current = false;
    const active = document.activeElement as HTMLButtonElement | null;
    if (!active || active === document.body || active.disabled) bar.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  });
  const act = (run: () => void) => () => { follow.current = true; run(); };
  const instruct = <Button variant="outline" data-card-instruct onClick={onInstruct}>{t("persistent.thread.instruct")}</Button>;
  const hold = <Button variant="outline" disabled={busy} onClick={act(onHold)}>{t("persistent.thread.hold")}</Button>;
  const divider = <span className="v3-card-decide-divider" aria-hidden="true" />;
  let row: React.ReactNode = null;
  if (recent) {
    row = <>
      <span className="pas-report-received-label" role="status">{t(recent.target === "on_hold" ? "persistent.completion.held" : "persistent.completion.done")}</span>
      <Button variant="ghost" size="xs" disabled={busy} onClick={act(onUndo)}
        onFocus={() => { undoHeld.current = true; }} onBlur={event => { if (event.relatedTarget) undoHeld.current = false; }}>
        <UndoCountdownRing key={recent.expiresAt} expiresAt={recent.expiresAt} durationMs={CARD_COMPLETION_UNDO_MS} />{t("persistent.undo")}
      </Button>
    </>;
  } else if (!composing) {
    if (mode === "decide") row = <><Button disabled={busy} onClick={act(onComplete)}>{t("persistent.thread.done")}</Button>{hold}{divider}{instruct}</>;
    else if (mode === "idle") row = instruct;
    else row = <><span className="v3-card-decide-state">{t(mode === "resume" ? "cards.sessionResumeNeeded" : "cards.agentWorking")}</span>{divider}{instruct}{hold}</>;
  }
  return <div ref={bar} className="v3-card-decide-bar" data-testid="card-decide-bar">
    {row ? <div className="v3-card-decide-row">{row}</div> : null}
    {error ? <p role="alert" className="v3-card-error v3-card-decide-error">{error}</p> : null}
  </div>;
}
