import { View } from 'react-native';
import { useTokens } from '../../theme';
import { STATUS_DOT_SIZE } from '../chat/StatusDot';

export function CardUnreadDot({ testID }: { testID?: string }) {
  const t = useTokens();
  return <View testID={testID} pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0,
    width: STATUS_DOT_SIZE, height: STATUS_DOT_SIZE, borderRadius: t.foundation.radius.capsule, backgroundColor: t.colors.error }} />;
}
