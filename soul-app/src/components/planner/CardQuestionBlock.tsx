// 카드 #1197: 질문 장 「결정 한 장」의 앱 부품. PAS 판 장과 카드 상세 커멘트 탭이 같이 쓴다.
// 선택지는 앱의 AskUserQuestion(ChatInputRequest) 선택지 묶음(옅은 선으로 나눈 행)을 그대로 쓰되,
// 누르면 바로 가므로 동그라미 표시는 두지 않는다.
import React, { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { translate as appTranslate } from '../../i18n/appI18n';
import { useAuthStore } from '../../store/authStore';
import { resolveRemoteImageSource } from '../../lib/remote-image';
import { RemoteImage } from '../RemoteImage';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens, type DesignTokens } from '../../theme';
import { capsuleRadius } from '../../theme/tokens';
import { cardImageSource } from '../../lib/card-image-source';
import { scopedAttachmentUrl } from '../../lib/attachment-link-view';
import { toCardAttachmentView, type AttachmentView } from '../../lib/attachment-view';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { makeChatInputRequestStyles as makeRequestStyles } from '../chat/ChatInputRequest.styles';
import { AttachmentImage } from '../AttachmentImage';
import { AttachmentPreviewModal } from '../AttachmentPreviewModal';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { GlassButton } from '../GlassSurface';
import { PlannerMarkdownText } from './PlannerMarkdownText';
import type { CardQuestionView } from './card-question-viewmodel';

/** 질문 장과 아래 입력창을 잇는 대상. 고칠 점 대상과 같은 자리에 선다. */
export type CardQuestionTarget = { kind: 'ask'; questionId: string } | { kind: 'append'; questionId: string; label: string };
type TargetEntry = { target: CardQuestionTarget | null; focus: number };
const targets = new Map<string, TargetEntry>();
// 늦게 온 저장 응답이 이미 닫힌 화면의 덧붙이기 대상을 되살리지 않게 key별 세대 수를 센다. clear가 올린다.
const generations = new Map<string, number>();
const listeners = new Set<() => void>();
const EMPTY: TargetEntry = { target: null, focus: 0 };
function notify() { listeners.forEach(listener => listener()); }
export function setCardQuestionTarget(cardId: string, target: CardQuestionTarget | null, focus = false) {
  const current = targets.get(cardId) ?? EMPTY;
  targets.set(cardId, { target, focus: focus ? current.focus + 1 : current.focus });
  notify();
}
/** 대상과 아직 따르지 않은 초점 요청을 함께 지운다. 화면 수명이 끝날 때 쓴다(계약 3절 15번). */
export function clearCardQuestionTarget(cardId: string) {
  generations.set(cardId, (generations.get(cardId) ?? 0) + 1);
  if (!targets.delete(cardId)) return;
  notify();
}
/** 초점 요청을 한 번 소비한다. 남은 요청이 없으면 false. */
export function consumeCardQuestionFocus(cardId: string): boolean {
  const current = targets.get(cardId);
  if (!current || current.focus === 0) return false;
  targets.set(cardId, { ...current, focus: 0 });
  notify();
  return true;
}
/** 대상을 세운 화면(카드 상세 시트, 펼친 장)이 살아 있는 동안만 대상과 초점 요청을 남긴다. */
export function useCardQuestionTargetLifetime(cardId: string) {
  React.useEffect(() => () => clearCardQuestionTarget(cardId), [cardId]);
}
/**
 * 선택 답을 저장하고, 저장이 성공한 뒤에만 덧붙이기 대상을 세운다.
 * 실패하면 대상을 세우지 않고 호출자의 기존 실패 처리(알림)를 그대로 쓴다.
 */
export async function answerCardQuestionChoice(targetKey: string, questionId: string, label: string,
  save: () => Promise<boolean>): Promise<boolean> {
  // 요청을 시작한 화면 수명에 결과 반영을 묶는다. 기다리는 동안 화면이 닫히면 대상을 세우지 않는다.
  const generation = generations.get(targetKey) ?? 0;
  const saved = await save();
  if (saved && (generations.get(targetKey) ?? 0) === generation)
    setCardQuestionTarget(targetKey, { kind: 'append', questionId, label });
  return saved;
}
export function useCardQuestionTarget(cardId: string) {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => targets.get(cardId) ?? EMPTY, () => EMPTY);
}
export function cardQuestionTargetText(target: CardQuestionTarget) {
  return target.kind === 'ask' ? appTranslate('cards:askBack') : appTranslate('cards:appendTo', { answer: target.label });
}
export function cardQuestionPlaceholder(target: CardQuestionTarget | null, open: boolean) {
  return appTranslate(target?.kind === 'ask' ? 'cards:followUpPlaceholder' : target?.kind === 'append' ? 'cards:appendPlaceholder'
    : open ? 'cards:answerPlaceholder' : 'cards:comment');
}

