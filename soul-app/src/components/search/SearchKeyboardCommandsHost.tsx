import React from 'react';
import {
  SearchCommandsView,
  type SearchCommandEvent,
} from '../../../modules/soul-app-search-commands/src';
import {
  applySearchKeyboardCommand,
  searchResultKeysEnabled,
} from '../../store/searchKeyboardCommands';
import { useSearchStore } from '../../store/searchStore';
import { useUIStore } from '../../store/uiStore';

export function SearchKeyboardCommandsHost({
  children,
}: {
  children: React.ReactNode;
}) {
  const tabletActive = useSearchStore((state) => state.tabletActive);
  const filterModalOpen = useSearchStore((state) => state.filterModalOpen);
  const searchInputFocused = useSearchStore((state) => state.searchInputFocused);
  const conversationOpen = useSearchStore((state) => state.conversation !== null);
  const overlayVisible = useUIStore(
    (state) => state.folderOverlayVisible || state.settingsVisible || state.selectedCardId !== null,
  );
  const resultKeysEnabled = searchResultKeysEnabled({
    tabletActive,
    filterModalOpen,
    searchInputFocused,
    conversationOpen,
    overlayVisible,
  });
  return (
    <SearchCommandsView
      resultKeysEnabled={resultKeysEnabled}
      onCommand={(event: SearchCommandEvent) =>
        applySearchKeyboardCommand(event)
      }
    >
      {children}
    </SearchCommandsView>
  );
}
