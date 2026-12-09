import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTokens } from '../../../theme';
import { GlassButton } from '../../GlassSurface';

/** 기록 머리 끝의 새로 고침 아이콘 단추. 읽는 동안은 진행 표시가 돈다. */
export function RefreshButton({ testID, busy, onPress }: { testID: string; busy: boolean; onPress(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  return <View><GlassButton testID={testID} iconOnly size="compact" borderRadius={t.foundation.radius.capsule} busy={busy}
    accessibilityLabel={translate('webhooks:common.refresh')} onPress={busy ? () => undefined : onPress}>
    <Ionicons name="refresh-outline" size={t.iconSize.compact} color={t.colors.textSecondary} />
  </GlassButton></View>;
}
