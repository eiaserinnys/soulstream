import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { focusElement } from './agents/agentParts';
import { SettingsAction, useSettingsFormStyles } from './SettingsFormParts';

export interface SettingsOrderRow {
  name: string;
  /** 이름이 식별자 값이면 고정폭으로 그린다. */
  identifierName?: boolean;
  labels: { up: string; down: string; remove: string };
  content: React.ReactNode;
  /** This row stays in the list. */
  fixed?: boolean;
}

/**
 * Prioritized rows: the caller draws each row's fields; the list owns moving,
 * removing and adding, including which of them are unavailable.
 */
export function SettingsOrderList({ rows, layout = 'inline', disabled, maximum, addBlocked, addLabel, addAccessibilityLabel, addTestID, onAdd, onMove, onRemove }: {
  rows: SettingsOrderRow[];
  /** inline은 이름 줄 끝에 단추를 두고 내용을 그 아래에 놓는다. stacked는 이름과 내용을 왼쪽 한 칸에 쌓고 단추를 오른쪽에 두며 단추 가운데를 이름 첫 줄에 맞춘다. */
  layout?: 'inline' | 'stacked';
  disabled: boolean;
  maximum?: number;
  /** 추가를 지금 받지 못할 때. 초점은 남기고 누름만 무시하며 접근성에 꺼짐으로 알린다. */
  addBlocked?: boolean;
  addLabel: string;
  addAccessibilityLabel?: string;
  addTestID: string;
  onAdd(): void;
  onMove(index: number, delta: -1 | 1): void;
  onRemove(index: number): void;
}) {
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const removeHolders = useRef<(View | null)[]>([]);
  const addButton = useRef<View>(null);
  const removedAt = useRef<number | null>(null);
  useEffect(() => {
    if (removedAt.current === null) return;
    const index = removedAt.current;
    removedAt.current = null;
    if (!rows.length) focusElement(addButton);
    else focusRemoveButton(removeHolders.current[Math.min(index, rows.length - 1)] ?? null);
  }, [rows.length]);
  const button = (label: string, icon: React.ComponentProps<typeof Ionicons>['name'], locked: boolean, onPress: () => void) =>
    <GlassButton iconOnly size="compact" borderRadius={t.foundation.radius.capsule} accessibilityLabel={label} disabled={disabled || locked} onPress={onPress}>
      {({ contentColor }) => <Ionicons name={icon} size={t.iconSize.standard} color={contentColor}/>}
    </GlassButton>;
  const name = (row: SettingsOrderRow, grow: boolean) => <Text style={[styles.heading, row.identifierName && styles.monoName, grow && styles.grow]}>{row.name}</Text>;
  const buttons = (row: SettingsOrderRow, index: number) => <>
    {button(row.labels.up, 'arrow-up', index === 0, () => onMove(index, -1))}
    {button(row.labels.down, 'arrow-down', index === rows.length - 1, () => onMove(index, 1))}
    <View ref={holder => { removeHolders.current[index] = holder; }}>
      {button(row.labels.remove, 'trash-outline', Boolean(row.fixed), () => { removedAt.current = index; onRemove(index); })}
    </View>
  </>;
  const stackedOffset = Math.max(0, (t.hitTarget.min - (StyleSheet.flatten(styles.heading).lineHeight ?? 0)) / 2);
  return <View style={{ gap: t.spacing.lg }}>
    {rows.map((row, index) => layout === 'stacked'
      ? <View key={index} testID="settings-order-row" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: t.spacing.xs }}>
        <View style={[styles.grow, { gap: t.spacing.xs, paddingTop: stackedOffset }]}>
          {name(row, false)}
          {row.content}
        </View>
        <View style={{ flexDirection: 'row', gap: t.spacing.xs }}>{buttons(row, index)}</View>
      </View>
      : <View key={index} testID="settings-order-row" style={{ gap: t.spacing.sm }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs }}>
          {name(row, true)}
          {buttons(row, index)}
        </View>
        {row.content}
      </View>)}
    <View style={styles.actions}>
      <SettingsAction actionRef={addButton} testID={addTestID} label={addLabel} accessibilityLabel={addAccessibilityLabel}
        disabled={disabled || (maximum !== undefined && rows.length >= maximum)} blocked={addBlocked} onPress={onAdd}/>
    </View>
  </View>;
}

/** 컴팩트 아이콘 단추는 참조를 받지 못하므로 웹에서는 감싼 칸 안의 단추를 찾아 초점을 준다. */
export function focusRemoveButton(holder: View | null) {
  if (Platform.OS === 'web') (holder as unknown as HTMLElement | null)?.querySelector('button')?.focus();
  else focusElement({ current: holder });
}

export function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] {
  const next = [...items];
  [next[index], next[index + delta]] = [next[index + delta]!, next[index]!];
  return next;
}
