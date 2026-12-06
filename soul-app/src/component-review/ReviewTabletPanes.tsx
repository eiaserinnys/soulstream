import { useEffect } from 'react';
import { View } from 'react-native';
import { TwoPaneWithDrawer } from '../components/split/TwoPaneWithDrawer';
import { useUIStore } from '../store/uiStore';
import { useTokens } from '../theme';

export function ReviewTabletPanes() {
  const t = useTokens();
  useEffect(() => {
    useUIStore.setState({ activeSection: { kind: 'project', folderId: 'public-project', projectPageId: 'public-page' }, mainPaneViews: {} });
    const overlay = new URLSearchParams(window.location.search).get('overlay');
    if (overlay === 'empty') useUIStore.setState({ folderOverlayVisible: true, selectedFolderPageId: null, selectedCardId: null, activeSessionId: null });
    else if (overlay === 'card-with-chat') useUIStore.getState().openCardOverlay('public-todo', 'public-idle');
    else if (overlay === 'session') useUIStore.getState().openSessionOverlay('public-idle');
    else if (overlay !== 'none') useUIStore.getState().openFolderOverlay('public-page', 'public-idle');
    return () => useUIStore.getState().closeFolderOverlay();
  }, []);
  return <View testID="tablet-panes-review" style={{ flex: 1, backgroundColor: t.colors.background }}><TwoPaneWithDrawer /></View>;
}
