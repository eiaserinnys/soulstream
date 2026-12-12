import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTokens, type DesignTokens } from '../../theme';
import { SETTINGS_CATEGORIES, SETTINGS_GROUPS, type SettingsCategory } from './settingsCategories';

export function SettingsCategorySidebar({ selected, onSelect, showAdmin = false, compact = false, dirty = [] }: {
  selected: SettingsCategory | null; onSelect(value: SettingsCategory): void; showAdmin?: boolean; compact?: boolean; dirty?: readonly SettingsCategory[];
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  return <View testID="settings-category-sidebar" style={[styles.sidebar, compact && styles.compact]}>
    {SETTINGS_GROUPS.map(group => {
      const categories = SETTINGS_CATEGORIES.filter(category => category.group === group && (!category.adminOnly || showAdmin));
      return categories.length === 0 ? null : <View key={group} style={styles.group}>
      <Text style={styles.groupTitle}>{translate(`settings:groups.${group}`)}</Text>
      <View style={compact && styles.groupCard}>
      {categories.map(category => {
        const active = !compact && category.id === selected;
        return <TouchableOpacity key={category.id} testID={`settings-category-${category.id}`}
          accessibilityRole="button" accessibilityState={{ selected: active }}
          style={[styles.row, compact && styles.compactRow, active && styles.activeRow]} onPress={() => onSelect(category.id)}>
          <View style={compact && styles.iconCap}><Ionicons name={category.icon} size={t.iconSize.standard} color={active ? t.colors.accent : t.colors.textSecondary}/></View>
          <View style={styles.labels}><Text style={[styles.label, active && styles.activeLabel]}>{translate(category.labelKey)}</Text>
            {compact ? <Text style={styles.description}>{translate(category.descriptionKey)}</Text> : null}
            {dirty.includes(category.id) ? <Text style={styles.description}>{translate('app-settings:settingsCategorySidebar.unsaved')}</Text> : null}
          </View>
          {compact || active ? <Ionicons name="chevron-forward" size={t.iconSize.compact} color={t.colors.textSecondary}/> : null}
        </TouchableOpacity>;
      })}</View>
    </View>; })}
  </View>;
}
export function settingsSidebarTextInset(t: DesignTokens): number {
  return t.spacing.md + t.spacing.sm;
}
function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    // Preserve the existing iPad settings sidebar width.
    sidebar: { width: 240, padding: t.spacing.md, gap: t.spacing.lg, backgroundColor: t.colors.surfaceMuted },
    compact: { width: '100%', padding: t.foundation.pageInset, paddingTop: t.spacing.sm, backgroundColor: 'transparent', borderRightWidth: 0, gap: t.spacing.lg },
    group: { gap: t.spacing.sm },
    groupTitle: { ...t.foundation.typography.meta, fontWeight: '600', color: t.colors.textSecondary, paddingHorizontal: t.spacing.sm },
    groupCard: { borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.surfaceMuted, borderRadius: t.radius.root, overflow: 'hidden' },
    row: { minHeight: t.hitTarget.min, paddingHorizontal: t.spacing.md, paddingVertical: t.spacing.sm, flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, borderRadius: t.radius.floor },
    compactRow: { paddingHorizontal: t.cardLayout.padding, borderRadius: 0 },
    iconCap: { width: t.iconSize.hero, height: t.iconSize.hero, borderRadius: t.radius.capsule, alignItems: 'center', justifyContent: 'center', backgroundColor: t.colors.surfaceMuted },
    labels: { flex: 1, gap: t.spacing.xxs },
    activeRow: { backgroundColor: t.colors.accentTint },
    label: { ...t.foundation.typography.body, color: t.colors.textPrimary },
    description: { ...t.foundation.typography.body, color: t.colors.textSecondary },
    activeLabel: { color: t.colors.textPrimary, fontWeight: '700' },
  });
}
