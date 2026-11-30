import { useCallback, useRef, useState } from 'react';
import { Alert } from 'react-native';
import type { ApiClient } from '../api/client';
import type { CardComment } from '../api/cardTypes';
import { translate } from '../i18n/appI18n';
import { cardErrorText } from '../lib/card-server-error';
import { captureAuthScope } from '../lib/auth-scope';
import { refreshCard, useCardStore } from '../store/cardStore';
import { usePlannerStore } from '../store/plannerStore';
import { cardOperationId } from './useCardActions';

export function useCardComments(api: ApiClient | null, cardId: string) {
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const send = useCallback(async (body: string, onAccepted?: () => void, target?: { itemId?: number; questionId?: string }) => {
    if (!api || lock.current) return false;
    const scope = captureAuthScope().generation;
    const id = cardOperationId();
    const fields = {
      ...(target?.itemId !== undefined ? { itemId: target.itemId } : {}),
      ...(target?.questionId ? { questionId: target.questionId } : {}),
    };
    const comment: CardComment = { id, cardId, authorKind: 'user', authorId: null, sessionId: null, kind: 'comment',
      ...fields, body, createdAt: new Date().toISOString() };
    const replace = (saved?: CardComment) => {
      if (scope !== captureAuthScope().generation) return;
      const current = useCardStore.getState().details[cardId];
      if (current) useCardStore.getState().putDetail({ ...current, comments: [...(current.comments ?? []).filter((item) => item.id !== id && item.id !== saved?.id), ...(saved ? [saved] : [])] });
    };
    lock.current = true;
    onAccepted?.();
    setPending(true); replace(comment);
    try {
      replace(await api.addCardComment(cardId, { body, ...fields, idempotencyKey: id }));
      // 사용자가 직접 남긴 변경은 목록에 바로 보이도록 즉시 무효화한다.
      usePlannerStore.getState().invalidate('folder');
      if (target?.itemId !== undefined) {
        try { await refreshCard(api, cardId); }
        catch (cause) { console.warn('Failed to refetch the card after saving an item comment', cause); }
      }
      return true;
    }
    catch (cause) { replace(); Alert.alert(translate('app-cards:error.commentSave'), cardErrorText(cause)); return false; }
    finally { lock.current = false; setPending(false); }
  }, [api, cardId]);
  return { send, pending };
}
