import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';

export function CardProgressError({ onRetry }: { onRetry(): void }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  return <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.uiSpacing.sm }}>
    <Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary, flexShrink: 1 }}>{translate('cards:progressError')}</Text>
    <GlassButton size="compact" variant="paper" accessibilityLabel={translate('cards:progressRetry')} onPress={onRetry}>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('cards:retry')}</Text>
    </GlassButton>
  </View>;
}
