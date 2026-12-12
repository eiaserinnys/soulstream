import { useTranslation } from 'react-i18next';
import { ActivityIndicator, type ColorValue } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { LiquidGlassButton } from '../components/LiquidGlassButton';
import { useTokens } from '../theme';
import { PersistentSessionPortrait, useOptionalPersistentSessionHost, usePersistentSessionHost } from './PersistentSessionContext';
import type { TabletStackParamList } from './TabletNavigator';
import { RailCapsuleItem } from '../components/navigation/RailCapsule';
import { usePanelHeaderButtonProps } from '../components/split/TabletPaneHeader';

function ConnectedEntry({ rail, panelHeader }: { rail: boolean; panelHeader: boolean }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const headerButton = usePanelHeaderButtonProps();
  const host = usePersistentSessionHost();
  const navigation = useNavigation<NativeStackNavigationProp<TabletStackParamList>>();
  const onPress = () => void host.requestEntry(() => navigation.navigate('PersistentSession'));
  const portrait = (color?: ColorValue) => host.loading
    ? <ActivityIndicator testID="persistent-entry-loading" color={color ?? t.colors.accent} />
    : <PersistentSessionPortrait session={host.portrait} size={panelHeader ? t.iconSize.standard : t.iconSize.navigation} />;
  if (rail) return <RailCapsuleItem testID="tablet-persistent-entry" label={translate('persistent:session.open')} onPress={onPress}>
    {color => portrait(color)}
  </RailCapsuleItem>;
  return <LiquidGlassButton {...(panelHeader ? headerButton : { iconOnly: true, borderRadius: t.foundation.radius.capsule })}
    testID="tablet-persistent-entry" accessibilityLabel={translate('persistent:session.open')}
    onPress={onPress}>
    {portrait()}
  </LiquidGlassButton>;
}
export function TabletPersistentEntry({ rail = false, panelHeader = false }: { rail?: boolean; panelHeader?: boolean } = {}) {
  return useOptionalPersistentSessionHost() ? <ConnectedEntry rail={rail} panelHeader={panelHeader} /> : null;
}
