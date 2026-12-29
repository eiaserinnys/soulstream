import { detachPrompt, detachCopy, submitDetach, type DetachPrompt } from '../../../../packages/soul-ui/src/cards/detach-agents';
import { refreshCard, useCardStore } from '../../store/cardStore';
import {CardTransitionSettings} from './CardTransitionSettings';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { FrameLoading } from '../FrameLoading';
import type { ApiClient } from '../../api/client';
import type { CardStatus } from '../../../../packages/wire-schema/generated/typescript/index';
import type { CardDetail, CardDto } from '../../api/cardTypes';
import { captureAuthScope } from '../../lib/auth-scope';
import { manualStatusColumns } from '../../lib/card-board-layout';
import { cardTransitionProblem } from '../../lib/card-transition';
import { cardOperationId, useCardActions } from '../../hooks/useCardActions';
import { useCardTransition } from '../../hooks/useCardTransition';
import { useTokens } from '../../theme';
import { CARD_COLOR_KEYS, type CardColor } from '../../../../packages/wire-schema/src/card_colors';
import { cardErrorText } from '../../lib/card-server-error';
import { AppModalSurface } from '../AppModalSurface';
import { GlassButton } from '../GlassSurface';
import { cardStyles } from './Card.styles';
import { GroupedGlassRow, GroupedGlassSheet } from './GroupedGlassSheet';
import Ionicons from '@expo/vector-icons/Ionicons';

