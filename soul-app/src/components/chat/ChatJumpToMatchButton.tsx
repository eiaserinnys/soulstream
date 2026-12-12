import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';
import { LiquidGlassButton } from '../LiquidGlassButton';
import { useTokens } from '../../theme';

export function ChatJumpToMatchButton({ onPress }: { onPress: () => void }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  return (
    <LiquidGlassButton
      iconOnly
      size="compact"
      variant="plain"
      borderRadius={t.foundation.radius.capsule}
      style={{ width: 'auto', paddingHorizontal: t.spacing.md, backgroundColor: t.persistentSession.panel }}
      accessibilityLabel={translate('app-chat:searchArrival.jumpToMatch')}
      onPress={onPress}
      testID="search-jump-to-match"
      surfaceTestID="search-jump-to-match-visual"
    >
      <Text style={{
        color: t.colors.textPrimary,
        fontSize: t.chatFontSize.body,
        lineHeight: t.chatFontSize.body * t.lineHeightRatio,
        fontWeight: '600',
      }}>
        {translate('app-chat:searchArrival.jumpToMatch')}
      </Text>
    </LiquidGlassButton>
  );
}
