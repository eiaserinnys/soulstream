import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import * as Crypto from 'expo-crypto';
import type { ApiClient } from '../api/client';
import type { CardMutationResult } from '../api/cardTypes';
import { translate } from '../i18n/appI18n';
import { cardErrorText } from '../lib/card-server-error';
import { captureAuthScope } from '../lib/auth-scope';
import { refreshCard, useCardStore } from '../store/cardStore';
import { usePlannerStore } from '../store/plannerStore';

export const cardOperationId = () => `soul-app-card-${Crypto.randomUUID()}`;

export function useCardActions(api: ApiClient | null, onError?: (cause: unknown) => void) {
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [pending, setPending] = useState(false);
  const run = useCallback(async (mutation: () => Promise<CardMutationResult>, onAccepted?: () => void): Promise<boolean> => {
    if (!api || lock.current) return false;
    lock.current = true;
    onAccepted?.();
    setPending(true);
    const scope = captureAuthScope().generation;
    try {
      const result = await mutation();
      if (captureAuthScope().generation !== scope) return false;
      usePlannerStore.getState().invalidate('folder');
      if (result.card) {
        useCardStore.getState().putCard(result.card);
        const pendingExecution = 'execution' in result && (result.execution as {state:string}).state === 'pending';
        if (!pendingExecution && useCardStore.getState().details[result.card.id]) {
          void refreshCard(api, result.card.id)
            .catch((cause) => console.warn('Failed to refetch the card after saving a change', cause));
        }
      }
      return true;
    } catch (cause) {
      if (mounted.current && captureAuthScope().generation === scope) {
        if (onError) onError(cause);
        else Alert.alert(translate('app-cards:error.cardChange'), cardErrorText(cause));
      }
      return false;
    } finally {
      lock.current = false;
      if (mounted.current) setPending(false);
    }
  }, [api, onError]);
  return { run, pending };
}
