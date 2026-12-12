import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { NoticeInput } from '../../../../packages/wire-schema/src/conversation_visibility';
import { TABLET_SPACING, useTokens, type DesignTokens } from '../../theme';
import { getChatRowHorizontalInset } from '../chat/ChatBody.styles';
import { ChatScrollAnchorContext } from '../chat/ChatScrollAnchor';
import { DisclosureIcon } from '../DisclosureIcon';
import { StatusChip } from '../StatusChip';

const NoticeInputLinesContext = createContext(false);

export function NoticeInputLinesProvider({ children }: { children: ReactNode }) {
  return <NoticeInputLinesContext.Provider value>{children}</NoticeInputLinesContext.Provider>;
}

export function useNoticeInputLines(): boolean {
  return useContext(NoticeInputLinesContext);
}

export function NoticeInputLine({ notice, presentation, children }: {
  notice: NoticeInput;
  presentation: 'default' | 'manuscript';
  children: ReactNode;
}) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = useMemo(() => makeStyles(t, presentation), [t, presentation]);
  const [expanded, setExpanded] = useState(false);
  const label = notice.label ?? translate('ui:chat.notice');
  const holdReadingPosition = useContext(ChatScrollAnchorContext);
  const rowRef = useRef<View>(null);
  const held = useRef<{ top: number; restore: (shift: number) => void } | null>(null);
  const toggle = () => {
    const row = rowRef.current;
    if (!row || !holdReadingPosition) {
      setExpanded(value => !value);
      return;
    }
    row.measureInWindow((_x, top) => {
      held.current = { top, restore: holdReadingPosition() };
      setExpanded(value => !value);
    });
  };
  const restorePosition = () => {
    const previous = held.current;
    if (!previous) return;
    held.current = null;
    rowRef.current?.measureInWindow((_x, top) => previous.restore(previous.top - top));
  };

  return <View ref={rowRef} collapsable={false} onLayout={restorePosition}>
    <Pressable
      testID="notice-input-line"
      accessibilityRole="button"
      accessibilityLabel={`${label} ${notice.summary}`}
      accessibilityState={{ expanded }}
      aria-expanded={expanded}
      onPress={toggle}
      style={({ pressed }) => [styles.row, pressed ? styles.pressed : undefined]}
    >
      <View style={styles.badge}>
        <StatusChip label={label} color={t.colors.textMuted} tint={t.colors.statusIdle} />
      </View>
      <View style={styles.textGroup}>
        <Text style={styles.summary} numberOfLines={1}>{notice.summary}</Text>
        <DisclosureIcon expanded={expanded} />
      </View>
    </Pressable>
    {expanded ? <View testID="notice-input-body" style={styles.body}>{children}</View> : null}
  </View>;
}

function makeStyles(t: DesignTokens, presentation: 'default' | 'manuscript') {
  const manuscriptMessageTopMargin = Math.min(t.spacing.xxxl, TABLET_SPACING.xxl);
  return StyleSheet.create({
    row: {
      width: '100%',
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: getChatRowHorizontalInset(t, presentation, t.spacing.lg),
      minHeight: t.hitTarget.min,
      zIndex: 1,
    },
    badge: { flexShrink: 0, maxWidth: '50%' },
    textGroup: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.xs,
      minWidth: 0,
    },
    summary: {
      ...t.foundation.typography.meta,
      fontSize: t.chatFontSize.meta,
      lineHeight: Math.round(t.chatFontSize.meta * t.lineHeightRatio),
      color: t.colors.textMuted,
      flexShrink: 1,
    },
    body: { marginTop: presentation === 'manuscript' ? -manuscriptMessageTopMargin : 0 },
    pressed: { opacity: 0.82 },
  });
}
