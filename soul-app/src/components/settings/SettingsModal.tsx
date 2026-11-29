import { useCallback, useRef } from 'react';
import { SettingsScreen } from '../../screens/SettingsScreen';
import { AppModalSurface } from '../AppModalSurface';
import { useDuoSideBand } from '../../navigation/duoSideBand';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DuoRailOverride } from '../navigation/DuoRailOverride';
import type { SettingsCategory } from './settingsCategories';
import type { SettingsPersistentDestination } from './SettingsWorkspaceContext';
export function SettingsModal({ visible, onClose, category, initialPersistentDestination }: {
  visible: boolean;
  onClose(): void;
  category?: SettingsCategory;
  initialPersistentDestination?: SettingsPersistentDestination;
}) {
  const request = useRef(onClose);
  const duo = useDuoSideBand();
  const insets = useSafeAreaInsets();
  const registerCloseRequest = useCallback((close: () => void) => { request.current = close; }, []);
  return <AppModalSurface visible={visible} variant="expanded" modalId="modal_settings" animationType="fade" presentationStyle="pageSheet" bottomInsetOwner="content" topInsetOwner="content" sideBand={duo && visible ? <DuoRailOverride /> : undefined} sideBandWidth={duo ? insets.right : 0} onRequestClose={() => request.current()} surfaceTestID="settings-modal" safeAreaTestID="settings-modal-safe-area">
    {visible ? <SettingsScreen flattened bottomSafeAreaOwner="columns" topSafeAreaOwner="columns" category={category} initialPersistentDestination={initialPersistentDestination} onClose={onClose} registerCloseRequest={registerCloseRequest}/> : null}
  </AppModalSurface>;
}
