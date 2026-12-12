import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { AttachmentView } from '../lib/attachment-view';
import { useTokens } from '../theme';
import { GlassButton } from './GlassSurface';

/** Metadata is resolved inside the viewer, so transient failures remain retryable. */
export function AttachmentMetadataPreview({ item, onResolved }: {
  item: AttachmentView; onResolved(key: string, view: AttachmentView): void;
}) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const [failure, setFailure] = useState<{ messageKey: string; retryable: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailure(null);
    void item.loadMetadata!().then(view => { if (active) onResolved(item.key, { ...view, key: item.key }); })
      .catch((error: unknown) => {
        if (!active) return;
        const status = (error as { status?: number } | null)?.status;
        setFailure({ retryable: status === undefined || status >= 500,
          messageKey: status === 401 ? 'app-chat:attachment.signInRequired' : status === 403 ? 'app-chat:attachment.accessDenied'
            : status === 404 ? 'ui:attachment.missing' : 'ui:attachment.fetchFailed' });
      });
    return () => { active = false; };
  }, [item, attempt, onResolved]);
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: t.spacing.sm }}>
    {failure ? <>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary, textAlign: 'center' }}>{translate(failure.messageKey)}</Text>
      {failure.retryable ? <GlassButton size="card" onPress={() => setAttempt(value => value + 1)}>
        <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('sessions:retry')}</Text>
      </GlassButton> : null}
    </> : <ActivityIndicator testID="attachment-metadata-loading" color={t.colors.accent} />}
  </View>;
}
