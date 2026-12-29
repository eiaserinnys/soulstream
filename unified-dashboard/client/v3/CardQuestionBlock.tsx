import { useTranslation } from "react-i18next";
import { useState } from "react";
import { ThinkingOrb } from "@seosoyoung/soul-ui/components/chat/WorkingOrb";
import type { PersistentReportEntry } from "../../../packages/wire-schema/src/persistent_report";
import { Badge, Button, MarkdownContent, useInternalLinkClick } from "@seosoyoung/soul-ui";
import { isPlainLeftClick } from "@seosoyoung/soul-ui/components/InternalLinkProvider";
import { InputRequestOptionContent } from "@seosoyoung/soul-ui/components/InputRequestOptionContent";
import { MarkdownImage } from "@seosoyoung/soul-ui/components/MarkdownImage";
import { ProfileAvatar } from "@seosoyoung/soul-ui/components/ProfileAvatar";
import type { CardComment, CardQuestion } from "@seosoyoung/soul-ui/cards/card-types";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
type CardQuestionAttachment = NonNullable<CardQuestion["attachments"]>[number];
import { Check, Link } from "lucide-react";
import { formatTime } from "./CardCheckItemRow";
import { cardAttachmentSelectionFromEvidence } from "./card-attachment-selection";
import { CardImageViewer } from "./CardImageViewer";
import { questionThreadLabel } from "./chronicle/question/thread-label";
import "./v3-card-check-items.css";
import "./card-question.css";

/** 열린 질문 본문을 세 줄로 줄이는 기준 글자 수. 시안의 120자를 그대로 쓴다. */
export const QUESTION_BODY_LIMIT = 120;

export type CardQuestionView = {
  id: string;
  title: string | null;
  background: string;
  kind: "choice" | "request";
  options: { label: string; description: string | null; recommended: boolean }[];
  attachments: CardQuestionAttachment[];
  thread: { id: string; author: "user" | "agent"; body: string; at: string }[];
  open: boolean;
  selectedOption: string | null;
  answer: string | null;
  revisedAt: string | null;
  awaitingAgent: boolean;
  canAskBack?: boolean;
  answerPreview?: boolean;
};

export function isOpenCardQuestion(question: CardQuestion) {
  return question.answer === null && question.answeredAt === null && !question.withdrawnAt;
}

function questionOptions(details: CardQuestion["optionDetails"], labels: CardQuestion["options"]) {
  const list: { label: string; description?: string | null; recommended?: boolean }[] =
    details?.length ? details : (labels ?? []).map(label => ({ label }));
  return list.map(option => ({ label: option.label, description: option.description ?? null, recommended: option.recommended === true }));
}

function revisedTime(revisedAt: string | null | undefined, revision: number | null | undefined) {
  return (revision ?? 1) >= 2 && revisedAt ? revisedAt : null;
}

export function cardQuestionDetailView(question: CardQuestion, comments: readonly CardComment[], _cardTitle: string, canAskBack?: boolean): CardQuestionView {
  const thread = comments
    .filter(comment => comment.questionId === question.id && comment.kind !== "note")
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
    .map(comment => ({ id: comment.id, author: comment.authorKind, body: comment.body, at: comment.createdAt }));
  const open = isOpenCardQuestion(question);
  return {
    id: question.id,
    answerPreview: question.answerPreview,
    title: question.title?.trim() || null,
    background: question.text,
    kind: question.kind === "request" ? "request" : "choice",
    options: questionOptions(question.optionDetails, question.options),
    attachments: question.attachments ?? [],
    thread,
    open,
    selectedOption: question.selectedOption ?? null,
    answer: open ? null : question.answer,
    revisedAt: revisedTime(question.revisedAt, question.revision),
    ...(canAskBack === undefined ? {} : { canAskBack }),
    awaitingAgent: canAskBack !== false && open && thread.at(-1)?.author === "user",
  };
}

export function cardQuestionSheetView(entry: PersistentReportEntry): CardQuestionView {
  const options = questionOptions(entry.question_option_details, entry.options);
  const thread = [...(entry.question_thread ?? [])]
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id))
    .map(turn => ({ id: turn.id, author: turn.author_kind, body: turn.body, at: turn.created_at }));
  const open = (entry.state ?? "open") === "open";
  const answer = open ? null : entry.answer || null;
  return {
    id: entry.question_id ?? entry.key,
    answerPreview: entry.question_answer_preview,
    title: entry.question_title?.trim() || entry.title,
    background: entry.question_text ?? entry.context,
    kind: entry.question_kind === "request" ? "request" : "choice",
    options,
    attachments: entry.question_attachments ?? [],
    thread,
    open,
    selectedOption: answer ? options.find(option => option.label === answer)?.label ?? null : null,
    answer,
    revisedAt: revisedTime(entry.question_revised_at, entry.question_revision),
    awaitingAgent: open && thread.at(-1)?.author === "user",
  };
}

