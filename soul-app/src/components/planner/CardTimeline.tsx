import React, { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, TouchableWithoutFeedback, Text, View } from 'react-native';
import type { CardComment, CardDetail, CardQuestion, CardReport } from '../../api/cardTypes';
import type { CardAttachment } from '../../../../packages/wire-schema/src/card_attachments';
import type { Session, SessionEvent } from '../../api/types';
import { cardItemTargetText, formatCardTime } from '../../lib/card-check-item-summary';
import { useSessionStore } from '../../store/sessionStore';
import { useTokens } from '../../theme';
import { UserMessage } from '../events/UserMessage';
import { AssistantMessage } from '../events/AssistantMessage';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { AttachmentImage } from '../AttachmentImage';
import { CardRequestView } from './CardRequestView';
import { CardReportView } from './CardReportView';
import { cardDetailStyles } from './CardDetail.styles';
import { cardImageSource } from '../../lib/card-image-source';
import { segmentCardReportImages } from '../../lib/card-report-images';
import { useAuthStore } from '../../store/authStore';
import { useAgentPortraitResolver } from '../../store/agentPortraitStore';
import { useSettingsStore } from '../../store/settingsStore';
import { extractCardBodyLinks } from '../../lib/card-body-attachments';
import { parseExactAttachmentLink, scopedAttachmentUrl } from '../../lib/attachment-link-view';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { AttachmentReadContextProvider, LinkSessionProvider } from '../../navigation/ContentLinkContexts';
import { CardQuestionBody } from './CardQuestionBlock';
import { cardQuestionViewFromDetail, type CardQuestionView } from './card-question-viewmodel';
import { buildThread } from '../../lib/pas-report-thread-model';
import { CardProgress } from './CardProgress';
import { CardMilestone } from './CardMilestone';
import { CardTextMeasure } from './CardTextMeasure';
import { CardSessionLine } from './CardSessionLine';
import { DisclosureIcon } from '../DisclosureIcon';
import { activeSessionTree, groupTimelineWork, type ThreadItem } from '../../../../packages/soul-ui/src/lib/pas-report-thread-core';

type Entry = { id: string; kind: EntryType; user: boolean; body: string; at: string; sessionId?: string | null;
  itemId?: number | null; spoken?: boolean; withdrawn?: boolean; report?: CardReport; question?: CardQuestion; attachments?: CardAttachment[] };

type RequestSource = { request: string; createdAt: string; attachments?: CardAttachment[] };
type Source = RequestSource | CardQuestion | CardReport | CardComment;
type EntryType = 'request' | 'question' | 'answer' | 'report' | 'comment';
type TimelineItem = { id: string; type: EntryType; source: Source; at: string; sessionId?: string | null; questionView?: CardQuestionView };

export type CardQuestionHandlers = { portraitUri: string | null; onChoose(questionId: string, label: string): void; onAskBack(questionId: string): void; onDone(questionId: string): void };
const PINNED_AT = '9999-12-31T00:00:00Z';
const ENTRY_KIND_KEYS: Record<EntryType, string> = { request: 'cards:instructions', question: 'cards:question', answer: 'cards:answer', report: 'cards:report', comment: 'cards:comment' };

