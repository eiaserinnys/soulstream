import { Text, View } from 'react-native';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';

export function CardProgressError({ onRetry }: { onRetry(): void }) {
  const t = useTokens();
  return <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.uiSpacing.sm }}>
    <Text style={{ ...t.foundation.typography.body, color: t.colors.textSecondary, flexShrink: 1 }}>경과를 불러오지 못했습니다.</Text>
    <GlassButton size="compact" variant="paper" accessibilityLabel="경과 다시 시도" onPress={onRetry}>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>다시 시도</Text>
    </GlassButton>
  </View>;
}
