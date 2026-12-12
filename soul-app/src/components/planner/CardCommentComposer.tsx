import React, { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';
import type { ApiClient } from '../../api/client';
import type { CardCheckItem, CardMutationResult, CardQuestion } from '../../api/cardTypes';
import { cardItemTargetText } from '../../lib/card-check-item-summary';
import { cardOperationId } from '../../hooks/useCardActions';
import { useChatAttachments } from '../../hooks/useChatAttachments';
import { usePersistentDraft } from '../../hooks/usePersistentDraft';
import { useSettingsStore } from '../../store/settingsStore';
import { useTokens } from '../../theme';
import { AttachmentChips } from '../chat/AttachmentChips';
import { ChatComposer } from '../chat/ChatComposer';
import { makeStyles as makeChatStyles } from '../chat/ChatBody.styles';
import { buildAttachmentUri } from '../events/UserMessage';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { cardQuestionTargetText, consumeCardQuestionFocus, type CardQuestionTarget } from './CardQuestionBlock';

export interface CardCommentComposerHandle { chooseAnswer(answer: string): void; focus(): void }
interface Props {
  api: ApiClient | null;
  cardId: string;
  sessionId?: string | null;
  nodeId?: string | null;
  question?: CardQuestion;
  showAnswerTarget?: boolean;
  cardLoaded: boolean;
  locked: boolean;
  sending: boolean;
  onBusyChange(busy: boolean): void;
  sendComment(body: string, onAccepted?: () => void, target?: { itemId?: number; questionId?: string }): Promise<boolean>;
  runMutation(mutation: () => Promise<CardMutationResult>, onAccepted?: () => void): Promise<boolean>;
  embedded?: boolean;
  placeholder?: string;
  targetItem?: Pick<CardCheckItem, 'id' | 'title'> | null;
  onReleaseTarget?(): void;
  onTargetSent?(): void;
  onSent?(): void;
  onInputFocusChange?(focused: boolean): void;
  /** 질문 장의 되묻기와 덧붙이기 대상. 고칠 점 대상과 같은 줄에 선다. */
  questionTarget?: CardQuestionTarget | null;
  onReleaseQuestionTarget?(): void;
  focusRequest?: number;
  /** 질문 대상과 초점 요청을 보관한 key. 초점 요청은 여기서 한 번 소비한다(계약 3절 15번). */
  questionTargetKey?: string;
}

export const CardCommentComposer = memo(forwardRef<CardCommentComposerHandle, Props>(function CardCommentComposer({
  api, cardId, sessionId, nodeId, question, showAnswerTarget, cardLoaded, locked, sending, onBusyChange, sendComment, runMutation,
  embedded = false, placeholder: placeholderText, targetItem, onReleaseTarget, onTargetSent, onSent, onInputFocusChange,
  questionTarget, onReleaseQuestionTarget, focusRequest = 0, questionTargetKey,
}, ref) {
  const { t: translate } = useTranslation();
  const placeholder = placeholderText ?? translate('cards:comment');
  const answering = !targetItem && Boolean(questionTarget || question);
  const t = useTokens();
  const chatStyles = useMemo(() => makeChatStyles(t), [t]);
  const composerStyles = useMemo(() => makeComposerStyles(t), [t]);
  const draft = usePersistentDraft('card-comment', [cardId], '');
  const { value: text, setValue: setText } = draft;
  const inputRef = useRef<TextInput | null>(null);
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const mapUploadedPath = React.useCallback((path: string, uploadNode: string) => buildAttachmentUri(serverUrl, uploadNode, path)!, [serverUrl]);
  const attachments = useChatAttachments({ api, sessionId: sessionId ?? undefined, nodeId: nodeId ?? undefined,
    disabled: sending, mapUploadedPath });
  const busy = attachments.uploading || !draft.ready;
  const disabled = locked || busy;
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  useImperativeHandle(ref, () => ({ chooseAnswer: setText, focus: () => inputRef.current?.focus() }), [setText]);
  // 한 번 따른 초점 요청은 사라진다. 다시 마운트한 입력창은 아직 따르지 않은 요청만 따른다.
  useEffect(() => {
    if (focusRequest <= 0 || !questionTargetKey) return;
    if (consumeCardQuestionFocus(questionTargetKey)) inputRef.current?.focus();
  }, [focusRequest, questionTargetKey]);

  const pickAttachment = () => {
    if (!cardLoaded) return;
    if (sessionId && nodeId) attachments.pickAttachment();
    else Alert.alert(translate('app-cards:composer.comingSoonTitle'), translate('app-cards:composer.comingSoonBody'));
  };
  const send = async () => {
    if (!api || !cardLoaded || !text.trim() || disabled) return;
    const submittedText = text;
    const submittedAttachments = attachments.attachments;
    const body = [text.trim(), ...submittedAttachments.map(item => `${/\.(png|jpe?g|gif|webp|heic)$/i.test(item.name) ? '!' : ''}[${item.name}](${item.path})`)].join('\n\n');
    let accepted = false;
    const onAccepted = () => {
      accepted = true;
      draft.clear();
      attachments.clearAttachments();
    };
    const ok = targetItem
      ? await sendComment(body, onAccepted, { itemId: targetItem.id })
      : questionTarget
        ? await sendComment(body, onAccepted, { questionId: questionTarget.questionId })
        : question
          ? await runMutation(() => api.answerCardQuestion(cardId, question.id,
            { mode: 'text', answer: body, idempotencyKey: cardOperationId() }), onAccepted)
          : await sendComment(body, onAccepted);
    if (ok) {
      if (targetItem) onTargetSent?.();
      else if (questionTarget) onReleaseQuestionTarget?.();
      onSent?.();
    }
    if (!ok && accepted) {
      setText(current => current && current !== submittedText ? `${submittedText}\n\n${current}` : submittedText);
      attachments.restoreAttachments(submittedAttachments);
    }
  };

  return <View testID="card-comment-composer" style={embedded ? composerStyles.embedded : undefined}>
    {targetItem ? <CardComposerNotice testID="card-comment-target" text={cardItemTargetText(targetItem.id, targetItem.title)} onRelease={onReleaseTarget} />
      : questionTarget ? <CardComposerNotice testID="card-question-target" text={cardQuestionTargetText(questionTarget)} onRelease={onReleaseQuestionTarget} />
        : showAnswerTarget && question ? <CardComposerNotice testID="card-answer-target" text={translate('cards:answerTarget', { title: question.title?.trim() || question.text })} /> : null}
    <AttachmentChips attachments={attachments.attachments} onRemove={attachments.removeAttachment} disabled={disabled}
      styles={chatStyles} textSecondaryColor={t.colors.textSecondary} textMutedColor={t.colors.textMuted} />
    <ChatComposer input={text} onChangeInput={setText} placeholder={placeholder} inputAccessibilityLabel={placeholder} sendAccessibilityLabel={translate(answering ? 'app-cards:composer.sendAnswer' : 'app-cards:composer.sendComment')}
      onPickAttachment={pickAttachment} onSend={() => { void send(); }} uploading={attachments.uploading} sending={sending}
      disabled={disabled || !api} sendDisabled={!cardLoaded} voiceControls={null} embedded={embedded}
      onInputFocusChange={onInputFocusChange}
      onInputRef={(input) => { inputRef.current = input; }} />
  </View>;
}));

/** 입력창이 무엇을 쓰는지 알리는 줄과 「해제」. 고칠 점 대상, 되묻기, 보고 창의 지시 적기와 다르게 답하기가 같은 모양을 쓴다. */
/** 대상이 있는 알림줄(항목, 되묻기)은 「대상 해제」, 대상 없이 입력창 이름만 알리는 줄은 「해제」(웹판과 같다). */
export function CardComposerNotice({ testID, text, onRelease, releaseLabel }: { testID: string; text: string; onRelease?(): void; releaseLabel?: string }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const composerStyles = useMemo(() => makeComposerStyles(t), [t]);
  return <View testID={testID} style={[composerStyles.target, { backgroundColor: t.colors.warningBg, borderColor: t.colors.warning }]}>
    <Text style={composerStyles.targetText} numberOfLines={1}>{text}</Text>
    {onRelease ? <CompactTouchTarget accessibilityRole="button" accessibilityLabel={releaseLabel ?? translate('app-cards:composer.releaseTarget')} onPress={onRelease}>
      <Text style={composerStyles.releaseText}>{translate('cards:clear')}</Text>
    </CompactTouchTarget> : null}
  </View>;
}

function makeComposerStyles(t: ReturnType<typeof useTokens>) {
  return StyleSheet.create({
  embedded: { gap: t.uiSpacing.xs },
  target: {
    minHeight: t.hitTarget.min,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: t.radius.floor,
    paddingLeft: t.uiSpacing.sm,
    paddingRight: t.uiSpacing.xxs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.uiSpacing.sm,
  },
  targetText: { flex: 1, minWidth: 0, ...t.foundation.typography.meta, color: t.colors.warningText },
  releaseText: { ...t.foundation.typography.meta, color: t.colors.warningText },
});
}
