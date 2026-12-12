import { translate } from '../../i18n/appI18n';
import { useDisplayPreferenceActions } from '../settings/useDisplayPreferenceActions';
import { showAppContextMenu } from '../menus/AppContextMenu';
import { useOptionalPersistentSessionHost, usePersistentSessionScene } from '../../navigation/PersistentSessionContext';
import { useTokens } from '../../theme';

export function usePasContextMenu(includeSwitch = true) {
  const host = useOptionalPersistentSessionHost();
  const session = usePersistentSessionScene(state => state.session);
  const hasMultiplePas = usePersistentSessionScene(state => state.sessions.length > 1);
  const setSettingsOpen = usePersistentSessionScene(state => state.setSettingsOpen);
  const { handleAppearanceChange } = useDisplayPreferenceActions();
  const t = useTokens();
  const items = () => [
    { key: 'appearance', label: translate('app-shell:persistentSessionScreen.switchAppearance'), onSelect: () => handleAppearanceChange(t.mode === 'light' ? 'dark' : 'light') },
    { key: 'settings', label: translate('app-shell:persistentSessionScreen.persistentSessionSettings'), onSelect: () => setSettingsOpen(true) },
    ...(includeSwitch && hasMultiplePas && host ? [{ key: 'switch', label: translate('app-shell:persistentSessionScreen.chooseAPersistentSession'), onSelect: () => { void host.requestEntry(() => {}, false, true); } }] : []),
  ];
  const title = session?.agent_name ?? undefined;
  return { items, title, show: () => showAppContextMenu(items(), title) };
}
