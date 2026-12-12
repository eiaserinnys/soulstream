import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { createPlannerVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { DisclosureIcon } from '../DisclosureIcon';
import { CompactTouchTarget } from '../CompactTouchTarget';

export function PlannerSectionHeader({
  title,
  count,
  testID,
  countTestID,
  countSuffix,
  countText,
  countAccessory,
  variant = 'default',
  actionLabel,
  onAction,
  extraAction,
  expanded,
  onToggle,
  disclosureFrameTestID,
  confirmedIndicator = false,
  indicatorIcon = 'checkmark',
}: {
  confirmedIndicator?: boolean;
  indicatorIcon?: 'checkmark' | 'hardware-chip-outline';
  title: string;
  count?: number;
  testID?: string;
  countTestID?: string;
  countSuffix?: string;
  countText?: string;
  countAccessory?: ReactNode;
  variant?: 'default' | 'board' | 'lane' | 'compact' | 'quiet' | 'small';
  actionLabel?: string;
  onAction?: () => void;
  extraAction?: { label: string; onPress(): void };
  expanded?: boolean;
  onToggle?: () => void;
  disclosureFrameTestID?: string;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const board = variant === 'board';
  const counted = countText ?? (countSuffix ? `${count}${countSuffix}` : count);
  const toggleLabel = translate(expanded ? 'cards:collapse' : 'cards:expand');
  if (variant === 'compact' && onToggle) return <CompactTouchTarget testID={testID} accessibilityRole="button"
    accessibilityLabel={`${title} ${toggleLabel}`} accessibilityState={{ expanded }} onPress={onToggle}
    frameStyle={styles.compactFrame} surfaceStyle={styles.compactRow}>
    {confirmedIndicator ? <View style={styles.compactCheckColumn}><Ionicons name={indicatorIcon} size={t.iconSize.compact} color={t.colors.statusCompleted} /></View> : null}
    <Text style={styles.compactTitle} numberOfLines={1}>{title}</Text>
    <View style={styles.compactDisclosure}>
      <DisclosureIcon expanded={expanded === true} color={t.colors.textMuted} size={t.iconSize.compact} />
    </View>
  </CompactTouchTarget>;
  if (variant === 'lane') return <Text testID={testID} numberOfLines={1} accessibilityRole="header" style={[styles.title, styles.countedTitle]}>
    {title + (count !== undefined ? ' ' : '')}{count !== undefined ? <Text testID={countTestID}>{countText ?? (countSuffix ? `${count}${countSuffix}` : translate('cards:count', { count }))}</Text> : null}
  </Text>;
  if (variant === 'quiet' && onToggle) return <TouchableOpacity testID={testID} accessibilityRole="button"
    accessibilityLabel={`${title}${count !== undefined ? `, ${counted}` : ''}, ${toggleLabel}`}
    accessibilityState={{ expanded }} style={styles.row} onPress={onToggle}>
    <Text numberOfLines={1} style={styles.quietTitle}>{title}</Text>
    {count !== undefined ? <Text testID={countTestID} style={styles.quietCount}>{counted}</Text> : null}
    <View testID={disclosureFrameTestID} style={styles.disclosureFrame}>
      <DisclosureIcon expanded={expanded === true} color={t.colors.textMuted} size={t.iconSize.compact} />
    </View>
  </TouchableOpacity>;
  if (variant === 'quiet') return <Text testID={testID} numberOfLines={1} accessibilityRole="header" style={styles.quietTitle}>{title}</Text>;
  if (onToggle) return (
    <TouchableOpacity testID={testID} accessibilityRole="button"
      accessibilityLabel={`${title} ${toggleLabel}`}
      accessibilityState={{ expanded }} style={[styles.row, count !== undefined && styles.countedRow]} onPress={onToggle}>
      <Text style={[styles.title, count !== undefined ? styles.countedTitle : styles.flexibleTitle, variant === 'small' && styles.smallTitle]}>{title}</Text>
      {count !== undefined ? countAccessory ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs, marginRight: 'auto' }}><Text testID={countTestID} style={styles.count}>{counted}</Text>{countAccessory}</View>
        : <Text testID={countTestID} style={styles.count}>{counted}</Text> : null}
      <View testID={disclosureFrameTestID} style={styles.disclosureFrame}>
        <DisclosureIcon expanded={expanded === true} color={t.colors.textMuted} size={t.iconSize.compact} />
      </View>
    </TouchableOpacity>
  );
  return (
    <View testID={testID} style={[styles.row, count !== undefined && styles.countedRow, board && styles.boardRow]}>
      <Text numberOfLines={board ? 1 : undefined} style={[styles.title, count !== undefined ? styles.countedTitle : styles.flexibleTitle, board && styles.boardTitle]}>{title}</Text>
      {count !== undefined ? <Text testID={countTestID} style={styles.count}>{counted}</Text> : null}
      {onAction && actionLabel ? (
        <TouchableOpacity accessibilityRole="button" style={styles.action} onPress={onAction}>
          <Text style={styles.link}>{actionLabel}</Text>
        </TouchableOpacity>
      ) : null}
      {extraAction ? (
        <TouchableOpacity accessibilityRole="button" style={styles.action} onPress={extraAction.onPress}>
          <Text style={styles.link}>{extraAction.label}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    row: { minHeight: planner.minHeight.context, flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
    compactFrame: { alignSelf: 'stretch' },
    compactRow: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: 0 },
    compactCheckColumn: { width: t.hitTarget.min, height: t.hitTarget.min, alignItems: 'center', justifyContent: 'center' },
    compactTitle: { flex: 1, ...t.foundation.typography.body, fontWeight: '600', color: t.colors.textSecondary },
    compactDisclosure: { width: planner.actionColumn, height: planner.actionColumn, alignItems: 'center', justifyContent: 'center' },
    title: { color: t.colors.textPrimary, ...planner.typography.section },
    smallTitle: { ...t.foundation.typography.meta, fontWeight: '600', color: t.colors.textSecondary },
    quietTitle: { ...planner.typography.meta, color: t.colors.textMuted },
    quietCount: { ...planner.typography.meta, color: t.colors.textSecondary, fontVariant: ['tabular-nums'], marginRight: 'auto' },
    flexibleTitle: { flex: 1 },
    countedRow: { alignItems: 'baseline', gap: t.uiSpacing.sm },
    countedTitle: { flexGrow: 0, flexBasis: 'auto', flexShrink: 1 },
    boardTitle: { flexBasis: 'auto' },
    boardRow: { minHeight: planner.typography.section.lineHeight },
    count: { color: t.colors.textSecondary, ...planner.typography.meta, marginRight: 'auto' },
    disclosureFrame: { width: planner.actionColumn, height: planner.actionColumn, alignItems: 'center', justifyContent: 'center' },
    action: { minWidth: planner.actionColumn, minHeight: planner.actionColumn, justifyContent: 'center', alignItems: 'center' },
    link: { color: t.colors.accent, ...planner.typography.label },
  });
}