export const CardTimeline = React.memo(function CardTimeline({ detail, onChooseAnswer, commentsOnly = false, surfaceColor, questionHandlers, onToggleExpanded, focusQuestionId, onQuestionLayout, onTimelineLayout, onOpenSession }: {
  commentsOnly?: boolean; surfaceColor?: string; detail: CardDetail; onChooseAnswer(answer: string): void; questionHandlers?: CardQuestionHandlers; onToggleExpanded?(): void;
  onOpenSession?(id: string): void; focusQuestionId?: string; onQuestionLayout?(y: number): void; onTimelineLayout?(y: number): void;
}) {
  useTranslation();
  const catalog = useSessionStore((state) => state.sessions);
  const t = useTokens();
  const avatarBacking = surfaceColor ?? t.colors.background;
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  const assigned = catalog[detail.card.assigneeSessionId ?? ''] ?? detail.sessions.find((session) => session.agentSessionId === detail.card.assigneeSessionId);
  const request = useMemo(() => ({ request: detail.card.request, createdAt: detail.card.createdAt, attachments: detail.card.attachments }),
    [detail.card.request, detail.card.createdAt, detail.card.attachments]);
  // 상세 재조회가 같은 질문을 같은 모양으로 돌려주면 보기 모델도 같은 객체를 돌려줘야
  // 타임라인 행의 memo 경계가 유지된다.
  const viewCache = useRef(new Map<string, { question: CardQuestion; comments: readonly CardComment[]; view: CardQuestionView }>());
  const questionViewFor = (question: CardQuestion) => {
    const relevant = (detail.comments ?? []).filter(comment => comment.questionId === question.id);
    const cached = viewCache.current.get(question.id);
    if (cached && cached.question === question && cached.comments.length === relevant.length
      && cached.comments.every((comment, index) => comment === relevant[index])) return cached.view;
    const view = cardQuestionViewFromDetail(question, detail.comments ?? [], detail.card.title, Boolean(detail.card.assigneeSessionId ?? question.sessionId));
    viewCache.current.set(question.id, { question, comments: relevant, view });
    return view;
  };
  const items: TimelineItem[] = [
    { id: 'request', type: 'request' as const, source: request, at: request.createdAt },
    ...detail.questions.flatMap((question): TimelineItem[] => {
      const questionView = questionHandlers ? questionViewFor(question) : null;
      return [
        { id: `question-${question.id}`, type: 'question', source: question, at: questionView?.open ? PINNED_AT : question.askedAt, sessionId: question.sessionId, questionView: questionView ?? undefined },
        ...(question.answer === null ? [] : [{ id: `answer-${question.id}`, type: 'answer' as const, source: question, at: question.answeredAt ?? question.askedAt }]),
      ];
    }),
    ...detail.reports.map((report): TimelineItem => ({ id: `report-${report.id}`, type: 'report', source: report, at: report.createdAt, sessionId: report.sessionId })),
    ...(detail.comments ?? []).filter((comment) => comment.kind !== 'note' && !comment.questionId)
      .map((comment): TimelineItem => ({ id: `comment-${comment.id}`, type: 'comment', source: comment, at: comment.createdAt, sessionId: comment.sessionId })),
  ].sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
  const renderItem = (item: TimelineItem) => {
    const author = catalog[item.sessionId ?? ''] ?? detail.sessions.find((session) => session.agentSessionId === item.sessionId) ?? assigned;
    const message = <TimelineMessage key={item.id} id={item.id} type={item.type} source={item.source} author={author}
      cardId={detail.card.id} agentId={detail.card.assigneeAgentId} target={item.type === 'comment' && (item.source as CardComment).itemId != null ? cardItemTargetText((item.source as CardComment).itemId!, detail.card.items?.find(row => row.id === (item.source as CardComment).itemId)?.title) : undefined} onChooseAnswer={onChooseAnswer} questionView={item.questionView} questionHandlers={questionHandlers} collapseComment={!commentsOnly} onToggleExpanded={onToggleExpanded} />;
    return item.id === `question-${focusQuestionId}` ? <View key={item.id} onLayout={event => onQuestionLayout?.(event.nativeEvent.layout.y)}>{message}</View> : message;
  };
  if (commentsOnly) return <LinkSessionProvider sessionId={detail.card.assigneeSessionId}><View testID="card-timeline" style={styles.timeline}>{items.filter(item => item.type === 'comment').map(renderItem)}</View></LinkSessionProvider>;
  const byId = new Map(items.map(item => [item.id, item]));
  const sessions = [...detail.sessions, ...(detail.descendantSessions ?? [])];
  const tree = activeSessionTree(sessions.map(session => ({ ...session, sessionId: session.agentSessionId, callerSessionId: session.callerSessionId ?? null })), detail.card.assigneeSessionId);
  const activeIds = new Set(tree.filter(({ session }) => session.status === 'running' && session.sessionId !== detail.card.assigneeSessionId).map(({ session }) => `session:${session.sessionId}`));
  type Item = ThreadItem<CardComment, CardQuestion, CardReport>;
  const expanded = buildThread(detail).flatMap<Item>(item => item.kind === 'progress'
    ? item.entries.map(entry => ({ ...item, id: `${item.id}:${entry.sessionId}:${entry.eventId}`, at: Date.parse(entry.at) || 0, entries: [entry] }))
    : item.kind === 'comments' ? item.comments.map(comment => ({ ...item, id: `comments:${comment.id}`, at: Date.parse(comment.createdAt) || 0, comments: [comment] })) : [item]).sort((a, b) => a.at - b.at);
  const renderThreadItem = (item: Item, hasFollowing: boolean): React.ReactNode => {
    if (item.kind === 'milestone') {
      const delegated = sessions.find(session => item.id === `session:${session.agentSessionId}`);
      return delegated ? <CardSessionLine key={item.id} session={delegated} surfaceColor={avatarBacking} onOpenSession={onOpenSession} /> : <CardMilestone key={item.id} item={item} />;
    }
    const gapAfter = { marginBottom: hasFollowing ? t.uiSpacing.lg : 0 };
    if (item.kind === 'progress') return <AttachmentReadContextProvider key={item.id} context={{ type: 'card', id: detail.card.id }}><View style={gapAfter}><CardProgress entries={item.entries} onToggleExpanded={onToggleExpanded} /></View></AttachmentReadContextProvider>;
    const ids = item.kind === 'request' ? ['request'] : item.kind === 'comments' ? item.comments.map(comment => `comment-${comment.id}`)
      : item.kind === 'report' ? [`report-${item.report.id}`] : [`question-${item.question.id}`, `answer-${item.question.id}`];
    const messages = ids.flatMap(id => { const entry = byId.get(id); return entry ? [entry] : []; });
    return messages.map((entry, index) => <View key={entry.id} style={index < messages.length - 1 ? { marginBottom: t.uiSpacing.lg } : gapAfter}>{renderItem(entry)}</View>);
  };
  const grouped = groupTimelineWork(expanded, activeIds);
  return <LinkSessionProvider sessionId={detail.card.assigneeSessionId}><View testID="card-timeline" onLayout={event => onTimelineLayout?.(event.nativeEvent.layout.y)}>
    <View>
      <View pointerEvents="none" testID="card-timeline-rail" style={{ position: 'absolute', left: t.avatarSize.message / 2, top: 0, bottom: tree.length ? -t.hitTarget.min / 2 : 0, width: 1, backgroundColor: t.colors.textMuted }} />
      {grouped.map((item, index) => {
        const hasFollowing = index < grouped.length - 1 || tree.length > 0;
        return item.kind === 'work-group'
          ? <CardWorkGroup key={item.id} count={item.items.length} earlier={item.earlier} onToggleExpanded={onToggleExpanded}>
            {item.items.map((child, childIndex) => <React.Fragment key={child.id}>{renderThreadItem(child, hasFollowing || childIndex < item.items.length - 1)}</React.Fragment>)}
          </CardWorkGroup>
          : <React.Fragment key={item.id}>{renderThreadItem(item, hasFollowing)}</React.Fragment>;
      })}
    </View>
    {tree.map(({ session, depth }) => <View key={session.sessionId} testID={`card-active-session-${session.sessionId}`} style={{ marginLeft: depth * (t.avatarSize.message + t.uiSpacing.sm) }}>
      {depth > 0 ? <View pointerEvents="none" style={{ position: 'absolute', left: -t.avatarSize.message / 2 - t.uiSpacing.sm, top: -t.hitTarget.min / 2, width: t.avatarSize.message / 2 + t.uiSpacing.sm, height: t.hitTarget.min, borderLeftWidth: 1, borderBottomWidth: 1, borderColor: t.colors.textMuted }} /> : null}
      <CardSessionLine session={session} surfaceColor={avatarBacking} onOpenSession={onOpenSession} />
    </View>)}
  </View></LinkSessionProvider>;
});

