import { useTranslation } from "react-i18next";
import { ArrowDown } from "lucide-react";
import { cardStatusLabel } from "@seosoyoung/soul-ui/cards/card-display";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { isOpenCardQuestion } from "../CardQuestionBlock";

/** 머리 아래에 붙어 카드 값과 경과의 처음, 지금, 끝으로 옮긴다. 스크롤 영역 밖에 둔다. */
export function ChronicleJumpBar({ card, detail, newReports, sessionsOpen, onStatus, onSessions, onNow, onLatest }: {
  card: CardRow; detail: CardDetail; newReports: number; sessionsOpen: boolean;
  onStatus(): void; onSessions(): void; onNow(): void; onLatest(): void;
}) {
  const { t } = useTranslation();
  const sessions = [...detail.sessions, ...(detail.descendantSessions ?? [])];
  const count = new Set(sessions.map(session => session.sessionId)).size;
  const running = sessions.some(session => session.status === "running");
  const hasQuestion = detail.questions.some(isOpenCardQuestion);
  const nowText = detail.card.now?.text.trim() ?? "";
  return <nav className="v3-chronicle-jump v3-detail-gutter" data-testid="chronicle-jump" aria-label={t("cards.chronicleJump")}>
    <button type="button" className="v3-card-stream-chip v3-chronicle-jump-chip" data-jump-status onClick={onStatus}>
      <span className="v3-status-dot" aria-hidden="true"/>
      {cardStatusLabel(card, t)}
    </button>
    <button type="button" className="v3-card-stream-chip v3-chronicle-jump-chip" data-jump-sessions aria-expanded={sessionsOpen} onClick={onSessions}>
      {running ? <span className="v3-chronicle-live" data-jump-live aria-hidden="true"/> : null}
      {t("cards.chronicleJumpSessions", { count })}
    </button>
    <button type="button" className="v3-card-stream-chip v3-chronicle-jump-chip v3-chronicle-jump-now" data-jump-now onClick={onNow}>
      <span className="v3-chronicle-jump-label">{t(hasQuestion ? "cards.chronicleMyTurn" : "cards.now")}</span>
      {nowText ? <span className="v3-chronicle-jump-text">{nowText}</span> : null}
    </button>
    <button type="button" className="v3-card-stream-chip v3-chronicle-jump-chip v3-chronicle-jump-latest" data-jump-latest onClick={onLatest}>
      {newReports > 0 ? t("cards.chronicleStreamNewReports", { count: newReports }) : t("cards.chronicleJumpLatest")}
      <ArrowDown className="size-3" aria-hidden="true"/>
    </button>
  </nav>;
}
