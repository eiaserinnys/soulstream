import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text } from 'react-native';
import type { Folder } from '../../api/types';
import type {
  SearchFilters,
  SearchScope,
} from '../../../../packages/search-contract/src/search_model';
import type { SearchEventCategory } from '../../../../packages/search-contract/src/search_core';
import { useTokens, type DesignTokens } from '../../theme';
import { AppGlassPressable } from '../AppGlassCard';
import { PERIOD_KEYS } from './SearchFilterModal';

const CATEGORY_CHIPS: ReadonlyArray<readonly [SearchEventCategory, string]> = [
  ['thinking', 'app-sessions:search.thinkingRecords'],
  ['tools', 'app-sessions:search.toolRecords'],
];

export function SearchFilterChips({
  filters,
  folders,
  scope = 'all',
  onChange,
}: {
  filters: SearchFilters;
  folders: Folder[];
  scope?: SearchScope;
  onChange(filters: Partial<SearchFilters>): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const folder = folders.find((item) => item.id === filters.folderId);
  const categoryChips = scope === 'sessions'
    ? []
    : CATEGORY_CHIPS.flatMap(([category, labelKey]) => (
      filters.eventCategories.includes(category)
        ? [{
            key: `category-${category}`,
            label: translate(labelKey),
            clear: () => onChange({
              eventCategories: filters.eventCategories.filter((item) => item !== category),
            }),
          }]
        : []
    ));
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
    ...categoryChips,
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
