import { createStore } from 'zustand/vanilla';
import type { PersistentSessionResource } from '../api/persistentSessionEndpoints';

export interface PersistentSessionScene {
  session: PersistentSessionResource | null;
  sessions: PersistentSessionResource[];
  scene: 'conversation' | 'cards';
  selectedCardId: string | null;
  unreadHeldCardId: string | null;
  visible: boolean;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  setSessions: (sessions: PersistentSessionResource[]) => void;
  leave: () => void;
  open: (session: PersistentSessionResource) => void;
  toggleScene: () => void;
  toggleCards: () => void;
  selectCard: (cardId: string | null) => void;
  openCardOverlay: (selectedCardId: string) => void;
  openNoticeCard: (selectedCardId: string) => void;
  closeCard: () => void;
  swipe: (direction: 'left' | 'right') => void;
}

/** 인증된 UI 인스턴스가 소유한다. 화면 폭이 바뀌어도 같은 store를 유지한다. */
export function createPersistentSessionScene() {
  return createStore<PersistentSessionScene>((set, get) => ({
    session: null,
    sessions: [],
    scene: 'conversation',
    selectedCardId: null,
    unreadHeldCardId: null,
    visible: false,
    settingsOpen: false,
    setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
    setSessions: (sessions) => set({ sessions }),
    leave: () => set({ visible: false }),
    open: (session) => set({ session, scene: 'conversation', selectedCardId: null, unreadHeldCardId: null, visible: true }),
    toggleScene: () => set((state) => ({
      scene: state.scene === 'conversation' ? 'cards' : 'conversation',
      selectedCardId: null,
    })),
    toggleCards: () => set((state) => ({ scene: state.scene === 'cards' ? 'conversation' : 'cards', selectedCardId: null })),
    selectCard: (selectedCardId) => set({ scene: 'cards', selectedCardId, unreadHeldCardId: null }),
    openCardOverlay: (selectedCardId) => set({ selectedCardId, unreadHeldCardId: null }),
    openNoticeCard: (selectedCardId) => set({ selectedCardId, unreadHeldCardId: selectedCardId }),
    closeCard: () => set({ selectedCardId: null, unreadHeldCardId: null }),
    swipe: (direction) => {
      const state = get();
      if (direction === 'right' && state.scene === 'cards' && state.selectedCardId) {
        state.selectCard(null);
      } else if ((direction === 'right' && state.scene === 'cards')
        || (direction === 'left' && state.scene === 'conversation')) {
        state.toggleScene();
      }
    },
  }));
}