function CardWorkGroup({ count, earlier, children, onToggleExpanded }: { count: number; earlier?: boolean; children: React.ReactNode; onToggleExpanded?(): void }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = translate(earlier ? 'cards:earlierWorkCount' : 'cards:intermediateWorkCount', { count });
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} aria-expanded={open} onPress={() => { onToggleExpanded?.(); setOpen(value => !value); }} style={styles.timelineRow}>
      <View style={{ width: t.avatarSize.message, alignItems: 'center' }}><View style={{ width: t.uiSpacing.sm, height: t.uiSpacing.sm, borderRadius: t.uiSpacing.sm / 2, backgroundColor: t.colors.textMuted }} /></View>
      <Text style={{ ...t.foundation.typography.meta, color: t.colors.textSecondary }}>{label}</Text><DisclosureIcon expanded={open} size={t.foundation.typography.meta.fontSize} color={t.colors.textSecondary} />
    </Pressable>
    {open ? children : null}
  </View>;
}

function makeEntry(id: string, type: EntryType, source: Source): Entry {
  switch (type) {
    case 'request': {
      const request = source as RequestSource;
      return { id, kind: type, user: true, body: request.request, at: request.createdAt, attachments: request.attachments };
    }
    case 'question': {
      const question = source as CardQuestion;
      return { id, kind: type, user: false, body: question.text, at: question.askedAt, sessionId: question.sessionId, withdrawn: !!question.withdrawnAt, question };
    }
    case 'answer': {
      const question = source as CardQuestion;
      return { id, kind: type, user: true, body: question.answer!, at: question.answeredAt ?? question.askedAt };
    }
    case 'report': {
      const report = source as CardReport;
      return { id, kind: type, user: false, body: report.body, at: report.createdAt, sessionId: report.sessionId, report };
    }
    case 'comment': {
      const comment = source as CardComment;
      return { id, kind: type, user: comment.authorKind === 'user', body: comment.body, at: comment.createdAt, sessionId: comment.sessionId, itemId: comment.itemId, spoken: comment.kind === 'spoken' };
    }
  }
}

