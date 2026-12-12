import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import type { SearchFilters } from '../../../../packages/search-contract/src/search_model';
import { useTokens, type DesignTokens } from '../../theme';
import { AppGlassPressable } from '../AppGlassCard';

type ContentScopeKey =
  | 'includeTurnSummaries'
  | 'includeHighlight'
  | 'includeStory';

const OPTION_KEYS: ReadonlyArray<readonly [ContentScopeKey, string, string]> = [
  ['includeTurnSummaries', 'jobs:summary.turn', 'app-sessions:search.turnSummaryToggle'],
  ['includeHighlight', 'ui:session.highlights', 'ui:session.highlights'],
  ['includeStory', 'ui:session.plot', 'ui:session.plot'],
];

type Props = Pick<
  SearchFilters,
  'includeTurnSummaries' | 'includeHighlight' | 'includeStory'
> & {
  onChange(filters: Partial<SearchFilters>): void;
};

export function SearchContentScopeToggles({
  includeTurnSummaries,
  includeHighlight,
  includeStory,
  onChange,
}: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const values = { includeTurnSummaries, includeHighlight, includeStory };

  return (
    <View style={styles.container}>
      <Text style={styles.label}>{translate('app-sessions:search.includeScope')}</Text>
      <View style={styles.options}>
        {OPTION_KEYS.map(([key, nameKey, textKey]) => {
          const active = values[key];
          const label = translate(nameKey);
          return (
            <AppGlassPressable
              key={key}
              role={active ? 'glassDense' : 'glassSoft'}
              style={[styles.toggle, active && styles.toggleActive]}
              contentStyle={styles.toggleContent}
              accessibilityLabel={translate('app-sessions:search.include', { label })}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: active }}
              onPress={() => onChange({ [key]: !active })}
            >
              <Text style={[styles.toggleText, active && styles.toggleTextActive]}>
                {translate(textKey)}
              </Text>
            </AppGlassPressable>
          );
        })}
      </View>
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    container: {
      gap: t.spacing.xs,
    },
    label: {
      color: t.colors.textTertiary,
      ...t.foundation.typography.label,
    },
    options: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.spacing.sm,
    },
    toggle: {
      flexGrow: 1,
      flexBasis: 0,
      minWidth: 92,
    },
    toggleActive: {
      borderWidth: 1,
      borderColor: t.colors.accent,
    },
    toggleContent: {
      minHeight: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: t.spacing.sm,
    },
    toggleText: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.label,
    },
    toggleTextActive: {
      color: t.colors.textPrimary,
      fontWeight: '600',
    },
  });
}
