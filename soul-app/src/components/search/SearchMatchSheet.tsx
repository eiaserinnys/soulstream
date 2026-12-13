import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTokens, type DesignTokens } from '../../theme';
import { AppModalSurface } from '../AppModalSurface';
import { GlassButton } from '../GlassSurface';
import type { SessionSearchMatch } from '../../../../packages/search-contract/src/session_search_rows';
import { SessionSearchMatchContent } from './SessionSearchRow';
import { searchMatchSourceLabel } from './searchRowDisplay';

/** 「이 세션의 일치」 시트. 검색 목록 펼친 일치와 같은 부품으로 지금 일치를 표시한다. */
export function SearchMatchSheet({
  visible,
  matches,
  selectedIndex,
  query,
  onSelect,
  onClose,
  closeButtonWidth = 'fill',
}: {
  visible: boolean;
  matches: readonly SessionSearchMatch[];
  selectedIndex: number;
  query: string;
  onSelect(index: number): void;
  onClose(): void;
  closeButtonWidth?: 'fill' | 'content';
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  return (
    <AppModalSurface
      visible={visible}
      variant="compact"
      modalId="modal_search_filter"
      onRequestClose={onClose}
    >
      <View style={styles.sheet}>
        <Text style={styles.title}>{translate('admin:search.bandMatchesHeading')}</Text>
        <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
          {matches.map((match, index) => (
            <Pressable
              key={`${match.source}:${match.event_id ?? 'none'}:${index}`}
              testID="search-band-evidence-match"
              accessibilityRole="button"
              accessibilityLabel={translate('app-sessions:search.openMatch', {
                label: searchMatchSourceLabel(match),
                preview: match.excerpt,
              })}
              accessibilityState={{ selected: index === selectedIndex }}
              onPress={() => onSelect(index)}
              style={[styles.row, index === selectedIndex && styles.selectedRow]}
            >
              <View style={styles.rowBody}>
                <SessionSearchMatchContent match={match} query={query} />
              </View>
              {index === selectedIndex ? (
                <Ionicons testID="search-band-evidence-check" name="checkmark" size={t.iconSize.standard} color={t.colors.accent} />
              ) : null}
            </Pressable>
          ))}
        </ScrollView>
        <GlassButton
          size="compact"
          variant="secondary"
          accessibilityLabel={translate('app-chat:searchArrival.close')}
          testID="search-band-evidence-close"
          onPress={onClose}
          style={closeButtonWidth === 'content' ? styles.closeContent : undefined}
        >
          <Text style={styles.closeText}>{translate('app-chat:searchArrival.close')}</Text>
        </GlassButton>
      </View>
    </AppModalSurface>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    sheet: {
      padding: t.uiSpacing.lg,
      gap: t.uiSpacing.md,
      flexShrink: 1,
      minHeight: 0,
    },
    title: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.navigation,
    },
    body: { flexShrink: 1, minHeight: 0 },
    bodyContent: { gap: t.spacing.xs, paddingBottom: t.spacing.xs },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.sm,
      minHeight: t.hitTarget.min,
      paddingHorizontal: t.spacing.sm,
      paddingVertical: t.spacing.xs,
      borderRadius: t.foundation.radius.floor,
    },
    selectedRow: { backgroundColor: t.colors.accentTint },
    rowBody: { flex: 1, minWidth: 0, gap: t.spacing.xxs },
    closeContent: { alignSelf: 'flex-start' },
    closeText: {
      color: t.colors.textPrimary,
      ...t.foundation.typography.body,
    },
  });
}