const TimelineMessage = React.memo(function TimelineMessage({ id, type, source, author, cardId, agentId: fallbackAgentId, target, onChooseAnswer, questionView, questionHandlers, collapseComment, onToggleExpanded }: {
  id: string; type: EntryType; source: Source; author?: Session; cardId: string; agentId: string | null; target?: string;
  onChooseAnswer(answer: string): void; questionView?: CardQuestionView; questionHandlers?: CardQuestionHandlers;
  collapseComment: boolean; onToggleExpanded?(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  const entry = makeEntry(id, type, source);
  const agentId = author?.agentId ?? fallbackAgentId;
  const portraits = useAgentPortraitResolver();
  const session: Session = { ...author, agentSessionId: author?.agentSessionId ?? entry.sessionId ?? cardId, displayName: author?.displayName ?? null, status: author?.status ?? 'idle', createdAt: author?.createdAt ?? entry.at, updatedAt: author?.updatedAt ?? entry.at, agentId, agentName: author?.agentName ?? agentId, agentPortraitUrl: portraits.forSession(author?.agentPortraitUrl, agentId) || null };
  const event: SessionEvent = { id: entry.id, type: entry.user ? 'user_message' : 'assistant_message', data: { text: entry.body } };
  const newQuestion = questionHandlers && questionView ? questionView : null;
  const kindLabel = translate(newQuestion?.kind === 'request' ? 'cards:cardRequest' : ENTRY_KIND_KEYS[entry.kind]);
  const kind = <View style={styles.kindRow}>{entry.kind !== 'comment' ? <Text testID={`card-timeline-kind-${entry.kind}`} style={[styles.kind, { color: entry.kind === 'question' ? t.colors.warningText : entry.user ? t.colors.accent : t.colors.successText }]}>{kindLabel}</Text> : null}
    {entry.spoken ? <Text style={styles.meta}>{translate('cards:fromChat')}</Text> : null}{entry.withdrawn ? <Text style={styles.meta}>{translate('cards:withdrawn')}</Text> : null}
    {newQuestion?.revisedAt ? <Text style={styles.meta}>{`${translate('cards:revised')} ${formatCardTime(newQuestion.revisedAt)}`}</Text> : <Text style={styles.meta}>{formatCardTime(entry.at)}</Text>}</View>;
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState<boolean>();
  const measureText = type === 'request' || (collapseComment && type === 'comment');
  const fold = !!entry.report || (measureText && overflowing === true);
  const label = translate(expanded ? 'cards:collapse' : entry.report ? 'cards:viewDetails' : 'cards:showMore');
  const body = newQuestion && questionHandlers ? <View style={{ gap: t.uiSpacing.md }}>
    {newQuestion.title ? <Text style={{ ...t.foundation.typography.cardTitle, color: t.colors.textPrimary }}>{newQuestion.title}</Text> : null}
    <CardQuestionBody view={newQuestion} cardId={cardId} portraitUri={questionHandlers.portraitUri}
      readOnly onChoose={label => questionHandlers.onChoose(newQuestion.id, label)} />
    {entry.question?.withdrawnAt && entry.question.withdrawalReason
      ? <Text testID={`card-question-withdrawal-${entry.id}`} style={styles.withdrawalReason}>{entry.question.withdrawalReason}</Text> : null}
  </View> : <TimelineBody cardId={cardId} target={target} entry={entry} expanded={expanded} onChooseAnswer={onChooseAnswer} measureText={measureText} fits={overflowing === false} fold={fold} onOverflow={setOverflowing} />;
  const message = entry.user ? <UserMessage event={event} session={session} messageKind={kind}>{body}</UserMessage>
    : <AssistantMessage rowInset="none" event={event} session={session} messageKind={kind} bubbleWidth={entry.report || newQuestion ? 'fill' : 'content'}>{body}</AssistantMessage>;
  return fold ? <TouchableWithoutFeedback testID={`card-fold-${entry.id}`} accessibilityRole="button" accessibilityLabel={`${entry.id} ${label}`}
    onPress={() => { onToggleExpanded?.(); setExpanded((old) => !old); }}><View>{message}</View></TouchableWithoutFeedback> : message;
});

function TimelineBody({ cardId, entry, target, expanded, onChooseAnswer, measureText, fits, fold, onOverflow }: { cardId: string; entry: Entry; target?: string; expanded: boolean; onChooseAnswer(answer: string): void; measureText: boolean; fits: boolean; fold: boolean; onOverflow(value: boolean): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  const report = entry.report;
  const jwt = useAuthStore((state) => state.jwt);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const preview = report ? reportSummary(report) : entry.body;
  const links = report ? extractCardBodyLinks(report.body) : [];
  const openContentLink = useOpenContentLink({ type: 'card', id: cardId }, links);
  const imageUrls = report ? reportImages(report) : [];
  const gallery = imageUrls.map(uri => cardImageSource(scopedAttachmentUrl(uri, serverUrl, { type: 'card', id: cardId }), serverUrl, jwt));
  const images = gallery.slice(0, 2);
  const expandedMarkdown = expanded && report?.format === 'markdown';
  return <AttachmentReadContextProvider context={{ type: 'card', id: cardId }}><LinkSessionProvider sessionId={entry.kind === 'comment' ? entry.sessionId : null}><View style={styles.bodyStack}>
    {target ? <Text testID={`card-comment-item-target-${entry.id}`} numberOfLines={1} style={styles.commentTarget}>{target}</Text> : null}
    {measureText ? <CardTextMeasure text={entry.body} onOverflow={onOverflow} paused={expanded} keepWidth={fits} /> : null}
    {measureText
      ? <CardRequestView timeline request={entry.body} attachments={entry.attachments} numberOfLines={expanded || fits ? undefined : 3} />
      : !fold ? <CardRequestView timeline request={entry.body} attachments={entry.attachments} />
      : !expandedMarkdown ? <Text style={[styles.body, t.foundation.typography.body]} numberOfLines={fold && !expanded ? 3 : undefined}>{preview}</Text> : null}
    {entry.question?.withdrawnAt && entry.question.withdrawalReason ? <Text testID={`card-question-withdrawal-${entry.id}`} style={styles.withdrawalReason}>{entry.question.withdrawalReason}</Text> : null}
    {images.length && !expandedMarkdown ? <View style={styles.thumbnails}>{images.map((source, index) => <AttachmentImage key={source.uri}
      testID={`card-report-thumbnail-${report!.id}-${index}`} onOpen={parseExactAttachmentLink(imageUrls[index], serverUrl) ? restoreFocus => { void openContentLink(imageUrls[index], undefined, restoreFocus); } : undefined} source={source} sources={gallery} index={index} accessibilityLabel={translate('app-cards:report.capture', { index: index + 1 })} />)}</View> : null}
    {fold ? <Text style={styles.meta}>{translate(expanded ? 'cards:collapse' : report ? 'cards:viewDetails' : 'cards:showMore')}</Text> : null}
    {expanded && report ? <CardReportView timeline report={report} /> : null}
    {entry.question?.answer === null && !entry.withdrawn ? entry.question.options?.map((option) => <CompactTouchTarget key={option}
      accessibilityRole="button" accessibilityLabel={option} surfaceStyle={styles.option} onPress={() => onChooseAnswer(option)}><Text style={styles.link}>{option}</Text></CompactTouchTarget>) : null}
  </View></LinkSessionProvider></AttachmentReadContextProvider>;
}

export function reportImages(report: CardReport): string[] {
  return report.format === 'html'
    ? [...report.body.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((match) => match[1])
    : segmentCardReportImages(report.body).flatMap((part) => part.kind === 'image' ? [part.url] : []);
}
export function reportSummary(report: CardReport): string {
  const text = report.format === 'html'
    ? report.body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<\/(p|div|h[1-6])>/gi, '\n\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    : segmentCardReportImages(report.body).flatMap((part) => part.kind === 'markdown' ? [part.markdown] : []).join('\n');
  return text.trim().replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim();
}
