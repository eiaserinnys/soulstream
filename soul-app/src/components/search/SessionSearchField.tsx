import { useTranslation } from 'react-i18next';
import { forwardRef, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { GlassSurface, GlassButton } from '../GlassSurface';
import { useTokens, type DesignTokens } from '../../theme';

export const SessionSearchField = forwardRef<TextInput, {
  value: string;
  onChangeText(value: string): void;
  onFilterPress?(): void;
  filterActive?: boolean;
  filterCount?: number;
  autoFocus?: boolean;
  onSubmitEditing?: TextInputProps['onSubmitEditing'];
  onFocus?: TextInputProps['onFocus'];
  onBlur?: TextInputProps['onBlur'];
  placeholder?: string;
  testID?: string;
  accessibilityLabel?: string;
  compact?: boolean;
}>(function SessionSearchField({
  value,
  onChangeText,
  onFilterPress,
  filterActive = false,
  filterCount = 0,
  autoFocus = false,
  onSubmitEditing,
  onFocus,
  onBlur,
  placeholder,
  testID = 'session-search-input',
  accessibilityLabel,
  compact = false,
}, ref) {
  const { t: translate } = useTranslation();
  const searchLabel = translate('app-shell:tabNavigation.searchSessionsAndConversations');
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  return (
    <GlassSurface role="glassDense" style={[styles.surface, compact && styles.compactHeight]}>
      <View style={[styles.field, compact && styles.compactHeight]}>
        <Ionicons
          name="search-outline"
          color={t.colors.textMuted}
          size={t.iconSize.standard}
        />
        <TextInput
          ref={ref}
          testID={testID}
          accessibilityLabel={accessibilityLabel ?? searchLabel}
          value={value}
          autoFocus={autoFocus}
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="while-editing"
          placeholder={placeholder ?? (compact ? translate('sessions:sessionSearch') : searchLabel)}
          placeholderTextColor={t.colors.textPlaceholder}
          style={[styles.input, compact && styles.compactHeight]}
          onChangeText={onChangeText}
          onSubmitEditing={onSubmitEditing}
          onFocus={onFocus}
          onBlur={onBlur}
        />
        {value && !onFilterPress ? (
          <GlassButton
            accessibilityLabel={translate('app-shell:searchScreen.clearSearchQuery')}
            onPress={() => onChangeText('')}
            style={styles.iconButton}
          >
            <Ionicons
              name="close-circle"
              color={t.colors.textMuted}
              size={t.iconSize.standard}
            />
          </GlassButton>
        ) : null}
        {onFilterPress ? (
          <GlassButton
            accessibilityLabel={filterCount > 0
              ? translate('app-sessions:search.filterCount', { count: filterCount })
              : translate(filterActive ? 'app-shell:searchScreen.searchFiltersApplied' : 'app-shell:searchScreen.searchFilters')}
            onPress={onFilterPress}
            style={[styles.iconButton, filterActive && styles.activeFilter]}
          >
            <View style={styles.filterBadge}>
              <Ionicons
                name="options-outline"
                color={filterActive ? t.colors.accent : t.colors.textMuted}
                size={t.iconSize.standard}
              />
              {filterCount > 0 ? (
                <Text style={styles.filterCount}>{filterCount}</Text>
              ) : null}
            </View>
          </GlassButton>
        ) : null}
      </View>
    </GlassSurface>
  );
});

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    surface: {
      minHeight: t.foundation.minHeight.field,
      borderRadius: t.radius.floor,
      overflow: 'hidden',
    },
    field: {
      minHeight: t.foundation.minHeight.field,
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: t.spacing.md,
      gap: t.spacing.sm,
    },
    input: {
      flex: 1,
      minWidth: 0,
      minHeight: t.foundation.minHeight.field,
      color: t.colors.textPrimary,
      ...t.foundation.typography.body,
    },
    iconButton: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    activeFilter: {
      borderColor: t.colors.accent,
    },
    filterBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.xxs,
    },
    filterCount: {
      color: t.colors.accent,
      ...t.foundation.typography.label,
    },
    compactHeight: {
      minHeight: t.hitTarget.min,
    },
  });
}
