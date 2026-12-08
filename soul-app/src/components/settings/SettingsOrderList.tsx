import Ionicons from '@expo/vector-icons/Ionicons';
import { Text, View } from 'react-native';

import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { SettingsAction, useSettingsFormStyles } from './SettingsFormParts';

export interface SettingsOrderRow {
  name: string;
  labels: { up: string; down: string; remove: string };
  content: React.ReactNode;
  /** This row stays in the list. */
  fixed?: boolean;
}

/**
 * Prioritized rows: the caller draws each row's fields; the list owns moving,
 * removing and adding, including which of them are unavailable.
 */
export function SettingsOrderList({ rows, disabled, maximum, addLabel, addAccessibilityLabel, addTestID, onAdd, onMove, onRemove }: {
  rows: SettingsOrderRow[];
  disabled: boolean;
  maximum?: number;
  addLabel: string;
  addAccessibilityLabel?: string;
  addTestID: string;
  onAdd(): void;
  onMove(index: number, delta: -1 | 1): void;
  onRemove(index: number): void;
}) {
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const button = (label: string, icon: React.ComponentProps<typeof Ionicons>['name'], locked: boolean, onPress: () => void) =>
    <GlassButton iconOnly size="compact" borderRadius={t.foundation.radius.capsule} accessibilityLabel={label} disabled={disabled || locked} onPress={onPress}>
      {({ contentColor }) => <Ionicons name={icon} size={t.iconSize.standard} color={contentColor}/>}
    </GlassButton>;
  return <View style={{ gap: t.spacing.lg }}>
    {rows.map((row, index) => <View key={index} testID="settings-order-row" style={{ gap: t.spacing.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs }}>
        <Text style={[styles.heading, styles.grow]}>{row.name}</Text>
        {button(row.labels.up, 'arrow-up', index === 0, () => onMove(index, -1))}
        {button(row.labels.down, 'arrow-down', index === rows.length - 1, () => onMove(index, 1))}
        {button(row.labels.remove, 'trash-outline', Boolean(row.fixed), () => onRemove(index))}
      </View>
      {row.content}
    </View>)}
    <View style={styles.actions}>
      <SettingsAction testID={addTestID} label={addLabel} accessibilityLabel={addAccessibilityLabel}
        disabled={disabled || (maximum !== undefined && rows.length >= maximum)} onPress={onAdd}/>
    </View>
  </View>;
}

export function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] {
  const next = [...items];
  [next[index], next[index + delta]] = [next[index + delta]!, next[index]!];
  return next;
}
