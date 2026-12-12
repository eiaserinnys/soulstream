import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { AppGlassPressable } from '../AppGlassCard';
import type { SearchScope } from '../../store/searchStore';
import { useTokens, type DesignTokens } from '../../theme';

const OPTIONS: Array<{ value: SearchScope; labelKey: string }> = [
  { value: 'all', labelKey: 'cards:all' },
  { value: 'sessions', labelKey: 'app-sessions:search.sessionsScope' },
  { value: 'messages', labelKey: 'app-sessions:search.messagesScope' },
];

export function SearchScopeSegment({
  value,
  onChange,
  inactiveSurfaceRole = 'glassSoft',
}: {
  value: SearchScope;
  onChange(value: SearchScope): void;
  inactiveSurfaceRole?: 'glassSoft' | 'canvas';
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  return (
    <View
      style={styles.container}
      accessibilityRole="tablist"
      accessibilityLabel={translate('app-sessions:search.scope')}
    >
      {OPTIONS.map((option) => {
        const active = option.value === value;
        const label = translate(option.labelKey);
        return (
          <AppGlassPressable
            key={option.value}
            role={active ? 'glassDense' : inactiveSurfaceRole}
            style={[styles.option, active && styles.active]}
            contentStyle={styles.optionContent}
            accessibilityRole="tab"
            accessibilityLabel={translate('app-sessions:search.searchIn', { label })}
            onPress={() => onChange(option.value)}
          >
            <Text style={[styles.label, active && styles.activeLabel]}>
              {label}
            </Text>
          </AppGlassPressable>
        );
      })}
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    container: {
      flexDirection: 'row',
      gap: t.spacing.xs,
    },
    option: {
      flex: 1,
      minWidth: 0,
    },
    active: {
      borderWidth: 1,
      borderColor: t.colors.accent,
    },
    optionContent: {
      minHeight: t.foundation.minHeight.segment,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: t.spacing.sm,
    },
    label: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.label,
    },
    activeLabel: {
      color: t.colors.textPrimary,
    },
  });
}
