import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { cardDecideMode } from '../../../../packages/soul-ui/src/cards/card-decide-mode';
import { snoozeOptions } from '../../../../packages/soul-ui/src/lib/pas-report-thread-core';
import { CARD_COMPLETION_UNDO_MS } from '../../../../packages/wire-schema/src/persistent_report';
import type { ApiClient } from '../../api/client';
import type { CardDto } from '../../api/cardTypes';
import type { Session } from '../../api/types';
import { cardOperationId, useCardActions } from '../../hooks/useCardActions';
import { performCardTransition } from '../../lib/card-transition';
import { CARD_REQUEST_DONE_OPTION } from '../../lib/card-request-done';
import { captureAuthScope } from '../../lib/auth-scope';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { UndoCountdownRing } from '../persistent/UndoCountdownRing';
import { CardQuestionActions } from './CardQuestionBlock';
import type { CardQuestionView } from './card-question-viewmodel';

export type CardDecisionKind = 'done' | 'on_hold' | 'answer' | 'snooze' | 'instruction';
export type CardDecideBarHandle = { complete(): void };
export const CardDecideBar = forwardRef<CardDecideBarHandle, {
  api: ApiClient | null; card: CardDto; sessions?: readonly Pick<Session, 'status'>[]; question?: CardQuestionView | null;
  composing?: boolean; onInstruct(): void; onChoose?(answer: string): void; onAskBack?(): void; onAnswerFreely?(): void;
  onProcessed?(kind: CardDecisionKind): void;
  planAdvance?(waitForComposer?: boolean): (() => void) | null;
}>(function CardDecideBar({ api, card, sessions, question, composing, onInstruct, onChoose, onAskBack, onAnswerFreely, onProcessed, planAdvance }, ref) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const { run, pending } = useCardActions(api);
  const [recent, setRecent] = useState<{ target: 'done' | 'on_hold'; expiresAt: number } | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const decide = (target: 'done' | 'on_hold') => {
    if (!api || pending || timer.current) return;
    const advance = planAdvance?.(true);
    const scope = captureAuthScope().generation;
    setRecent({ target, expiresAt: Date.now() + CARD_COMPLETION_UNDO_MS });
    timer.current = setTimeout(() => {
      timer.current = null;
      if (mounted.current) setRecent(null);
      if (captureAuthScope().generation !== scope) return;
      void run(() => performCardTransition(api, card, target, cardOperationId())).then(ok => { if (ok) { onProcessed?.(target); advance?.(); } });
    }, CARD_COMPLETION_UNDO_MS);
  };
  useImperativeHandle(ref, () => ({ complete: () => decide('done') }));
  const undo = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; setRecent(null); };
  const snooze = (until: string | null) => {
    if (!api) return;
    const advance = until ? planAdvance?.() : null;
    setSnoozeOpen(false);
    void run(async () => {
      const latest = await api.getCard(card.id);
      return api.updateCard(card.id, { snoozedUntil: until }, latest.card.version, cardOperationId());
    }).then(ok => { if (ok) { onProcessed?.('snooze'); advance?.(); } });
  };
  const button = (label: string, press: () => void, primary = false) => <GlassButton key={label} variant={primary ? 'primary' : 'paper'} size="compact"
    disabled={!api || pending} accessibilityLabel={label} onPress={press}><Text style={{ ...t.foundation.typography.body, color: primary ? t.colors.accentText : t.colors.textPrimary }}>{label}</Text></GlassButton>;
  const snoozed = card.snoozedUntil && Date.parse(card.snoozedUntil) > Date.now();
  const snoozeButton = snoozed ? <><Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>{translate('cards:snoozedUntil', { time: new Date(card.snoozedUntil!).toLocaleString() })}</Text>{button(translate('cards:unsnooze'), () => snooze(null))}</> : button(translate('cards:snooze'), () => setSnoozeOpen(!snoozeOpen));
  const mode = cardDecideMode(card, sessions);
  return <View testID="card-decide-bar" style={{ gap: t.uiSpacing.xs }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.uiSpacing.sm }}>
      {recent ? <><Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>{translate(recent.target === 'done' ? 'persistent:completion.done' : 'persistent:completion.held')}</Text>
        <GlassButton variant="plain" size="compact" accessibilityLabel={translate('persistent:undo')} onPress={undo}>
          <UndoCountdownRing expiresAt={recent.expiresAt} durationMs={CARD_COMPLETION_UNDO_MS} /><Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('persistent:undo')}</Text>
        </GlassButton></> : !composing ? question ? <>
          <CardQuestionActions bar view={question} busy={pending} onChoose={onChoose} onDone={() => onChoose?.(CARD_REQUEST_DONE_OPTION)} onAskBack={() => onAskBack?.()} onAnswerFreely={() => onAnswerFreely?.()} />{snoozeButton}
        </> : mode === 'idle' ? button(translate('persistent:thread.instruct'), onInstruct)
          : <><View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.uiSpacing.sm, maxWidth: '100%' }}>
            {mode !== 'decide' && <Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary }}>{translate(mode === 'resume' ? 'cards:sessionResumeNeeded' : 'cards:agentWorking')}</Text>}
            {button(translate('persistent:thread.instruct'), onInstruct)}{mode === 'decide' && snoozeButton}
          </View><View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm, marginLeft: 'auto' }}>
            {button(translate('persistent:thread.hold'), () => decide('on_hold'))}{mode === 'decide' && button(translate('persistent:thread.done'), () => decide('done'), true)}
          </View></> : null}
    </View>
    {snoozeOpen ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.uiSpacing.xs }}>{snoozeOptions(new Date()).map(option => button(translate(`cards:snoozeOption.${option.id}`), () => snooze(new Date(option.at).toISOString())))}</View> : null}
  </View>;
});
