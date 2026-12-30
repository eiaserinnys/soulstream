import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { AppGlassPressable } from '../AppGlassCard';
import type { SurfaceRoleName } from '../../theme/surfaceRoles';
import type { SearchScope } from '../../../../packages/search-contract/src/search_model';
import { useTokens, type DesignTokens } from '../../theme';

const OPTIONS: Array<{ value: SearchScope; labelKey: string }> = [
  { value: 'all', labelKey: 'cards:all' },
  { value: 'cards', labelKey: 'app-sessions:search.scopeCards' },
  { value: 'sessions', labelKey: 'app-sessions:search.scopeSessions' },
  { value: 'messages', labelKey: 'admin:search.scopeMessages' },
];

export function SearchScopeSegment({
  value,
  onChange,
  inactiveSurfaceRole = 'glassSoft',
}: {
  value: SearchScope;
  onChange(value: SearchScope): void;
  /** 유리 패널 안에서는 같은 역할의 유리를 겹치지 않도록 낮은 표면을 고른다. */
  inactiveSurfaceRole?: SurfaceRoleName;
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
            accessibilityState={{ selected: active }}
            accessibilityLabel={translate('app-sessions:search.searchIn', { label })}
            onPress={() => onChange(option.value)}
          >
            <Text numberOfLines={1} style={[styles.label, active && styles.activeLabel]}>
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
      borderWidth: 1,
      borderColor: 'transparent',
    },
    active: {
      borderColor: t.colors.accent,
    },
    optionContent: {
      minHeight: t.foundation.minHeight.segment,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: t.spacing.xs,
    },
    label: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.meta,
    },
    activeLabel: {
      color: t.colors.textPrimary,
    },
  });
}
