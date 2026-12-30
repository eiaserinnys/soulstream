import type { MobileSearchFilters } from '../../store/searchStore';
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Folder } from '../../api/types';
import type { SearchEventCategory } from '../../../../packages/search-contract/src/search_core';
import {
  DEFAULT_SEARCH_FILTERS,
  type SearchPeriod,
  type SearchScope,
} from '../../../../packages/search-contract/src/search_model';
import { useTokens, type DesignTokens } from '../../theme';
import { AppModalSurface, type AppModalPopoverAnchor } from '../AppModalSurface';
import { AppGlassPressable } from '../AppGlassCard';
import { GlassButton } from '../GlassSurface';
import { SESSION_STATUS_KEYS } from '../../lib/session-status-keys';
import { SearchContentScopeToggles } from './SearchContentScopeToggles';

const STATUS_VALUES = ['running', 'idle', 'completed', 'error'] as const;
export const PERIOD_KEYS: Array<[SearchPeriod, string]> = [
  ['today', 'app-sessions:search.today'],
  ['7d', 'accounts:quota.weekly'],
  ['30d', 'app-sessions:search.thirtyDays'],
  ['all', 'cards:period.all'],
];
const EVENT_KEYS: Array<[SearchEventCategory, string]> = [
  ['messages', 'ui:chat.message'],
  ['responses', 'app-sessions:search.response'],
  ['thinking', 'app-sessions:search.thinkingRecords'],
  ['tools', 'app-sessions:search.toolRecords'],
];

export function SearchFilterModal({
  visible,
  tablet,
  filters,
  scope,
  folders,
  nodeIds,
  backends,
  retentionNotice = null,
  onChange,
  onClose,
  popoverAnchor = null,
}: {
  visible: boolean;
  tablet: boolean;
  filters: MobileSearchFilters;
  scope: SearchScope;
  folders: Folder[];
  nodeIds: string[];
  backends: string[];
  retentionNotice?: string | null;
  onChange(filters: Partial<MobileSearchFilters>): void;
  onClose(): void;
  popoverAnchor?: AppModalPopoverAnchor | null;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  return (
    <AppModalSurface
      visible={visible}
      variant={tablet ? 'popover' : 'compact'}
      modalId="modal_search_filter"
      surfaceTestID="search-filter-surface"
      popoverAnchor={popoverAnchor}
      onRequestClose={onClose}
    >
      <View style={styles.header}>
        <Text style={styles.title}>{translate('app-shell:searchScreen.searchFilters')}</Text>
        <GlassButton
          accessibilityLabel={translate('app-sessions:search.closeFilters')}
          onPress={onClose}
          style={styles.close}
        >
          <Ionicons
            name="close"
            color={t.colors.textPrimary}
            size={t.iconSize.standard}
          />
        </GlassButton>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        <SingleChoice
          title={translate('cards:folder')}
          value={filters.folderId}
          options={folders.map((folder) => [folder.id, folder.name])}
          onChange={(folderId) => onChange({ folderId })}
          styles={styles}
        />
        {(scope === 'all' || scope === 'cards') && <>
          <MultiChoice
            title={translate('app-sessions:search.sectionCards')}
            values={filters.cardStatuses ?? []}
            options={['todo', 'queued', 'running', 'blocked', 'awaiting_verification',
              'supervisor_review', 'review', 'on_hold', 'done', 'cancelled'].map(
              (status) => [status, translate(`cards:status.${status}`)] as const,
            )}
            onChange={(cardStatuses) => onChange({ cardStatuses })}
            styles={styles}
          />
          <FilterSection title={translate('app-sessions:search.sectionCards')} styles={styles}>
            <FilterChip label={translate("cards:hideCompletedAndCancelled")}
              active={filters.includeClosed === false}
              onPress={() => onChange({ includeClosed: filters.includeClosed === false ? undefined : false })}
              styles={styles} />
            <FilterChip label={translate('app-sessions:search.includeArchived')}
              active={filters.includeArchived === true}
              onPress={() => onChange({ includeArchived: filters.includeArchived !== true })}
              styles={styles} />
          </FilterSection>
        </>}
        {scope !== 'cards' && <>
        <SingleChoice
          title={translate('cards:node')}
          value={filters.nodeId}
          options={nodeIds.map((nodeId) => [nodeId, nodeId])}
          onChange={(nodeId) => onChange({ nodeId })}
          styles={styles}
        />
        <MultiChoice
          title={translate('cards:statusLabel')}
          values={filters.statuses}
          options={STATUS_VALUES.map((status) => [status, translate(SESSION_STATUS_KEYS[status]!)] as const)}
          onChange={(statuses) => onChange({ statuses })}
          styles={styles}
        />
        <MultiChoice
          title={translate('app-sessions:search.backend')}
          values={filters.backends}
          options={backends.map((backend) => [backend, backend])}
          onChange={(next) => onChange({ backends: next })}
          styles={styles}
        />
        <SingleChoice
          title={translate('app-sessions:search.period')}
          value={filters.period}
          allowAll={false}
          options={PERIOD_KEYS.map(([period, key]) => [period, translate(key)] as const)}
          onChange={(period) => onChange({ period: period as SearchPeriod })}
          styles={styles}
        />
        {scope !== 'sessions' ? (
          <View style={styles.section}>
            <MultiChoice
              title={translate('app-sessions:search.utteranceTypes')}
              values={filters.eventCategories}
              options={EVENT_KEYS.map(([category, key]) => [category, translate(key)] as const)}
              onChange={(eventCategories) => onChange({ eventCategories })}
              styles={styles}
            />
            {retentionNotice !== null ? (
              <Text testID="search-filter-retention-notice" style={styles.retentionNotice}>
                {retentionNotice}
              </Text>
            ) : null}
          </View>
        ) : null}
        {scope !== 'sessions' ? (
          <View style={styles.section}>
            <SearchContentScopeToggles
              includeTurnSummaries={filters.includeTurnSummaries}
              includeHighlight={filters.includeHighlight}
              includeStory={filters.includeStory}
              onChange={onChange}
            />
          </View>
        ) : null}
        </>}
      </ScrollView>
      <View style={styles.footer}>
        <GlassButton
          accessibilityLabel={translate('app-sessions:search.resetFilters')}
          onPress={() => onChange({ ...DEFAULT_SEARCH_FILTERS, cardStatuses: undefined, includeClosed: undefined, includeArchived: undefined })}
          style={styles.reset}
          contentStyle={styles.action}
        >
          <Text style={styles.resetText}>{translate('app-sessions:search.reset')}</Text>
        </GlassButton>
        <GlassButton
          accessibilityLabel={translate('app-sessions:search.applyFilters')}
          onPress={onClose}
          variant="primary"
          style={styles.apply}
          contentStyle={styles.action}
        >
          {({ contentColor }) => (
            <Text style={[styles.applyText, { color: contentColor }]}>{translate('app-sessions:search.apply')}</Text>
          )}
        </GlassButton>
      </View>
    </AppModalSurface>
  );
}

function SingleChoice<T extends string>({
  title,
  value,
  options,
  allowAll = true,
  onChange,
  styles,
}: {
  title: string;
  value: T | null;
  options: ReadonlyArray<readonly [T, string]>;
  allowAll?: boolean;
  onChange(value: T | null): void;
  styles: ReturnType<typeof makeStyles>;
}) {
  const { t: translate } = useTranslation();
  return (
    <FilterSection title={title} styles={styles}>
      {allowAll ? (
        <FilterChip
          label={translate('cards:all')}
          active={value === null}
          onPress={() => onChange(null)}
          styles={styles}
        />
      ) : null}
      {options.map(([option, label]) => (
        <FilterChip
          key={option}
          label={label}
          active={value === option}
          onPress={() => onChange(option)}
          styles={styles}
        />
      ))}
    </FilterSection>
  );
}

function MultiChoice<T extends string>({
  title,
  values,
  options,
  onChange,
  styles,
}: {
  title: string;
  values: T[];
  options: ReadonlyArray<readonly [T, string]>;
  onChange(values: T[]): void;
  styles: ReturnType<typeof makeStyles>;
}) {
  if (options.length === 0) return null;
  return (
    <FilterSection title={title} styles={styles}>
      {options.map(([option, label]) => (
        <FilterChip
          key={option}
          label={label}
          active={values.includes(option)}
          onPress={() => onChange(toggle(values, option))}
          styles={styles}
        />
      ))}
    </FilterSection>
  );
}

function FilterSection({
  title,
  styles,
  children,
}: {
  title: string;
  styles: ReturnType<typeof makeStyles>;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.chips}>{children}</View>
    </View>
  );
}

