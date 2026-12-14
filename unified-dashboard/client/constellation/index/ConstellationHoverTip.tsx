import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { cardNowText } from "@seosoyoung/soul-ui/cards/card-now-text";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import type { PersistentSession } from "../../lib/persistent-sessions";
import type { HudText, SpotlightTarget } from "../engine";
import { mapCardState } from "./adapter";

export interface HoverInfo {
  card: CardRow | null;
  session: SessionSummary | null;
  detail: CardDetail | null;
  sessionCount: number;
  pas: PersistentSession | null;
}

export interface ConstellationHoverTipHandle {
  hover(target: SpotlightTarget): void;
}

const TURN_KEYS = {
  user: "ui.constellationIndex.turnUser",
  agent: "ui.constellationIndex.turnAgent",
  outside: "ui.constellationIndex.turnOutside",
} as const;

export function formatUpdated(value: string | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

function TipContent({ info, text }: { info: HoverInfo; text: HudText }) {
  const { t } = useTranslation();
  const { card, session, detail, sessionCount, pas } = info;
  if (session) {
    const status = session.status === "running" ? "running" : session.status === "error" ? "error" : "completed";
    return (
      <>
        <strong className="ci-tip-title">{session.displayName || session.agentName || session.agentSessionId}</strong>
        <span className="ci-tip-row">{session.agentName ?? ""} · {session.nodeId ?? ""} · {session.modelLabel ?? ""}</span>
        <span className="ci-tip-now">{session.lastMessage?.preview ?? ""}</span>
        <span className="ci-tip-meta">{text.sessionStatus[status]} · {formatUpdated(session.updatedAt)} KST</span>
      </>
    );
  }
  if (card) {
    const state = mapCardState(card.status, card.blockedKind);
    const items = card.items ?? [];
    const done = items.filter((item) => item.state === "done").length;
    const questions = detail?.questions ?? [];
    const now = card.now ? cardNowText(card.now, t) || card.now.ask : null;
    return (
      <>
        <strong className="ci-tip-title">#{card.number} {card.title}</strong>
        <span className="ci-tip-chip" data-state={state}>{text.states[state]}</span>
        <span className="ci-tip-row">{card.now ? `${t(TURN_KEYS[card.now.turn])} · ` : ""}{t("ui.constellationIndex.tipSessions", { count: sessionCount })}</span>
        {now && <span className="ci-tip-now">{now}</span>}
        {questions.length > 0 && <span className="ci-tip-questions">{questions.map((question) => question.text).join(" / ")}</span>}
        <span className="ci-tip-meta">{t("ui.constellationIndex.tipItems", { done, total: items.length })} · {formatUpdated(card.updatedAt)} KST</span>
      </>
    );
  }
  if (!pas) return null;
  return (
    <>
      <strong className="ci-tip-title">{pas.display_name ?? pas.session_id}</strong>
      <span className="ci-tip-meta">{[pas.runtime?.current_model?.model, pas.node_id].filter(Boolean).join(" · ")}</span>
    </>
  );
}

/** 포인터 위치는 ref로 옮기고, 가리키는 대상이 바뀔 때만 내용을 다시 그린다. */
export const ConstellationHoverTip = forwardRef<ConstellationHoverTipHandle, {
  text: HudText;
  resolve(target: SpotlightTarget): HoverInfo;
}>(function ConstellationHoverTip({ text, resolve }, forwardedRef) {
  const ref = useRef<HTMLDivElement>(null);
  const position = useRef({ x: 0, y: 0 });
  const key = useRef("");
  const [target, setTarget] = useState<SpotlightTarget | null>(null);

  const place = () => {
    const element = ref.current;
    if (!element) return;
    const { x, y } = position.current;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const left = Math.min(Math.max(x + (x + 16 + width > window.innerWidth ? -width - 16 : 16), 8), window.innerWidth - width - 8);
    const top = Math.min(Math.max(y + 12, 8), window.innerHeight - height - 8);
    element.style.transform = `translate(${left}px, ${top}px)`;
  };

  useImperativeHandle(forwardedRef, () => ({
    hover: (next) => {
      position.current = { x: next.x ?? position.current.x, y: next.y ?? position.current.y };
      const nextKey = next.cardId || next.pas ? `${next.pas ? "pas" : next.cardId}|${next.sessionId ?? ""}` : "";
      if (nextKey === key.current) {
        place();
        return;
      }
      key.current = nextKey;
      setTarget(nextKey ? next : null);
    },
  }), []);

  useLayoutEffect(place);

  if (!target) return null;
  return (
    <div ref={ref} className="ci-hover-tip" data-testid="ci-hover-tip" role="tooltip">
      <TipContent info={resolve(target)} text={text} />
    </div>
  );
});
