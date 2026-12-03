import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button } from "@seosoyoung/soul-ui";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CARD_COMPLETION_UNDO_MS } from "../../../packages/wire-schema/src/persistent_report";
import { UndoCountdownRing } from "./UndoCountdownRing";
import { CardDecideSnooze, type CardDecideSnoozeControl } from "./CardDecideSnooze";
import type { CardQuestionView } from "./CardQuestionBlock";
import type { CardCompletionTarget } from "./usePersistentCardCompletion";
import "./card-question.css";
import "./v3-card-decide.css";

export type CardDecideMode = "decide" | "working" | "resume" | "idle";
export type CardDecideRecent = { target: CardCompletionTarget; expiresAt: number };
export type CardDecideQuestion = { view: CardQuestionView; onChoose(answer: string): void; onAskBack(): void; onAnswerFreely(): void };

const AFTER_ANSWER = "[data-card-instruct], [data-card-ask-back]";
const SNOOZE = "[data-card-snooze]";

export function cardDecideMode(card: Pick<CardRow, "status" | "blockedKind">, sessions?: CardDetail["sessions"]): CardDecideMode {
  if (card.status === "review" || card.status === "blocked" && card.blockedKind !== "limit") return "decide";
  if (card.status === "running") return sessions && !sessions.some(session => session.status === "running") ? "resume" : "working";
  if (card.status === "awaiting_verification" || card.status === "blocked") return "working";
  return "idle";
}

export function CardDecideBar({ mode, question, snooze, composing = false, busy, recent, error, onComplete, onHold, onInstruct, onUndo }: {
  mode: CardDecideMode;
  question?: CardDecideQuestion | null;
  snooze: CardDecideSnoozeControl;
  composing?: boolean;
  busy: boolean;
  recent: CardDecideRecent | null;
  error: string | null;
  onComplete(): void; onHold(): void; onInstruct(): void; onUndo(): void;
}) {
  const { t } = useTranslation();
  const bar = useRef<HTMLDivElement>(null);
  const shown = useRef(recent?.expiresAt ?? null);
  const follow = useRef<string | null>(null);
  const undoHeld = useRef(false);
  useLayoutEffect(() => {
    if (busy) return;
    const key = recent?.expiresAt ?? null;
    if (key !== shown.current) {
      if (key !== null || undoHeld.current) follow.current = "button";
      if (key === null) undoHeld.current = false;
      shown.current = key;
    }
    const wanted = follow.current;
    if (wanted === null) return;
    follow.current = null;
    const active = document.activeElement as HTMLButtonElement | null;
    if (active && active !== document.body && !active.disabled) return;
    const find = (selector: string) => [...bar.current?.querySelectorAll<HTMLButtonElement>(selector) ?? []].find(button => !button.disabled);
    (find(wanted) ?? find("button"))?.focus({ preventScroll: true });
  });
  const act = (run: () => void, next = "button") => () => { follow.current = next; run(); };
  const instruct = <Button variant="outline" data-card-instruct onClick={onInstruct}>{t("persistent.thread.instruct")}</Button>;
  const hold = <Button variant="outline" disabled={busy} onClick={act(onHold)}>{t("persistent.thread.hold")}</Button>;
  const snoozeSlot = <CardDecideSnooze busy={busy} snooze={{ ...snooze, onChange: until => act(() => snooze.onChange(until), SNOOZE)() }} />;
  const questionRow = ({ view, onChoose, onAskBack, onAnswerFreely }: CardDecideQuestion) => {
    const answer = (text: string) => act(() => onChoose(text), AFTER_ANSWER);
    const choices = view.kind === "request"
      ? [<Button key={view.id} disabled={busy} onClick={answer("했어" /* i18n-ignore: 부탁을 마쳤음을 나타내는 응답 값. */)}>{t("cards.doneResponse")}</Button>]
      : view.options.map(option => <Button key={`${view.id}:${option.label}`} variant={option.recommended ? "default" : "outline"} className="v3-card-decide-choice" disabled={busy} onClick={answer(option.label)}>
        <span>{option.label}</span>{option.recommended ? <Badge variant="outline" size="sm">{t("cards.recommended")}</Badge> : null}
      </Button>);
    return <>
      {choices.length ? <>
        <div className="v3-card-decide-group" role="group" aria-label={t("cards.options")}>{choices}</div>
        <span className="v3-card-decide-divider" data-between={view.kind} aria-hidden="true" />
      </> : null}
      <div className="v3-card-decide-group">
        <Button variant="outline" data-card-ask-back disabled={busy} onClick={onAskBack}>{t("cards.askBack")}</Button>
        <Button variant="outline" data-card-answer-freely disabled={busy} onClick={onAnswerFreely}>{t("cards.answerFreely")}</Button>
        {snoozeSlot}
      </div>
    </>;
  };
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
    if (question) row = questionRow(question);
    else if (mode === "decide") row = <>
      <div className="v3-card-decide-actions-start">{instruct}{snoozeSlot}</div>
      <div className="v3-card-decide-actions-end">{hold}<Button data-card-complete disabled={busy} onClick={act(onComplete)}>{t("persistent.thread.done")}</Button></div>
    </>;
    else if (mode === "idle") row = instruct;
    else row = <>
      <div className="v3-card-decide-actions-start"><span className="v3-card-decide-state">{t(mode === "resume" ? "cards.sessionResumeNeeded" : "cards.agentWorking")}</span>{instruct}</div>
      <div className="v3-card-decide-actions-end">{hold}</div>
    </>;
  }
  return <div ref={bar} className="v3-card-decide-bar" data-testid="card-decide-bar">
    {row ? <div className="v3-card-decide-row">{row}</div> : null}
    {error ? <p role="alert" className="v3-card-error v3-card-decide-error">{error}</p> : null}
  </div>;
}
