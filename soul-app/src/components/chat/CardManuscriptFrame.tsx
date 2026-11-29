import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useTokens } from '../../theme';
import { PERSISTENT_SESSION_FRAME } from '../persistent/persistentSessionFrame';

export function CardManuscriptFrame({ children }: { children: ReactNode }) {
  const t = useTokens();
  return <View testID="card-manuscript-frame" style={{ flex: 1, alignSelf: 'center', width: '100%',
    maxWidth: PERSISTENT_SESSION_FRAME.landscape.conversation + t.foundation.pageInset * 2,
    paddingHorizontal: t.foundation.pageInset }}>{children}</View>;
}