function FilterChip({
  label,
  active,
  onPress,
  styles,
}: {
  label: string;
  active: boolean;
  onPress(): void;
  styles: ReturnType<typeof makeStyles>;
}) {
  const { t: translate } = useTranslation();
  return (
    <AppGlassPressable
      style={[styles.chip, active && styles.chipActive]}
      contentStyle={styles.chipContent}
      accessibilityLabel={active ? translate('app-sessions:search.selected', { label }) : label}
      onPress={onPress}
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]}>
        {label}
      </Text>
    </AppGlassPressable>
  );
}

function toggle<T>(values: T[], value: T): T[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    header: {
      minHeight: t.foundation.minHeight.primary,
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: t.spacing.lg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.colors.border,
    },
    title: {
      flex: 1,
      color: t.colors.textPrimary,
      ...t.foundation.typography.section,
    },
    close: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    content: {
      padding: t.spacing.lg,
      gap: t.spacing.lg,
    },
    section: { gap: t.spacing.sm },
    retentionNotice: {
      color: t.colors.textMuted,
      ...t.foundation.typography.label,
    },
    sectionTitle: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.label,
    },
    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.spacing.sm,
    },
    chip: { flexShrink: 1 },
    chipActive: {
      borderWidth: 1,
      borderColor: t.colors.accent,
    },
    chipContent: {
      minHeight: t.hitTarget.min,
      justifyContent: 'center',
      paddingHorizontal: t.spacing.md,
    },
    chipText: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.body,
    },
    chipTextActive: { color: t.colors.textPrimary, fontWeight: '600' },
    footer: {
      flexDirection: 'row',
      gap: t.spacing.sm,
      padding: t.spacing.lg,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.colors.border,
    },
    reset: { flex: 1 },
    apply: { flex: 2 },
    action: { minHeight: t.foundation.minHeight.primary },
    resetText: {
      color: t.colors.textSecondary,
      ...t.foundation.typography.body,
      fontWeight: '600',
    },
    applyText: {
      ...t.foundation.typography.body,
      fontWeight: '700',
    },
  });
}
