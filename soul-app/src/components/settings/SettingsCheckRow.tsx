import { useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTokens, type DesignTokens } from '../../theme';

/** One choice of a multi-check list. The whole row toggles; a locked row keeps its value and stays focusable. */
export function SettingsCheckRow({ label, checked, onPress, disabled = false, divider = true, testID }: {
  label: string; checked: boolean; onPress(): void; disabled?: boolean; divider?: boolean; testID?: string;
}) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const row = useRef<View>(null);
  const press = disabled ? undefined : onPress;
  // react-native-web은 aria-disabled를 prop으로 주면 행을 꺼 초점을 잃는다. 웹에는 속성만 직접 단다.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = row.current as unknown as Element | null;
    if (disabled) node?.setAttribute('aria-disabled', 'true'); else node?.removeAttribute('aria-disabled');
  }, [disabled]);
  const webProps = Platform.OS === 'web' ? {
    'aria-checked': checked,
    onKeyDownCapture: (event: { key: string; preventDefault(): void; stopPropagation(): void }) => {
      if (event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      press?.();
    },
  } : {};
  return <TouchableOpacity {...(webProps as object)} ref={row} testID={testID} accessibilityRole="checkbox" accessibilityLabel={label}
    accessibilityState={{ checked, disabled }} onPress={press} style={[styles.row, !divider && styles.last, disabled && styles.locked]}>
    <View style={[styles.box, checked && styles.checked]}>
      {checked ? <Ionicons name="checkmark" size={t.foundation.typography.label.fontSize} color={t.colors.accentText} /> : null}
    </View>
    <Text numberOfLines={1} style={styles.label}>{label}</Text>
  </TouchableOpacity>;
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, minHeight: t.hitTarget.min, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
    last: { borderBottomWidth: 0 },
    locked: { opacity: 0.45 },
    box: { width: t.iconSize.prominent, height: t.iconSize.prominent, borderRadius: t.radius.mark, borderWidth: 1, borderColor: t.colors.textPlaceholder, alignItems: 'center', justifyContent: 'center' },
    checked: { backgroundColor: t.colors.accent, borderColor: t.colors.accent },
    label: { ...t.foundation.typography.body, flex: 1, minWidth: 0, color: t.colors.textPrimary },
  });
}
