import { useUIStore } from './uiStore';
import { useSearchStore } from './searchStore';

export interface SearchKeyboardCommand {
  input: string;
  command: boolean;
}

/** 결과 키(위아래, Enter, Esc)를 받아도 되는 상태. ⌘K·⌘F는 언제나 듣는다. */
export function searchResultKeysEnabled(input: {
  tabletActive: boolean;
  filterModalOpen: boolean;
  searchInputFocused: boolean;
  conversationOpen: boolean;
  overlayVisible: boolean;
}): boolean {
  return input.tabletActive
    && !input.filterModalOpen
    && !input.overlayVisible
    && !(input.conversationOpen && !input.searchInputFocused);
}

export function applySearchKeyboardCommand(
  event: SearchKeyboardCommand,
): void {
  const store = useSearchStore.getState();
  const input = event.input.toLowerCase();
  if (event.command && (input === 'k' || input === 'f')) {
    store.requestSearchFocus();
    return;
  }
  const overlays = useUIStore.getState();
  if (!searchResultKeysEnabled({
    tabletActive: store.tabletActive,
    filterModalOpen: store.filterModalOpen,
    searchInputFocused: store.searchInputFocused,
    conversationOpen: store.conversation !== null,
    overlayVisible: overlays.folderOverlayVisible || overlays.settingsVisible,
  })) {
    return;
  }
  if (event.input === 'ArrowDown' || event.input === 'ArrowUp') {
    const sessionIds = store.resultSessionIds;
    if (sessionIds.length === 0) return;
    const currentIndex = store.selectedRowSessionId === null
      ? -1
      : sessionIds.indexOf(store.selectedRowSessionId);
    const nextIndex = event.input === 'ArrowDown'
      ? Math.min(sessionIds.length - 1, currentIndex + 1)
      : Math.max(0, currentIndex < 0 ? 0 : currentIndex - 1);
    const nextSessionId = sessionIds[nextIndex];
    if (nextSessionId === undefined || nextSessionId === store.selectedRowSessionId) return;
    store.selectRowSession(nextSessionId);
    store.requestSelectionScroll();
    return;
  }
  if (event.input === 'Enter' && store.resultSessionIds.length > 0) {
    store.requestActivateSelection();
    return;
  }
  if (event.input !== 'Escape') return;
  if (store.query) {
    store.setQuery('');
  } else {
    store.closeTabletSearch();
  }
}
