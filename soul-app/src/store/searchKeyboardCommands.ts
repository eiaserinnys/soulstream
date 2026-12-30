import { parseCardSearchQuery } from '../../../packages/search-contract/src/search_model';
import { useUIStore } from './uiStore';
import { sameSearchTarget, useSearchStore } from './searchStore';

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
    overlayVisible: overlays.folderOverlayVisible || overlays.settingsVisible || overlays.selectedCardId !== null,
  })) {
    return;
  }
  if (event.input === 'ArrowDown' || event.input === 'ArrowUp') {
    const targets = store.resultTargets;
    if (targets.length === 0) return;
    const currentIndex = targets.findIndex((target) => sameSearchTarget(target, store.selectedTarget));
    const nextIndex = event.input === 'ArrowDown'
      ? Math.min(targets.length - 1, currentIndex + 1)
      : Math.max(0, currentIndex - 1);
    const next = targets[nextIndex];
    if (!next || sameSearchTarget(next, store.selectedTarget)) return;
    store.selectTarget(next);
    store.requestSelectionScroll();
    return;
  }
  if (event.input === 'Enter' && (store.resultTargets.length > 0 ||
    ((store.scope === 'all' || store.scope === 'cards') && parseCardSearchQuery(store.query)?.isExplicitHashNumber))) {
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
