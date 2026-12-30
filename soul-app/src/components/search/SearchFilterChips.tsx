import type { MobileSearchFilters } from '../../store/searchStore';
import { countActiveSearchFilters } from '../../../../packages/search-contract/src/search_model';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text } from 'react-native';
import type { Folder } from '../../api/types';
import type {
  SearchScope,
} from '../../../../packages/search-contract/src/search_model';
import type { SearchEventCategory } from '../../../../packages/search-contract/src/search_core';
import { useTokens, type DesignTokens } from '../../theme';
import { AppGlassPressable } from '../AppGlassCard';
import { PERIOD_KEYS } from './SearchFilterModal';

export function countMobileSearchFilters(filters: MobileSearchFilters, scope: SearchScope) {
  const cards = Number(Boolean(filters.cardStatuses?.length))
    + Number(filters.includeClosed === false) + Number(filters.includeArchived !== undefined);
  if (scope === 'cards') return cards + Number(filters.folderId !== null);
  return countActiveSearchFilters(filters, scope) + (scope === 'all' ? cards : 0);
}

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
  filters: MobileSearchFilters;
  folders: Folder[];
  scope?: SearchScope;
  onChange(filters: Partial<MobileSearchFilters>): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const folder = folders.find((item) => item.id === filters.folderId);
  const categoryChips = scope === 'sessions' || scope === 'cards'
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
    scope !== 'cards' && filters.nodeId
      ? { key: 'node', label: `${translate('cards:node')} · ${filters.nodeId}`, clear: () => onChange({ nodeId: null }) }
      : null,
    scope !== 'cards' && filters.statuses.length
      ? { key: 'status', label: `${translate('cards:statusLabel')} ${filters.statuses.length}`, clear: () => onChange({ statuses: [] }) }
      : null,
    scope !== 'cards' && filters.backends.length
      ? { key: 'backend', label: `${translate('app-sessions:search.backend')} ${filters.backends.length}`, clear: () => onChange({ backends: [] }) }
      : null,
    scope !== 'cards' && filters.period !== 'all'
      ? { key: 'period', label: `${translate('app-sessions:search.period')} · ${translate(Object.fromEntries(PERIOD_KEYS)[filters.period])}`, clear: () => onChange({ period: 'all' }) }
      : null,
    ...(scope === 'all' || scope === 'cards' ? [
      ...(filters.cardStatuses ?? []).map((status) => ({
        key: `card-status-${status}`,
        label: translate(`cards:status.${status}`),
        clear: () => onChange({ cardStatuses: filters.cardStatuses?.filter((value) => value !== status) }),
      })),
      filters.includeClosed === false
        ? { key: 'closed', label: translate('cards:hideCompletedAndCancelled'), clear: () => onChange({ includeClosed: undefined }) }
        : null,
      filters.includeArchived !== undefined
        ? { key: 'archived', label: `${translate('app-sessions:search.includeArchived')} · ${translate(filters.includeArchived ? 'admin:multi.on' : 'admin:multi.off')}`, clear: () => onChange({ includeArchived: undefined }) }
        : null,
    ] : []),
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