type BodyProps = {
  view: CardQuestionView;
  portraitUrl: string | null;
  userPortraitUrl?: string | null;
  pending?: boolean;
  /** 좁은 장(PAS 판, 휴대폰 폭)에서는 선택지 설명을 이름 아래에 쌓는다. */
  layout?: "columns" | "stack";
  readOnly?: boolean;
  /** 답한 질문을 접은 채 받은 답 줄만 보일 때 본문·첨부·선택지를 감춘다(글타래는 남긴다). */
  bodyHidden?: boolean;
  /** 열린 질문의 긴 본문을 세 줄로 줄이고 「더 보기」를 붙인다. */
  bodyClamp?: boolean;
  /** 글타래 줄이 답 전인지 답 뒤인지 가르는 시각. */
  answeredAt?: string | null;
  /** 보내는 동안 누른 행을 잠근 채로 두려면 결과를 돌려준다. false면 그 행을 놓는다. */
  onChoose?(label: string): boolean | void | Promise<boolean | void>;
};

export function CardQuestionBody({ view, portraitUrl, userPortraitUrl, pending = false, layout = "stack", readOnly = false, bodyHidden = false, bodyClamp = false, answeredAt, onChoose }: BodyProps) {
 const {t,i18n}=useTranslation();
  const [image, setImage] = useState<{ src: string; alt: string; attachment?: ChatAttachmentItem } | null>(null);
  const internalLinkClick = useInternalLinkClick();
  const [picked, setPicked] = useState<{ id: string; label: string } | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [bodyOpen, setBodyOpen] = useState(false);
  const pickedLabel = picked?.id === view.id ? picked.label : null;
  const locked = !view.open || pending || sending !== null || pickedLabel !== null;
  const choose = async (label: string) => {
    if (!onChoose || locked) return;
    setSending(label);
    setPicked({ id: view.id, label });
    try {
      if (await onChoose(label) === false) setPicked(current => current?.id === view.id && current.label === label ? null : current);
    } finally { setSending(null); }
  };
  const images = view.attachments.filter(item => item.type === "image");
  const links = view.attachments.filter(item => item.type === "link");
  const choices = view.kind === "request" ? [] : view.options;
  const collapsible = bodyClamp && !view.answerPreview && view.background.length > QUESTION_BODY_LIMIT;
  const clamped = collapsible && !bodyOpen;
  const optionContent = (choice: CardQuestionView["options"][number]) => <InputRequestOptionContent layout={layout} option={{ label: choice.label, description: choice.description ?? undefined }}
    descriptionClassName="v3-card-question-effect"
    labelAccessory={choice.recommended ? <Badge variant="info" size="sm" className="v3-card-question-recommended">{t("cards.recommended")}</Badge> : null} />;
  return <div className="v3-card-question-body" data-question-kind={view.kind} data-open={view.open || undefined}>
    <div className={`v3-card-question-background${clamped ? " v3-card-three-lines" : ""}`} data-question-body hidden={bodyHidden || undefined} data-v3-selectable-content="true"><MarkdownContent content={view.background} codeBlockLayout={view.answerPreview ? "document" : "bounded"} /></div>
    {collapsible ? <button type="button" className="v3-card-question-more" data-question-body-more aria-expanded={bodyOpen}
      onClick={() => setBodyOpen(current => !current)}>{bodyOpen ? t("cards.collapse") : t("cards.showMore")}</button> : null}
    {images.length ? <div className="v3-card-check-item-evidence" data-evidence-type="image" hidden={bodyHidden || undefined}>{images.map((item, index) =>
      <figure key={`${item.url}:${index}`} title={item.label}>
        <MarkdownImage variant="card-evidence" src={item.previewUrl ?? item.url} alt={item.label}
          onOpen={(src, alt) => setImage({ src, alt, attachment: cardAttachmentSelectionFromEvidence(item) ?? undefined })} />
      </figure>)}</div> : null}
    {links.length ? <div className="v3-card-check-item-links" data-evidence-type="link" hidden={bodyHidden || undefined}>{links.map((item, index) => {
      const attachment = cardAttachmentSelectionFromEvidence(item);
      return <a key={`${item.url}:${index}`} href={item.originalUrl ?? item.url} target="_blank" rel="noreferrer" title={item.label}
        onClick={event => {
          if (!isPlainLeftClick(event)) return;
          if (attachment) {
            event.preventDefault();
            setImage({ src: attachment.previewUrl ?? attachment.originalUrl ?? item.url, alt: item.label, attachment });
          } else internalLinkClick(event);
        }}><Link className="h-3 w-3" aria-hidden="true" />{item.label}</a>;
    })}</div> : null}
    {view.thread.length ? <ol className="v3-card-question-thread" aria-label={t("cards.askBack")}>
      {view.thread.map(turn => <li key={turn.id} data-author={turn.author}>
        <ProfileAvatar role={turn.author === "user" ? "user" : "assistant"} hasPortrait fallbackEmoji={turn.author === "user" ? "👤" : "🤖"} portraitUrl={turn.author === "user" ? userPortraitUrl : portraitUrl} />
        <div className="v3-card-question-turn" data-v3-selectable-content="true">
          <div className="v3-card-question-thread-label"><span>{t(`cards.${questionThreadLabel(turn.author, turn.at, answeredAt)}`)}</span><time dateTime={turn.at}>{formatTime(turn.at, i18n.language)}</time></div>
          <MarkdownContent content={turn.body} />
        </div>
      </li>)}
      {view.awaitingAgent ? <li data-author="agent" data-waiting="true" aria-label={t("cards.waitingForAssignee")}>
        <ProfileAvatar role="assistant" hasPortrait fallbackEmoji="🤖" portraitUrl={portraitUrl} />
        <div className="v3-card-question-turn"><ThinkingOrb state="working" size={20} theme="auto" aria-hidden="true" /><span className="v3-card-question-meta">{t("cards.chronicleQuestionWaitingReply")}</span></div>
      </li> : null}
    </ol> : null}
    {choices.length && readOnly && view.open ? <ul className="v3-card-question-options" aria-label={t("cards.options")} data-v3-selectable-content="true" hidden={bodyHidden || undefined}>
      {choices.map(choice => <li key={choice.label}>{optionContent(choice)}</li>)}
    </ul> : choices.length ? <div className="v3-card-question-choices" role="group" aria-label={t("cards.options")} hidden={bodyHidden || undefined}>
      {choices.map(choice => {
        const chosen = pickedLabel !== null ? pickedLabel === choice.label : !view.open && view.selectedOption === choice.label;
        return <Button key={choice.label} variant="choice" className="w-full px-3 py-2.5" disabled={locked && !chosen}
          aria-disabled={chosen && locked ? true : undefined}
          data-selected={chosen ? "true" : undefined} aria-pressed={chosen || undefined}
          onClick={() => { if (!locked) void choose(choice.label); }}>
          {chosen ? <span className="v3-card-question-chosen-mark" aria-hidden="true"><Check className="h-3 w-3" /></span> : null}
          {optionContent(choice)}
        </Button>;
      })}
    </div> : null}
    <CardImageViewer image={image} attachments={[]} onClose={() => setImage(null)} />
  </div>;
}