export function CardStatusMenu({ api, card, onClose, entry = 'status', visible = true, showDetach = false, requestedStatus, onBack, onDismiss }: {
  api: ApiClient | null; card: CardDto; onClose(): void;
  entry?: 'status' | 'color'; visible?: boolean; showDetach?: boolean; requestedStatus?: CardStatus;
  onBack?(): void; onDismiss?(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = cardStyles(t);
  const [detail, setDetail] = useState<CardDetail | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [colorSelection, setColorSelection] = useState(entry === 'color');
  const [showTransitionResult, setShowTransitionResult] = useState(false);
  const [viewHeight, setViewHeight] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const scroll = useRef<ScrollView>(null);
  const overflow = viewHeight > 0 && contentHeight > viewHeight;
  const active = useRef(true);
  const handledStatus = useRef<CardStatus | null>(null);
  const previousEntry = useRef(entry);
  useEffect(() => { if (visible && overflow) scroll.current?.flashScrollIndicators(); }, [visible, overflow]);
  const action=useCardTransition(api,card.id);
  const { transition, pending, error }=action;
  const colorAction = useCardActions(api, cause => setReadError(cardErrorText(cause)));
  const mutationPending = pending || colorAction.pending;
  const read = async () => {
    if (!api) return;
    const scope = captureAuthScope().generation;
    setReadError(null);
    try { const next = await api.getCard(card.id); if (active.current && scope === captureAuthScope().generation) setDetail(next); }
    catch (cause) {
      if (active.current && scope === captureAuthScope().generation) {
        setReadError(cardErrorText(cause));
        if (requestedStatus) setShowTransitionResult(true);
      }
    }
  };
  useEffect(() => {
    if (previousEntry.current !== entry) {
      previousEntry.current = entry;
      setColorSelection(entry === 'color');
    }
  }, [entry]);
  useEffect(() => {
    active.current = true;
    if (visible || requestedStatus) void read();
    return () => { active.current = false; };
  }, [api, card.id, visible, requestedStatus]);
  const close = () => { active.current = false; onClose(); };
  const move = async (next: CardStatus) => {
    if (!detail || !active.current) return;
    if (cardTransitionProblem(detail, next)) {
      setShowTransitionResult(true);
      return;
    }
    const ok = await transition(detail.card, next, undefined, () => active.current);
    if (ok && active.current) close();
    else if (active.current) {
      // 시작 확인에서 취소했다면 보여 줄 결과가 없다. 보이는 메뉴는 그대로 남고, 길게 누르기 메뉴처럼 숨은 채 떠 있던 메뉴는 닫는다(빈 결과 창이 뜨지 않게).
      if (action.wasDeclined()) { if (!visible) close(); }
      else setShowTransitionResult(true);
    }
  };
  useEffect(() => {
    if (!requestedStatus || !detail || handledStatus.current === requestedStatus) return;
    handledStatus.current = requestedStatus;
    void move(requestedStatus);
  }, [requestedStatus, detail]);
  const chooseColor = async (color: CardColor) => {
    if (!detail || !api || !active.current) return;
    if ((detail.card.color ?? 'yellow') === color) { close(); return; }
    setReadError(null);
    const ok = await colorAction.run(() => api.updateCard(card.id, { color }, detail.card.version, cardOperationId()));
    if (ok && active.current) close();
  };
  const [prompt, setPrompt] = useState<DetachPrompt | null>(null);
  const [working, setWorking] = useState(false);
  const writing = useRef(false);
  const cancel = useRef<View>(null);
  const detach = showDetach && detail && detachPrompt(detail);
  const copy = prompt && detachCopy(prompt);
  useEffect(() => {
    if (prompt) cancel.current?.focus?.();
  }, [prompt]);
  const submit = async () => {
    if (!prompt || !api || writing.current) return;
    const scope = captureAuthScope().generation;
    const current = () => active.current && captureAuthScope().generation === scope;
    writing.current = true;
    setWorking(true);
    try {
      const next = await submitDetach(prompt, async () => {
        if (!current()) throw new Error('Card closed');
        const latest = await refreshCard(api, card.id);
        if (current()) setDetail(latest);
        return latest;
      }, async () => {
        if (!current()) throw new Error('Card closed');
        const result = await api.detachCardAgents(card.id);
        if (current()) useCardStore.getState().putMutationCard(result.card);
        return result;
      });
      if (current()) {
        if (!next) close();
        else setPrompt(next);
      }
    } finally {
      writing.current = false;
      setWorking(false);
    }
  };
  const currentColor = detail?.card.color ?? 'yellow';
  const startNotice = action.execution && action.execution.phase !== 'pending' ? action.execution : null;
  const visibleError = readError ?? (error === startNotice?.message ? null : error);
  return <><CardTransitionSettings api={api} action={action} onExecuted={close}/><AppModalSurface visible={(visible || showTransitionResult) && !action.settingsCard}
    modalId="modal_card_assignment" variant="compact" onRequestClose={() => { if (!writing.current) close(); }} onDismiss={onDismiss}>
    <ScrollView ref={scroll} testID="card-status-menu" contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator
      onLayout={event => setViewHeight(event.nativeEvent.layout.height)} onContentSizeChange={(_, height) => setContentHeight(height)}>
      {copy ? <>
        <Text style={styles.heading}>{translate('cards:' + copy.title)}</Text>
        <Text style={styles.body} accessibilityLiveRegion="polite">{translate('cards:' + copy.body, {count: copy.count})}</Text>
        <GlassButton buttonRef={cancel} disabled={working} onPress={close} accessibilityLabel={translate('cards:' + copy.cancel)}>
          <Text style={styles.body}>{translate('cards:' + copy.cancel)}</Text>
        </GlassButton>
        <GlassButton variant="primary" busy={working} onPress={() => void submit()} accessibilityLabel={translate('cards:' + copy.action)}>
          {({contentColor}) => <Text style={[styles.body, {color: contentColor}]}>{translate('cards:' + copy.action)}</Text>}
        </GlassButton>
      </> : <>
      <Text style={styles.heading} numberOfLines={2}>{`${card.title} (${translate(colorSelection ? 'app-cards:statusMenu.colorHeading' : 'app-cards:statusMenu.moveHeading')})`}</Text>
      {!detail && !readError ? <FrameLoading testID="card-status-loading" inline accessibilityLabel={translate('ui:common.loading')} /> : null}
      {startNotice ? <><Text accessibilityRole={startNotice.phase === 'error' ? 'alert' : undefined} style={styles.error}>{startNotice.phase === 'delayed' ? translate('cards:executionDelayed') : startNotice.message}</Text><GlassButton busy={pending} onPress={() => { void move('running'); }}><Text style={styles.body}>{translate(startNotice.phase === 'delayed' ? 'cards:checkAgain' : 'cards:retry')}</Text></GlassButton></> : null}
      {visibleError ? <Text accessibilityRole="alert" style={styles.error}>{visibleError}</Text> : null}
      {readError || error ? <GlassButton accessibilityLabel={translate('app-cards:statusMenu.reloadCard')} onPress={() => { void read(); }}><Text style={styles.body}>{translate('app-cards:statusMenu.reload')}</Text></GlassButton> : null}
      {colorSelection ? <>
        {colorAction.pending ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs }}>
          <ActivityIndicator color={t.colors.accent} /><Text style={styles.body}>{translate('app-cards:statusMenu.savingColor')}</Text>
        </View> : null}
        {detail ? <GroupedGlassSheet testID="card-color-selection">
          {CARD_COLOR_KEYS.map(color => <GroupedGlassRow key={color} compact testID={`card-color-option-${color}`}
            accessibilityLabel={translate(`cards:color.${color}`)} selected={color === currentColor} disabled={mutationPending}
            style={{ paddingHorizontal: t.cardLayout.padding, gap: t.uiSpacing.xs, flexDirection: 'row', alignItems: 'center' }}
            onPress={() => { void chooseColor(color); }}>
            <Text style={[styles.body, { flex: 1 }]}>{translate(`cards:color.${color}`)}</Text>
            {color === currentColor ? <Ionicons name="checkmark" size={t.iconSize.standard} color={t.colors.accent} /> : null}
          </GroupedGlassRow>)}
        </GroupedGlassSheet> : null}
        <GlassButton testID="card-color-back" accessibilityLabel={translate('app-cards:statusMenu.colorBack')} busy={colorAction.pending}
          onPress={() => {
            setReadError(null);
            if (entry === 'color') { onBack ? onBack() : onClose(); }
            else setColorSelection(false);
          }}><Text style={styles.body}>{translate('cards:back')}</Text></GlassButton>
      </> : <>
        {detail ? <GlassButton accessibilityLabel={translate('cards:cardColor', { color: translate(`cards:color.${currentColor}`) })} busy={mutationPending}
          onPress={() => setColorSelection(true)}><Text style={styles.body}>{translate('cards:cardColor', { color: translate(`cards:color.${currentColor}`) })}</Text></GlassButton> : null}
        {detail ? manualStatusColumns().map(([next, label]) => {
          const problem = cardTransitionProblem(detail, next);
          return <View key={next} style={{ gap: t.uiSpacing.xs }}>
            <GlassButton accessibilityLabel={translate('app-cards:statusMenu.moveTo', { status: label })} disabled={!!problem} busy={mutationPending} onPress={() => { void move(next); }}>
              <Text style={styles.body}>{label}</Text>
            </GlassButton>
          </View>;
        }) : null}
        {detach ? <GlassButton busy={mutationPending} accessibilityLabel={translate('app-cards:detachMenu')}
          onPress={() => setPrompt(detach)}><Text style={styles.body}>{translate('app-cards:detachMenu')}</Text></GlassButton> : null}
        <GlassButton accessibilityLabel={translate('app-cards:statusMenu.close')} onPress={close}><Text style={styles.body}>{translate('persistent:close')}</Text></GlassButton>
      </>}
      </>}
    </ScrollView>
  </AppModalSurface></>;
}
