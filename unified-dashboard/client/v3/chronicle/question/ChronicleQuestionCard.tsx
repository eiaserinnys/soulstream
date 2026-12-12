import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button, ProfileAvatar } from "@seosoyoung/soul-ui";
import type { CardQuestion } from "@seosoyoung/soul-ui/cards/card-types";
import { CardQuestionBody, type CardQuestionView } from "../../CardQuestionBlock";
import { formatTime } from "../../CardCheckItemRow";
import { questionTitle } from "./question-view";
import "../../v3-card-chronicle-question.css";

/**
 * 장 안 질문 한 건. 열린 질문은 제목·본문·글타래·선택지를, 답한 질문은 접힌 채
 * 받은 답 줄을, 철회한 질문은 사유와 「원문」 펼침을 보인다.
 */
export function ChronicleQuestionCard({ question, view, portraitUrl, userPortraitUrl, sequence, count, active = false, initiallyExpanded = false, onAppend }: {
  question: CardQuestion;
  view: CardQuestionView;
  portraitUrl: string | null;
  userPortraitUrl?: string | null;
  sequence?: number;
  count?: number;
  active?: boolean;
  initiallyExpanded?: boolean;
  onAppend?(questionId: string): void;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const shownAt = view.revisedAt ?? question.askedAt;
  const [originalOpen, setOriginalOpen] = useState(false);
  const withdrawn = Boolean(question.withdrawnAt);
  const state = withdrawn ? "withdrawn" : view.open ? "open" : "answered";
  const answered = state === "answered";
  const bodyHidden = withdrawn ? !originalOpen : answered ? !expanded : false;
  const title = questionTitle(view);
  const answer = view.selectedOption ?? view.answer;
  const label = state === "open"
    ? view.kind === "request" ? t("cards.cardRequest") : t("cards.chronicleQuestionAnswerRequest")
    : t("cards.question");
  return <section className="v3-card-question-card" data-question-card={question.id} data-question-state={state}
    data-question-active={active || undefined}>
    <div className="v3-card-question-card-head" data-question-head>
      {state === "withdrawn"
        ? <span className="v3-card-bubble-kind v3-card-question-withdrawn-chip">{t("cards.withdrawn")}</span>
        : <>
          <ProfileAvatar role="assistant" hasPortrait={Boolean(portraitUrl)} portraitUrl={portraitUrl} fallbackEmoji="🤖" />
          <span className="v3-card-question-card-kind">{label}</span>
          {state === "open" && count && count > 1 && sequence ? <span className="v3-card-question-card-seq">{sequence}/{count}</span> : null}
          {state === "open" && view.awaitingAgent ? <span className="v3-card-question-waiting-chip">{t("cards.chronicleQuestionWaitingAssignee")}</span> : null}
        </>}
      {view.revisedAt ? <span>{t("cards.revised")}</span> : null}
      <time dateTime={shownAt}>{formatTime(shownAt, i18n.language)}</time>
      {state === "withdrawn" ? <h3 className="v3-card-question-title"><s>{title}</s></h3> : null}
      {withdrawn ? <button type="button" className="v3-card-question-original" data-question-original aria-expanded={originalOpen}
        onClick={() => setOriginalOpen(current => !current)}>{t("cards.chronicleQuestionOriginal")}
        {originalOpen ? <ChevronUp className="h-3 w-3" aria-hidden="true" /> : <ChevronDown className="h-3 w-3" aria-hidden="true" />}</button> : null}
      {answered ? <button type="button" className="v3-card-question-expand" data-question-expand aria-expanded={expanded}
        onClick={() => setExpanded(current => !current)}>
        <span className="v3-card-question-title">{title}</span>
        {expanded ? <ChevronUp className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
      </button> : null}
    </div>
    {state === "open" && view.title ? <h3 className="v3-card-question-title">{view.title}</h3> : null}
    <CardQuestionBody view={view} portraitUrl={portraitUrl} userPortraitUrl={userPortraitUrl} layout="columns" readOnly
      bodyHidden={bodyHidden} bodyClamp={state === "open"} answeredAt={question.answeredAt ?? null} />
    {withdrawn && question.withdrawalReason ? <p className="v3-card-question-withdrawal">{question.withdrawalReason}</p> : null}
    {answered ? <div className="v3-card-question-answer-row" data-question-answer-row>
      <span className="pas-report-received-label">{t("cards.receivedAnswer")}</span>
      <span className="v3-card-question-answer">{answer}</span>
      {question.answeredAt ? <time dateTime={question.answeredAt}>{formatTime(question.answeredAt, i18n.language)}</time> : null}
      <span className="v3-card-question-answer-grow" />
      <Button variant="ghost" size="xs" data-card-question-append onClick={() => onAppend?.(question.id)}>{t("cards.appendAnswer")}</Button>
    </div> : null}
  </section>;
}