type ActionsProps = {
  view: CardQuestionView;
  pending?: boolean;
  onAnswerFreely(): void;
  onAskBack(): void;
  onDone?(): void;
  /** 아래 입력창이 보이는 자리(펼친 장, 카드 상세)에서는 입력창 자체가 「다르게 답하기」라 단추를 두지 않는다. */
  composerVisible?: boolean;
};

/** 늘 있는 두 동작. 부탁 장은 「했어」 하나가 더 붙는다. */
export function CardQuestionActions({ view, pending = false, onAnswerFreely, onAskBack, onDone, composerVisible = false }: ActionsProps) {
 const {t}=useTranslation();
  if (!view.open) return null;
  return <div className="chat-ui-actions v3-card-question-actions">
    {composerVisible ? null : <Button variant="outline" disabled={pending} onClick={onAnswerFreely}>{t("cards.answerFreely")}</Button>}
    {view.canAskBack !== false && <Button variant="outline" disabled={pending} onClick={onAskBack}>{t("cards.askBack")}</Button>}
    {view.kind === "request" ? <Button variant="default" disabled={pending} onClick={onDone}>{t("cards.doneResponse")}</Button> : null}
  </div>;
}

/** 답을 보낸 뒤의 줄: 받은 답과 「덧붙이기」. 덧붙인 말은 같은 질문에 이어진 커멘트로 간다. */
export function CardQuestionAnswered({ view, onAppend }: { view: CardQuestionView; onAppend?(): void }) {
 const {t}=useTranslation();
  if (view.open || !view.answer) return null;
  return <div className="v3-card-question-answered">
    <span className="pas-report-received-label">{t("cards.receivedAnswer")}</span><span className="v3-card-question-answer">{view.answer}</span>
    {onAppend ? <Button variant="ghost" size="xs" onClick={onAppend}>{t("cards.appendAnswer")}</Button> : null}
  </div>;
}

