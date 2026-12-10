import { useEffect, useMemo, useRef, type Ref } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View, type TextStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTokens, type DesignTokens } from '../../theme';

/** One choice of a multi-check list. The whole row toggles; a locked row keeps its value and stays focusable. */
export function SettingsCheckRow({ label, help, checked, onPress, disabled = false, divider = true, testID, identifierLabel = false, identifierPart, multilineLabel = false, rowRef }: {
  rowRef?: Ref<View>;
  multilineLabel?: boolean;
  identifierPart?: string;
  /** 라벨이 식별자 값이면 고정폭으로 쓴다. */ identifierLabel?: boolean;
  label: string; /** 라벨 아래 한 줄 설명. 없으면 라벨만 선다. */ help?: string; checked: boolean; onPress(): void; disabled?: boolean; divider?: boolean; testID?: string;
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
  return <TouchableOpacity {...(webProps as object)} ref={node => { row.current = node; if (typeof rowRef === 'function') rowRef(node); else if (rowRef) rowRef.current = node; }} testID={testID} accessibilityRole="checkbox" accessibilityLabel={label}
    accessibilityState={{ checked, disabled }} onPress={press} style={[styles.row, help ? styles.helped : undefined, !divider && styles.last, disabled && styles.locked]}>
    <View style={[styles.box, checked && styles.checked]}>
      {checked ? <Ionicons name="checkmark" size={t.foundation.typography.label.fontSize} color={t.colors.accentText} /> : null}
    </View>
    <View style={styles.text}>
      <Text numberOfLines={multilineLabel ? undefined : 1} lineBreakStrategyIOS="hangul-word" style={[styles.label, identifierLabel && styles.identifier,
        multilineLabel && Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as TextStyle) : undefined]}>{identifierPart && label.includes(identifierPart) ? <>
        {label.split(identifierPart)[0]}<Text style={styles.identifier}>{identifierPart}</Text>{label.split(identifierPart).slice(1).join(identifierPart)}
      </> : label}</Text>
      {help ? <Text style={styles.help}>{help}</Text> : null}
    </View>
  </TouchableOpacity>;
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, minHeight: t.hitTarget.min, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
    helped: { paddingVertical: t.spacing.sm },
    last: { borderBottomWidth: 0 },
    locked: { opacity: 0.45 },
    box: { width: t.iconSize.prominent, height: t.iconSize.prominent, borderRadius: t.radius.mark, borderWidth: 1, borderColor: t.colors.textPlaceholder, alignItems: 'center', justifyContent: 'center' },
    checked: { backgroundColor: t.colors.accent, borderColor: t.colors.accent },
    text: { flex: 1, minWidth: 0 },
    label: { ...t.foundation.typography.body, color: t.colors.textPrimary },
    help: { ...t.foundation.typography.body, color: t.colors.textMuted },
    identifier: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  });
}
