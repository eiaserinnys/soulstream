import { cardNowText } from "@seosoyoung/soul-ui/cards/card-now-text";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ChevronUp } from "lucide-react";
import { FrameLoading } from "@seosoyoung/soul-ui";
import { cardStatusLabel, cardStatusTone } from "@seosoyoung/soul-ui/cards/card-display";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { isOpenCardQuestion } from "../CardQuestionBlock";

/** 머리 아래에 붙어 카드 값과 경과의 처음, 지금, 끝으로 옮긴다. 스크롤 영역 밖에 둔다. */
export function ChronicleJumpBar({ card, detail, newReports, sessionsOpen, onStatus, onSessions, onNow, onLatest }: {
  card: CardRow; detail?: CardDetail | null; newReports: number; sessionsOpen: boolean;
  onStatus(): void; onSessions(): void; onNow(): void; onLatest(): void;
}) {
  const { t } = useTranslation();
  const nowText = card.now ? cardNowText(card.now, t).trim() : "";
  const bar = useRef<HTMLElement>(null);
  const nowChip = useRef<HTMLButtonElement>(null);
  const nowLabel = useRef<HTMLSpanElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const [textHidden, setTextHidden] = useState(false);
  const measure = useCallback(() => {
    const node = bar.current, now = nowChip.current, label = nowLabel.current, mark = ruler.current;
    if (!node || !now || !label || !mark) return;
    const barStyle = getComputedStyle(node), nowStyle = getComputedStyle(now), labelWidth = label.getBoundingClientRect().width;
    const chips = [...node.querySelectorAll<HTMLElement>(".v3-chronicle-jump-chip")];
    const others = chips.filter(chip => chip !== now).reduce((sum, chip) => sum + chip.getBoundingClientRect().width, 0);
    const pad = parseFloat(barStyle.paddingInlineStart) + parseFloat(barStyle.paddingInlineEnd);
    const gap = parseFloat(barStyle.columnGap) || 0;
    const chrome = parseFloat(nowStyle.paddingInlineStart) + parseFloat(nowStyle.paddingInlineEnd)
      + parseFloat(nowStyle.borderInlineStartWidth) + parseFloat(nowStyle.borderInlineEndWidth) + (parseFloat(nowStyle.columnGap) || 0);
    const available = node.getBoundingClientRect().width - pad - gap * (chips.length - 1) - others - chrome - labelWidth;
    setTextHidden(available < mark.getBoundingClientRect().width + 1);
  }, []);
  useLayoutEffect(() => {
    measure();
    const node = bar.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    let alive = true;
    void document.fonts?.ready.then(() => { if (alive) measure(); });
    return () => { alive = false; observer.disconnect(); };
  }, [measure]);
  useLayoutEffect(() => { measure(); }, [measure, detail, newReports, sessionsOpen, nowText]);
  const sessions = detail ? [...detail.sessions, ...(detail.descendantSessions ?? [])] : [];
  const count = new Set(sessions.map(session => session.sessionId)).size;
  const running = sessions.some(session => session.status === "running");
  const hasQuestion = detail?.questions.some(isOpenCardQuestion) ?? false;
  return <nav ref={bar} className="v3-chronicle-jump v3-detail-gutter" data-testid="chronicle-jump" aria-label={t("cards.chronicleJump")}>
    <span ref={ruler} className="v3-chronicle-jump-ruler" aria-hidden="true">……</span>
    <button type="button" className="v3-card-stream-chip v3-chronicle-jump-chip v3-chronicle-jump-status" data-jump-status data-tone={cardStatusTone(card)} onClick={onStatus}>
      <span className="v3-status-dot" aria-hidden="true"/>
      {cardStatusLabel(card, t)}
    </button>
    {detail ? <button type="button" className="v3-card-stream-chip v3-chronicle-jump-chip" data-jump-sessions aria-expanded={sessionsOpen} onClick={onSessions}>
      {running ? <span className="v3-chronicle-live" data-jump-live aria-hidden="true"/> : null}
      {t("cards.chronicleJumpSessions", { count })}
      {sessionsOpen ? <ChevronUp className="size-3" aria-hidden="true"/> : null}
    </button> : <span className="v3-card-stream-chip v3-chronicle-jump-chip" data-jump-sessions data-jump-loading>
      <FrameLoading inline className="v3-chronicle-jump-loading" label={t("cards.loading")}/>
    </span>}
    <button ref={nowChip} type="button" className="v3-card-stream-chip v3-chronicle-jump-chip v3-chronicle-jump-now" data-jump-now
      data-my-turn={hasQuestion || undefined} data-text-hidden={textHidden || undefined} onClick={onNow}>
      <span ref={nowLabel} className="v3-chronicle-jump-label">{t(hasQuestion ? "cards.chronicleMyTurn" : "cards.now")}</span>
      {nowText ? <span className="v3-chronicle-jump-text">{nowText}</span> : null}
    </button>
    <button type="button" className="v3-card-stream-chip v3-chronicle-jump-chip v3-chronicle-jump-latest" data-jump-latest
      data-new-reports={newReports > 0 || undefined} onClick={onLatest}>
      {newReports > 0 ? t("cards.chronicleStreamNewReports", { count: newReports }) : t("cards.chronicleJumpLatest")}
      <ArrowDown className="size-3" aria-hidden="true"/>
    </button>
  </nav>;
}
