import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {Alert} from 'react-native';
import {useCardStore} from '../store/cardStore';
import type { ApiClient } from '../api/client';
import type { CardStatus } from '../../../packages/wire-schema/generated/typescript/index';
import type { CardDto, CardAssignment } from '../api/cardTypes';
import { cardDependencyStartTitle, CardExecutionSettingsRequired, CardTransitionDeclined, cardDependencyStartMessage, cardExecutionState, cardWritePending, performCardTransition, subscribeCardWrites } from '../lib/card-transition';
import { cardOperationId, useCardActions } from './useCardActions';
import { captureAuthScope } from '../lib/auth-scope';
import { translate } from '../i18n/appI18n';
import { cardErrorText } from '../lib/card-server-error';

export function useCardTransition(api: ApiClient | null, cardId: string) {
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [settingsCard,setSettingsCard]=useState<CardDto|null>(null);
  const settingsKey=useRef<string|null>(null);
  const declined=useRef(false);
  const { run } = useCardActions(api,(cause)=>{
    if(cause instanceof CardExecutionSettingsRequired)setSettingsCard(cause.card);
    else if(cause instanceof CardTransitionDeclined)return;
    else Alert.alert(translate('app-cards:error.cardChange'),cardErrorText(cause));
  });
  const [error, setError] = useState<string | null>(null);
  const pending = useSyncExternalStore(subscribeCardWrites, () => cardWritePending(cardId), () => false);
  const execution = useSyncExternalStore(subscribeCardWrites, () => cardExecutionState(cardId), () => undefined);
  // 모든 running 전환(상태 메뉴, 상세 시작 단추, 보드 드래그)이 이 한 곳을 지난다.
  const confirmStart = (card: CardDto) => new Promise<boolean>(resolve => {
    Alert.alert(cardDependencyStartTitle(), cardDependencyStartMessage(card), [
      { text: translate('cards:cancel'), style: 'cancel', onPress: () => resolve(false) },
      { text: translate('cards:startNow'), onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
  const transition = (card: CardDto, next: CardStatus, reason?: string, isActive?: () => boolean) => {
    if (!api || pending) return Promise.resolve(false);
    const scope = captureAuthScope().generation;
    setError(null);
    declined.current = false;
    return run(async () => {
      try { return await performCardTransition(api, card, next, cardOperationId(), reason, () => mounted.current && (!isActive || isActive()), confirmStart); }
      catch (cause) {
        if (cause instanceof CardTransitionDeclined) declined.current = true;
        if (!(cause instanceof CardExecutionSettingsRequired) && !(cause instanceof CardTransitionDeclined) && mounted.current && scope === captureAuthScope().generation && (!isActive || isActive())) setError(cardErrorText(cause));
        throw cause;
      }
    });
  };
  const saveSettingsAndExecute=async(value:CardAssignment)=>{
    if(!api||!settingsCard)return;
    if(!value.nodeId||!value.agentId||!value.modelPreset)throw new Error(translate('app-cards:error.chooseTarget'));
    settingsKey.current??=cardOperationId();
    const saved=await api.saveCardExecutionSettings(settingsCard.id,value,settingsCard.version,settingsKey.current);
    if(!saved.card)throw new Error(translate('app-cards:error.savedCardUnconfirmed'));
    useCardStore.getState().putCard(saved.card);
    const result=await performCardTransition(api,saved.card,'running',cardOperationId());
    if(result.card)setSettingsCard(null);
  };
  /** 직전 transition이 사용자가 시작 확인에서 취소해 끝났는가. 실패가 아니므로 결과 창을 띄우지 않는다. */
  const wasDeclined = () => declined.current;
  return { transition, wasDeclined, pending, execution, error,settingsCard,setSettingsCard:(value:CardDto|null)=>{if(!value)settingsKey.current=null;setSettingsCard(value);},saveSettingsAndExecute };
}
