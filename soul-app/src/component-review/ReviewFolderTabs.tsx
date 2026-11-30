import { DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { PersistentSessionProvider } from '../navigation/PersistentSessionContext';
import { TabNavigator } from '../navigation/TabNavigator';
import { useTokens } from '../theme';

/** Actual phone entry tree, also shown wide to compare the picker control. */
export function ReviewFolderTabs() {
  const t = useTokens();
  return <NavigationContainer theme={{ ...DefaultTheme, dark: t.mode === 'dark',
    colors: { primary: t.colors.accent, background: t.colors.background, card: t.colors.surface,
      text: t.colors.textPrimary, border: t.colors.border, notification: t.colors.error } }}>
    <PersistentSessionProvider><TabNavigator /></PersistentSessionProvider>
  </NavigationContainer>;
}
