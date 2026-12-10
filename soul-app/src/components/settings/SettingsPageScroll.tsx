import { createContext, useCallback, useContext, useRef } from 'react';
import { ScrollView, View, type ScrollViewProps } from 'react-native';

import { useTokens } from '../../theme';

const SettingsRevealContext = createContext<(target: View) => void>(() => {});
export const useSettingsReveal = () => useContext(SettingsRevealContext);

/** A settings page scroll that can bring a save failure into view above the save footer. */
export function SettingsPageScroll({ children, ...props }: ScrollViewProps) {
  const t = useTokens();
  const scroll = useRef<ScrollView>(null);
  const offset = useRef(0);
  const reveal = useCallback((target: View) => {
    const frame = scroll.current?.getNativeScrollRef?.() as unknown as View | null | undefined;
    frame?.measureInWindow?.((_x, top, _width, height) => target.measureInWindow?.((_tx, targetTop, _tw, targetHeight) => {
      const below = targetTop + targetHeight + t.spacing.md - (top + height);
      // 틀에 다 들어가지 않는 대상은 머리를 위에서 md 아래에 둔다.
      const shift = below > 0 ? Math.min(below, targetTop - top - t.spacing.md) : Math.min(0, targetTop - top);
      if (shift) scroll.current?.scrollTo({ y: Math.max(0, offset.current + shift), animated: false });
    }));
  }, [t]);
  return <ScrollView {...props} ref={scroll} scrollEventThrottle={16} onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; }}>
    <SettingsRevealContext.Provider value={reveal}>{children}</SettingsRevealContext.Provider>
  </ScrollView>;
}
