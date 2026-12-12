import { type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ProfileAvatar, useAgentPortraitUrlResolver } from "@seosoyoung/soul-ui";
import type { CardLinkedSession } from "@seosoyoung/soul-ui/cards/card-types";
import type { Chapter, ChapterKind } from "./chapter-model";

const KIND_LABEL: Record<ChapterKind, "instructions" | "comment" | "answer"> = {
  request: "instructions",
  comment: "comment",
  answer: "answer",
};

export function ChapterSection({ chapter, open, past, sessions, onOpen, onCollapse, children }: {
  chapter: Chapter;
  open: boolean;
  past: boolean;
  sessions: readonly CardLinkedSession[];
  onOpen(): void;
  onCollapse(): void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const resolvePortrait = useAgentPortraitUrlResolver();
  const head = useRef<HTMLButtonElement>(null);
  const recollapse = useRef<HTMLButtonElement>(null);
  const toggledByHead = useRef(false);
  useEffect(() => {
    if (!toggledByHead.current) return;
    toggledByHead.current = false;
    (open ? recollapse.current : head.current)?.focus({ preventScroll: true });
  }, [open]);
  const kind = t(`cards.${KIND_LABEL[chapter.kind]}`);
  const people = chapter.participants
    .map(sessionId => sessions.find(session => session.sessionId === sessionId))
    .filter((session): session is CardLinkedSession => Boolean(session))
    .slice(0, 3);
  if (open) return <section className="v3-card-chapter" data-chapter={chapter.key} data-chapter-kind={chapter.kind} data-open="true">
    <header className="v3-card-chapter-head" data-chapter-open-head data-sticky={past || undefined}>
      <span className="v3-card-chapter-text">{chapter.text}</span>
      <span className="v3-card-chapter-meta">
        <span className="v3-card-chapter-kind">{kind}</span>
        <time className="v3-card-chapter-time" dateTime={chapter.at}>{chapterStamp(chapter.at)}</time>
        {past ? <button type="button" ref={recollapse} className="v3-card-chapter-recollapse" data-chapter-recollapse aria-expanded="true" onClick={() => { toggledByHead.current = true; onCollapse(); }}>{t("cards.chronicleStreamRecollapse")}</button> : null}
      </span>
    </header>
    <div className="v3-card-chapter-body" data-chapter-body>{children}</div>
  </section>;
  return <section className="v3-card-chapter" data-chapter={chapter.key} data-chapter-kind={chapter.kind} data-open="false">
    <button type="button" ref={head} className="v3-card-chapter-head" data-chapter-head aria-expanded="false" onClick={() => { toggledByHead.current = true; onOpen(); }}>
      <span className="v3-card-chapter-text">{chapter.text}</span>
      <span className="v3-card-chapter-meta">
        <span className="v3-card-chapter-kind">{kind}</span>
        {chapter.count > 1 ? <span className="v3-card-chapter-count">{t("cards.chronicleOthers", { count: chapter.count - 1 })}</span> : null}
        <time className="v3-card-chapter-time" dateTime={chapter.at}>{chapterStamp(chapter.at)}</time>
        <span className="v3-card-chapter-facts">
          {chapter.decisions ? <span data-chapter-summary="decisions">{t("cards.chronicleStreamDecisions", { count: chapter.decisions })}</span> : null}
          {chapter.evidence ? <span data-chapter-summary="evidence">{t("cards.chronicleStreamEvidence", { count: chapter.evidence })}</span> : null}
          {chapter.errors ? <span data-chapter-errors>{t("cards.chronicleStreamErrors", { count: chapter.errors })}</span> : null}
        </span>
        {people.length ? <span className="v3-card-chapter-people" data-chapter-participants aria-hidden="true">
          {people.map(session => <span className="v3-card-chapter-avatar" key={session.sessionId}>
            <ProfileAvatar role="assistant" hasPortrait={Boolean(session.agentPortraitUrl || resolvePortrait(session.agentId))} portraitUrl={session.agentPortraitUrl || resolvePortrait(session.agentId)} fallbackEmoji="🤖"/>
          </span>)}
        </span> : null}
      </span>
    </button>
  </section>;
}

export function dayOf(at: string) {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function chapterStamp(at: string) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const month = date.getMonth() + 1;
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${month}.${day} ${hour}:${minute}`;
}

export function DateDivider({ at }: { at: string }) {
  const { i18n } = useTranslation();
  const label = new Date(at).toLocaleDateString(i18n.language, { year: "numeric", month: "long", day: "numeric", weekday: "short" });
  return <div className="v3-card-chapter-day" data-chapter-day={dayOf(at)}><time dateTime={at}>{label}</time></div>;
}

export function ErrorSessionRow({ session, onOpen }: { session: CardLinkedSession; onOpen?(sessionId: string): void }) {
  const { t } = useTranslation();
  const name = session.agentName || session.displayName || session.sessionId;
  return <div className="v3-card-chapter-error" data-error-session={session.sessionId}>
    <span className="v3-card-chapter-error-dot" aria-hidden="true"/>
    <span className="v3-card-chapter-error-label">{t("cards.chronicleStreamWorkerError")}</span>
    <span className="v3-card-chapter-error-name">{name}</span>
    <button type="button" className="v3-card-chapter-error-open" onClick={() => onOpen?.(session.sessionId)}>{t("cards.chronicleOpenSession")}</button>
  </div>;
}
