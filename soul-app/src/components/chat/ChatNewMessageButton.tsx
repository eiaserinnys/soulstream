import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { LiquidGlassButton } from '../LiquidGlassButton';
import { useTokens } from '../../theme';

export function ChatNewMessageButton({ onPress }: { onPress: () => void }) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  return (
    <LiquidGlassButton
      iconOnly
      size="compact"
      variant="plain"
      borderRadius={t.foundation.radius.capsule}
      style={{ backgroundColor: t.persistentSession.panel }}
      accessibilityLabel={translate('ui:chat.jumpToNewMessages')}
      onPress={onPress}
      testID="chat-new-message-button"
      surfaceTestID="chat-new-message-visual"
    >
      <Ionicons name="arrow-down-outline" size={t.iconSize.action} color={t.colors.textPrimary} />
    </LiquidGlassButton>
  );
}
