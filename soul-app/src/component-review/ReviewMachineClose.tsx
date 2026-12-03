import { useMemo } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ApiClient } from '../api/client';
import type { CardDetail } from '../api/cardTypes';
import { useTokens } from '../theme';
import { ContentLinkProvider } from '../navigation/ContentLinkProvider';
import { ChatUiControllerProvider } from '../components/chat-ui/ChatUiControllerProvider';
import { CardDetailContent } from '../components/planner/CardDetailSheet';
import { CardCreateSheet } from '../components/planner/CardCreateSheet';
import { machineCloseCards, machineCloseItemCards, machineCloseQuestion } from './machine-close-fixtures';

const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
const scene = params.get('scene') ?? 'deck';
const state = params.get('state') ?? 'normal';

function createMachineCloseApi(): ApiClient {
  const api: Pick<ApiClient, 'listCards' | 'getCard' | 'getCardProgress' | 'intervene' | 'getSessionsByIds'> = {
    listCards: async () => ({ cards: machineCloseCards }),
    getCard: async id => {
      const card = machineCloseCards.find(item => item.id === id);
      if (!card || params.get('fail') === '1') throw new Error('공개 예시: 카드를 불러오지 못했습니다.');
      const detail: CardDetail = { card, reports: [], questions: card.id === 'c2044' ? [{ id: 'q2044', cardId: 'c2044', sessionId: 'preview-agent',
        text: machineCloseQuestion.context, options: machineCloseQuestion.options, answer: null, askedAt: machineCloseQuestion.updated_at }] : [], sessions: [], nowHistory: [], comments: [] };
      return detail;
    },
    getCardProgress: async id => ({ cardId: id, sessionIds: [], bundles: [] }),
    intervene: async () => ({ delivered: true, outcome: 'delivered' as const }),
    getSessionsByIds: async () => [],
  };
  return api as unknown as ApiClient;
}

export function ReviewMachineClose() {
  const t = useTokens();
  const api = useMemo(createMachineCloseApi, []);
  const insets = useSafeAreaInsets();
  return <ContentLinkProvider><ChatUiControllerProvider sessionId="review-machine-close" appendGeneratedText={() => ({ ok: true })}>
    {scene === 'create' ? <View style={{ flex: 1, backgroundColor: t.colors.background }}><CardCreateSheet api={null} onClose={() => {}} /></View>
      : scene === 'items' ? <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: t.colors.background }}>
        <CardDetailContent visible api={api} cardId={machineCloseItemCards[state] ?? machineCloseItemCards.mixed!} onClose={() => {}} />
      </View>
        : null}
  </ChatUiControllerProvider></ContentLinkProvider>;
}
