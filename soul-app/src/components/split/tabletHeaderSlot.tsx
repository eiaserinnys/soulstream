import {
  createContext,
  useContext,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

export interface TabletHeaderParts {
  title: ReactNode;
  actions: ReactNode;
}

export interface TabletHeaderSlot {
  get(): TabletHeaderParts | null;
  set(parts: TabletHeaderParts | null): void;
  subscribe(listener: () => void): () => void;
}

/**
 * 가로 메인 칸 머리(tablet-main-header)를 안쪽 화면이 채우는 자리.
 * 채우는 쪽이 다시 그려져도 Outlet만 다시 그려지도록 상태를 React 바깥에 둔다.
 */
export function createTabletHeaderSlot(): TabletHeaderSlot {
  let parts: TabletHeaderParts | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => parts,
    set(next) {
      parts = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const TabletHeaderSlotContext = createContext<TabletHeaderSlot | null>(null);

export function useTabletHeaderSlot() {
  return useContext(TabletHeaderSlotContext);
}

const noSlot = () => () => undefined;
const nothing = () => null;

const neverFilled = () => false;

export function useTabletHeaderSlotFilled(slot: TabletHeaderSlot | null) {
  const filled = slot ? () => slot.get() !== null : neverFilled;
  return useSyncExternalStore(slot?.subscribe ?? noSlot, filled, filled);
}

export function TabletHeaderSlotOutlet({ slot, render }: {
  slot: TabletHeaderSlot | null;
  render(parts: TabletHeaderParts | null): ReactNode;
}) {
  const parts = useSyncExternalStore(slot?.subscribe ?? noSlot, slot?.get ?? nothing, slot?.get ?? nothing);
  return <>{render(parts)}</>;
}

export function TabletHeaderSlotFill({ slot, title, actions }: TabletHeaderParts & { slot: TabletHeaderSlot }) {
  useLayoutEffect(() => {
    slot.set({ title, actions });
  });
  useLayoutEffect(() => () => slot.set(null), [slot]);
  return null;
}
