import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text } from 'react-native';
import type { Folder } from '../../api/types';
import {
  DEFAULT_SEARCH_FILTERS,
  type SearchFilters,
} from '../../../../packages/search-contract/src/search_model';
import { useTokens, type DesignTokens } from '../../theme';
import { AppGlassPressable } from '../AppGlassCard';
import { PERIOD_KEYS } from './SearchFilterModal';

export function SearchFilterChips({
  filters,
  folders,
  onChange,
}: {
  filters: SearchFilters;
  folders: Folder[];
  onChange(filters: Partial<SearchFilters>): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const folder = folders.find((item) => item.id === filters.folderId);
  const chips = [
    folder
      ? { key: 'folder', label: `${translate('cards:folder')} · ${folder.name}`, clear: () => onChange({ folderId: null }) }
      : null,
    filters.nodeId
      ? { key: 'node', label: `${translate('cards:node')} · ${filters.nodeId}`, clear: () => onChange({ nodeId: null }) }
      : null,
    filters.statuses.length
      ? { key: 'status', label: `${translate('cards:statusLabel')} ${filters.statuses.length}`, clear: () => onChange({ statuses: [] }) }
      : null,
    filters.backends.length
      ? { key: 'backend', label: `${translate('app-sessions:search.backend')} ${filters.backends.length}`, clear: () => onChange({ backends: [] }) }
      : null,
    filters.period !== 'all'
      ? { key: 'period', label: `${translate('app-sessions:search.period')} · ${translate(Object.fromEntries(PERIOD_KEYS)[filters.period])}`, clear: () => onChange({ period: 'all' }) }
      : null,
    !sameValues(
      filters.eventCategories,
      DEFAULT_SEARCH_FILTERS.eventCategories,
    )
      ? {
          key: 'events',
          label: `${translate('app-sessions:search.utterance')} ${filters.eventCategories.length}`,
          clear: () => onChange({
            eventCategories: [...DEFAULT_SEARCH_FILTERS.eventCategories],
          }),
        }
      : null,
  ].filter((chip): chip is NonNullable<typeof chip> => chip !== null);
  if (chips.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.row}
    >
      {chips.map((chip) => (
        <AppGlassPressable
          key={chip.key}
          contentStyle={styles.chip}
          accessibilityLabel={translate('app-sessions:search.clearFilter', { label: chip.label })}
          onPress={chip.clear}
        >
          <Text style={styles.label}>{chip.label} ×</Text>
        </AppGlassPressable>
      ))}
    </ScrollView>
  );
}

function sameValues(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length &&
    left.every((value) => right.includes(value));
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    row: { gap: t.spacing.sm },
    chip: {
      minHeight: t.hitTarget.min,
      justifyContent: 'center',
      paddingHorizontal: t.spacing.md,
    },
    label: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.label,
    },
  });
}