/** 받은 답은 답한 뒤 남은 선택지 행을 흐리게 하는 데 쓴다(기존 흐림 값). */
const DIMMED_OPACITY = 0.45;

export function CardQuestionBody({ view, cardId, portraitUri, userInitial, onChoose, busy = false, readOnly = false, surface = 'card' }: {
  view: CardQuestionView; cardId: string; portraitUri: string | null; userInitial?: string; onChoose(label: string): void; busy?: boolean; readOnly?: boolean;
  /** 그리는 표면. PAS 장 위에서는 장의 선 색을 쓴다(화면 계약 3절 5번). */
  surface?: 'card' | 'pas';
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const requestStyles = useMemo(() => makeRequestStyles(t), [t]);
  const jwt = useAuthStore(state => state.jwt);
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const openContentLink = useOpenContentLink({ type: 'card', id: cardId });
  const images = view.attachments.filter(item => item.type === 'image');
  const links = view.attachments.filter(item => item.type === 'link');
  const ordered = [...images, ...links];
  const entries = ordered.map(item => {
    if (!item.attachment_id) return null;
    const readContext = { type: 'card' as const, id: cardId };
    let attachment: AttachmentView;
    if (item.availability && item.read_context) {
      attachment = toCardAttachmentView({ type: item.type, label: item.label, url: '', attachment_id: item.attachment_id,
        read_context: item.read_context, availability: item.availability, previewUrl: null, originalUrl: '' });
    } else if (item.descriptor && item.read_context) {
      attachment = toCardAttachmentView({ type: item.type, label: item.label, url: item.url, attachment_id: item.attachment_id,
        read_context: item.read_context, descriptor: item.descriptor, previewUrl: item.previewUrl ?? null, originalUrl: item.originalUrl ?? '' });
    } else {
      attachment = { key: item.attachment_id, name: item.label, mimeType: null, byteSize: null,
        previewKind: item.type === 'image' ? 'image' : 'info', readContext,
        source: { kind: 'unavailable', availability: 'unresolved' } };
    }
    return item.read_context?.id === cardId ? attachment : {
      ...attachment, readContext, source: { kind: 'unavailable' as const, availability: 'unavailable' as const },
    };
  });
  const attachmentItems = entries.filter((entry): entry is AttachmentView => entry !== null);
  const [selected, setSelected] = useState<number | null>(null);
  const restoreFocus = useRef<(() => void) | undefined>(undefined);
  const openAttachment = (item: typeof ordered[number], restore?: () => void) => {
    const attachment = entries[ordered.indexOf(item)];
    if (attachment) {
      restoreFocus.current = restore;
      setSelected(attachmentItems.indexOf(attachment));
    } else void openContentLink(item.url, item.label);
  };
  const imageSources = images.map(item => cardImageSource(
    scopedAttachmentUrl(item.previewUrl ?? item.originalUrl ?? item.url, serverUrl, { type: 'card', id: cardId }),
    serverUrl, jwt));
  const avatar = (author: 'user' | 'agent') => author === 'agent' && portraitUri
    ? <RemoteImage source={resolveRemoteImageSource(portraitUri, serverUrl, jwt)} style={styles.avatar} accessibilityIgnoresInvertColors />
    : <View style={[styles.avatar, styles.avatarFallback]}><Text style={styles.avatarFallbackText}>
      {author === 'user' ? userInitial ?? translate('app-cards:question.myInitial') : translate('app-cards:question.assigneeInitial')}</Text></View>;
  return <View testID={`card-question-${view.id}`} style={styles.body}>
    <PlannerMarkdownText markdown={view.background} readContext={{ type: 'card', id: cardId }} />
    {images.length ? <View style={styles.evidence}>{images.map((item, index) => <View key={`${item.attachment_id ?? item.url}-${index}`} style={styles.imageEvidence}>
      <AttachmentImage accessibilityLabel={item.label || translate('app-cards:question.attachment', { index: index + 1 })}
        onOpen={item.attachment_id ? restore => openAttachment(item, restore) : undefined}
        unavailableMessage={entries[index]?.source.kind === 'unavailable'
          ? translate(entries[index]?.source.availability === 'missing' ? 'ui:attachment.missing' : 'ui:attachment.loadFailed') : undefined}
        source={imageSources[index]} sources={imageSources} captions={images.map(image => image.label)}
        mimeType={item.descriptor?.mime_type} filename={item.descriptor?.name ?? item.label}
        mimeTypes={images.map(image => image.descriptor?.mime_type)}
        index={index} variant="cardCheckItem" />
    </View>)}</View> : null}
    {links.length ? <View style={styles.evidenceLinks}>{links.map((item, index) => <CompactTouchTarget
      key={`${item.attachment_id ?? item.url}-${index}`} accessibilityRole="link" accessibilityLabel={item.label || item.url}
      frameStyle={styles.linkFrame} surfaceStyle={styles.linkSurface} onPress={() => openAttachment(item)}>
      <View style={styles.linkContent}>
        <Ionicons name="open-outline" size={t.foundation.typography.meta.fontSize} color={t.colors.link} />
        <Text numberOfLines={1} style={styles.linkText}>{item.label || item.url}</Text>
      </View>
    </CompactTouchTarget>)}</View> : null}
    {selected !== null ? <AttachmentPreviewModal item={attachmentItems[selected]} items={attachmentItems} initialIndex={selected}
      onClose={() => { setSelected(null); restoreFocus.current?.(); }} /> : null}
    {view.thread.length ? <View testID={`card-question-thread-${view.id}`} style={styles.thread}>
      {view.thread.map(turn => <View key={turn.id} style={styles.turn}>{avatar(turn.author)}
        <View style={styles.turnText}><PlannerMarkdownText markdown={turn.body} readContext={{ type: 'card', id: cardId }} /></View></View>)}
      {view.awaitingAgent ? <View testID={`card-question-waiting-${view.id}`} style={styles.turn} accessibilityLabel={translate('cards:waitingForAssignee')}>
        {avatar('agent')}
        <View style={styles.waiting}><ActivityIndicator size="small" color={t.colors.textMuted} /><Text style={styles.meta}>{translate('cards:waitingForAnswer')}</Text></View>
      </View> : null}
    </View> : null}
    {view.kind === 'choice' && view.options.length ? <View accessibilityRole="radiogroup"
      style={[requestStyles.optionsGroup, styles.choices, surface === 'pas' && styles.choicesOnPas]}>
      {view.options.map((option, index) => {
        const chosen = !view.open && view.selectedOption === option.label;
        return <React.Fragment key={option.label}>
          {index > 0 ? <View style={requestStyles.optionDividerBare} /> : null}
          <Pressable testID={`card-question-choice-${index}`} accessibilityRole="button" disabled={!view.open || busy || readOnly}
            accessibilityLabel={[option.label, option.recommended ? translate('cards:recommended') : null, option.description].filter(Boolean).join('. ')}
            accessibilityState={{ selected: chosen, disabled: !view.open || busy || readOnly }} onPress={() => onChoose(option.label)}
            style={({ pressed }) => [requestStyles.optionRow, styles.choiceRow, !option.description && styles.choiceRowCentered,
              (chosen || pressed) && requestStyles.optionRowActive, !view.open && !chosen && styles.dimmed]}>
            <View style={requestStyles.optionCopy}>
              <View style={styles.labelRow}><Text style={styles.choiceLabel}>{option.label}</Text>
                {option.recommended ? <Text style={styles.recommended}>{translate('cards:recommended')}</Text> : null}</View>
              {option.description ? <Text style={styles.effect}>{option.description}</Text> : null}
            </View>
          </Pressable>
        </React.Fragment>;
      })}
    </View> : null}
  </View>;
}

/** 늘 있는 동작. 아래 입력창이 보이는 자리에서는 입력창이 「다르게 답하기」라 단추를 두지 않는다. */
export function CardQuestionActions({ view, composerVisible = false, busy = false, bar = false, onAnswerFreely, onAskBack, onDone, onChoose }: {
  view: CardQuestionView; composerVisible?: boolean; busy?: boolean; bar?: boolean; onAnswerFreely(): void; onAskBack(): void; onDone?(): void; onChoose?(label: string): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  if (!view.open) return null;
  const button = (label: string, onPress: () => void, primary = false) => <GlassButton key={label} variant={primary ? 'primary' : 'paper'} size="compact"
    busy={busy} accessibilityLabel={label} onPress={onPress} style={styles.button}>
    <Text style={[styles.buttonLabel, primary && { color: t.colors.accentText }]}>{label}</Text>
  </GlassButton>;
  const actions = <>
    {bar && view.kind === 'choice' ? view.options.map(option => button(`${option.label}${option.recommended ? ` · ${translate('cards:recommended')}` : ''}`, () => onChoose?.(option.label), option.recommended)) : null}
    {bar && view.kind === 'request' ? button(translate('cards:doneResponse'), () => onDone?.(), true) : null}
    {!bar && !composerVisible ? button(translate('cards:answerFreely'), onAnswerFreely) : null}
    {view.canAskBack !== false ? button(translate('cards:askBack'), onAskBack) : null}
    {bar && !composerVisible ? button(translate('cards:answerFreely'), onAnswerFreely) : null}
    {!bar && view.kind === 'request' ? button(translate('cards:doneResponse'), () => onDone?.(), true) : null}
  </>;
  return bar ? actions : <View testID="card-question-actions" style={styles.actions}>{actions}</View>;
}

/** 답을 보낸 뒤: 받은 답과 「덧붙이기」. 덧붙인 말은 같은 질문에 이어진 커멘트로 간다. */
export function CardQuestionAnswered({ view, onAppend }: { view: CardQuestionView; onAppend(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  if (view.open || !view.answer) return null;
  return <View testID="card-question-answered" style={styles.answered}>
    <Text selectable style={styles.answerText}><Text style={styles.meta}>{`${translate('cards:receivedAnswer')}  `}</Text>{view.answer}</Text>
    <GlassButton variant="plain" size="compact" accessibilityLabel={translate('cards:appendAnswer')} onPress={onAppend}><Text style={styles.metaLink}>{translate('cards:appendAnswer')}</Text></GlassButton>
  </View>;
}

function makeStyles(t: DesignTokens) {
  const type = t.foundation.typography;
  return StyleSheet.create({
    body: { gap: t.uiSpacing.md },
    background: { ...type.body, color: t.colors.textPrimary },
    evidence: { flexDirection: 'row', flexWrap: 'wrap', gap: t.uiSpacing.sm },
    imageEvidence: { alignItems: 'flex-start' },
    evidenceLinks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: t.uiSpacing.xs },
    linkFrame: { alignSelf: 'flex-start', maxWidth: '100%' },
    linkSurface: { minHeight: t.controlHeight.chip, backgroundColor: t.colors.surfaceCode, maxWidth: '100%', borderRadius: t.foundation.radius.capsule,
      borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, paddingHorizontal: t.uiSpacing.sm },
    linkContent: { flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xxs, maxWidth: '100%' },
    linkText: { ...type.meta, color: t.colors.link, fontWeight: '600', flexShrink: 1 },
    thread: { gap: t.uiSpacing.sm },
    turn: { flexDirection: 'row', alignItems: 'flex-start', gap: t.uiSpacing.sm },
    avatar: { width: t.avatarSize.message, height: t.avatarSize.message, borderRadius: capsuleRadius(t.avatarSize.message), backgroundColor: t.colors.border },
    avatarFallback: { alignItems: 'center', justifyContent: 'center' },
    avatarFallbackText: { ...type.meta, color: t.colors.textMuted, fontWeight: '600' },
    turnText: { ...type.body, flex: 1, minWidth: 0, color: t.colors.textPrimary, paddingTop: (t.avatarSize.message - type.body.lineHeight) / 2 },
    waiting: { flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm, minHeight: t.avatarSize.message },
    choices: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
    choicesOnPas: { borderTopColor: t.persistentSession.line, borderBottomColor: t.persistentSession.line },
    dimmed: { opacity: DIMMED_OPACITY },
    choiceRow: { minHeight: t.foundation.minHeight.row, alignSelf: 'stretch' },
    /** 설명 없는 변형 행은 내용을 세로 가운데로 둔다(화면 검수 반려 2). */
    choiceRowCentered: { alignItems: 'center' },
    labelRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: t.uiSpacing.sm },
    choiceLabel: { ...type.body, fontWeight: '600', color: t.colors.textPrimary },
    recommended: { ...type.label, color: t.colors.accent },
    effect: { ...type.body, color: t.colors.textSecondary },
    actions: { marginLeft: 'auto', flexShrink: 1, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: t.uiSpacing.sm, rowGap: t.uiSpacing.xs },
    button: { maxWidth: '100%' },
    buttonLabel: { ...type.body, color: t.colors.textPrimary },
    answered: { flexBasis: 0, flexGrow: 1, flexShrink: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', columnGap: t.uiSpacing.sm, minHeight: t.hitTarget.min },
    answerText: { ...type.body, color: t.colors.textPrimary },
    meta: { ...type.meta, color: t.colors.textSecondary },
    metaLink: { ...type.meta, color: t.colors.link },
  });
}
