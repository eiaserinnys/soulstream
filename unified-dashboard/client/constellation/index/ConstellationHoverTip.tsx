import { useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import type { HudText, SpotlightTarget } from "../engine";

export interface HoverInfo {
  target: SpotlightTarget;
  card: CardRow | null;
  session: SessionSummary | null;
  detail: CardDetail | null;
  sessionCount: number;
}

function formatUpdated(value: string | undefined): string {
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

function stateOf(card: CardRow): keyof HudText["states"] {
  if (card.status === "running") return "run";
  if (card.status === "blocked") return card.blockedKind === "question" ? "ask" : "block";
  if (card.status === "review") return "review";
  return "draft";
}

export function ConstellationHoverTip({ info, text }: { info: HoverInfo; text: HudText }) {
  const ref = useRef<HTMLDivElement>(null);
  const { t } = useTranslation();
  const { target, card, session, detail, sessionCount } = info;

  const content = useMemo(() => {
    const questions = detail?.questions ?? [];
    if (card) {
      const items = detail?.card.items ?? [];
      const done = items.filter((item) => item.state === "done").length;
      const assignee = card.assigneeKind === "session" ? t("ui.constellationIndex.tipAssigneeSession") : card.assigneeKind === "human" ? t("ui.constellationIndex.tipAssigneeHuman") : t("ui.constellationIndex.tipAssigneeNone");
      return (
        <>
          <strong className="ci-tip-title">#{card.number} {card.title}</strong>
          <span className="ci-tip-chip" data-state={stateOf(card)}>{text.states[stateOf(card)]}</span>
          <span className="ci-tip-row">{assignee} · {t("ui.constellationIndex.tipSessions", { count: sessionCount })}</span>
          <span className="ci-tip-now">{card.request || t("ui.constellationIndex.tipNoRequest")}</span>
          {questions.length > 0 && <span className="ci-tip-questions">{questions.map((question) => question.text).join(" / ")}</span>}
          <span className="ci-tip-meta">{t("ui.constellationIndex.tipItems", { done, total: items.length })} · {formatUpdated(card.updatedAt)} KST</span>
        </>
      );
    }
    if (session) {
      const status = session.status === "running" ? "running" : session.status === "error" ? "error" : "completed";
      return (
        <>
          <strong className="ci-tip-title">{session.displayName || session.agentName || session.agentSessionId}</strong>
          <span className="ci-tip-chip" data-state={status === "running" ? "run" : status === "error" ? "block" : "review"}>
            {text.sessionStatus[status]}
          </span>
          <span className="ci-tip-row">{session.agentName ?? ""} · {session.nodeId ?? ""} · {session.modelLabel ?? ""}</span>
          <span className="ci-tip-now">{session.lastMessage?.preview ?? ""}</span>
          <span className="ci-tip-meta">{formatUpdated(session.updatedAt)} KST</span>
        </>
      );
    }
    return null;
  }, [card, detail?.card.items, detail?.questions, session, sessionCount, t, text]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const x = target.x ?? 0;
    const y = target.y ?? 0;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const left = Math.min(Math.max(x + (x + 16 + width > window.innerWidth ? -width - 16 : 16), 8), window.innerWidth - width - 8);
    const top = Math.min(Math.max(y + 12, 8), window.innerHeight - height - 8);
    element.style.transform = `translate(${left}px, ${top}px)`;
  });

  return (
    <div ref={ref} className="ci-hover-tip" data-testid="ci-hover-tip" role="tooltip">
      {content}
    </div>
  );
}
