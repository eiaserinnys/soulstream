import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View, useWindowDimensions, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import { useTextInputContentHeight } from '../chat/useTextInputContentHeight';
import { DisclosureIcon } from '../DisclosureIcon';
import { WrappedText } from './context/contextText';
import { useTokens, type DesignTokens } from '../../theme';

/**
 * Form parts shared by the settings screens that list items and edit one of
 * them (recurring jobs, persistent agent sessions). One implementation, one
 * style table: a screen only supplies content.
 */
export function useSettingsFormStyles() {
  const t = useTokens();
  return useMemo(() => makeStyles(t), [t]);
}

export function SettingsInput({ label, labelStyle, variant, presentation = 'default', locked = false, trailing, inputRef, inputStyle, ...props }: { label: string; labelStyle?: StyleProp<TextStyle>; inputStyle?: StyleProp<TextStyle>; variant?: 'chat' | 'code'; presentation?: 'default' | 'manuscript'; inputRef?: React.Ref<TextInput>;
  /** 지금은 고칠 수 없는 칸. 모양은 그대로 두고 바탕과 글만 흐리게 한다. */ locked?: boolean;
  /** 칸 안 오른쪽 끝의 행 조작. 칸의 폭은 다른 칸과 같다. */ trailing?: React.ReactNode } & React.ComponentProps<typeof TextInput>) {
  const t = useTokens(); const styles = useSettingsFormStyles();
  const [focused, setFocused] = useState(false);
  const { fontScale } = useWindowDimensions();
  const chatTypography = variant === 'chat'
    ? { fontSize: t.chatFontSize.body, lineHeight: t.chatFontSize.body * t.lineHeightRatio }
    : undefined;
  const codeTypography = variant === 'code' && (props.value ?? props.defaultValue ?? '') !== ''
    ? { ...t.foundation.typography.mono, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }
    : undefined;
  const baseLineHeight = variant === 'chat'
    ? t.chatFontSize.body * t.lineHeightRatio
    : (codeTypography ?? t.foundation.typography.body).lineHeight;
  const lineHeight = baseLineHeight * fontScale;
  const measurement = useTextInputContentHeight(props.multiline ? props.value ?? '' : '', lineHeight);
  const singleLine = Math.max(t.hitTarget.min, lineHeight + t.spacing.sm * 2 + styles.input.borderWidth * 2);
  const height = Math.max(singleLine, props.value ? measurement.contentHeight + styles.input.borderWidth * 2 : 0);
  const expanded = height > singleLine;
  const showLabel = label.length > 0;
  const codeInputProps = variant === 'code'
    ? { autoCapitalize: 'none' as const, autoCorrect: false, spellCheck: false, keyboardType: 'ascii-capable' as const }
    : undefined;
  const input = <TextInput {...codeInputProps} {...props} editable={locked ? false : props.editable} accessibilityLabel={props.accessibilityLabel ?? label}
    ref={props.multiline ? measurement.ref : inputRef} onContentSizeChange={props.multiline ? measurement.onContentSizeChange : undefined}
    scrollEnabled={props.multiline ? false : undefined} onFocus={event => { setFocused(true); props.onFocus?.(event); }} onBlur={event => { setFocused(false); props.onBlur?.(event); }}
    style={[styles.input, chatTypography, codeTypography, variant === 'chat' && presentation === 'manuscript' && { borderColor: t.persistentSession.line }, variant === 'chat' && Platform.OS === 'web' ? { outlineStyle: 'solid', outlineWidth: 0 } : undefined, props.multiline && { height, paddingVertical: expanded ? t.spacing.sm : (singleLine - lineHeight - styles.input.borderWidth * 2) / 2, textAlignVertical: expanded ? 'top' : 'center' }, focused && { borderColor: t.colors.accent, backgroundColor: t.colors.accentTint }, locked && styles.inputLocked, trailing ? { paddingRight: t.hitTarget.min } : undefined, inputStyle]}
    placeholderTextColor={t.colors.textPlaceholder} />;
  return <View>{showLabel ? <Text style={[styles.label, chatTypography, labelStyle]}>{label}</Text> : null}
    {trailing ? <View>{input}<View style={styles.inputTrailing}>{trailing}</View></View> : input}
  </View>;
}

/** `busy`는 단추 안에 진행 표시를, `blocked`는 흐림만 입는다. 둘 다 누름을 무시할 뿐 단추를 끄지 않아 초점이 남는다. */
export function SettingsAction({ label, onPress, onBlockedPress, disabled, blocked = false, busy = false, primary = false, testID, accessibilityLabel, actionRef }: { label: string; onPress(): void; /** 막힌 동안 누르면 불린다. 요청은 보내지 않고 문제 칸으로 초점을 보내는 데 쓴다. */ onBlockedPress?(): void; disabled?: boolean; blocked?: boolean; busy?: boolean; primary?: boolean; testID?: string; accessibilityLabel?: string; actionRef?: React.Ref<View> }) {
  const t = useTokens(); const styles = useSettingsFormStyles();
  const ignored = busy || blocked;
  const button = useRef<View>(null);
  useImperativeHandle(actionRef, () => button.current as View, []);
  // react-native-web은 aria-disabled를 prop으로 주면 단추를 꺼 초점을 잃는다. 웹에는 속성만 직접 단다.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = button.current as unknown as Element | null;
    if (blocked) node?.setAttribute('aria-disabled', 'true'); else node?.removeAttribute('aria-disabled');
  }, [blocked]);
  return <TouchableOpacity ref={button} testID={testID} accessibilityRole="button" aria-busy={busy || undefined} accessibilityLabel={accessibilityLabel ?? (busy ? label : undefined)} accessibilityState={ignored ? { busy: busy || undefined, disabled: blocked || undefined } : undefined} disabled={disabled ?? (onBlockedPress ? false : undefined)} onPress={busy ? undefined : blocked ? onBlockedPress : onPress} style={[styles.action, primary && styles.actionPrimary, (disabled || blocked) && styles.disabled]}>
    <Text style={[styles.actionText, primary && styles.actionTextPrimary, busy && styles.actionTextBusy]}>{label}</Text>
    {busy ? <ActivityIndicator size="small" color={primary ? t.colors.accentText : t.colors.accent} style={StyleSheet.absoluteFill} /> : null}
  </TouchableOpacity>;
}

export function SettingsNotice({ text }: { text: string }) {
  const styles = useSettingsFormStyles();
  return <Text style={styles.help}>{text}</Text>;
}

/** List head: title and help on the left, its actions on the right. */
export function SettingsListHeader({ title, help, children }: { title: string; /** 없으면 제목만 선다. */ help?: string; children: React.ReactNode }) {
  const styles = useSettingsFormStyles();
  return <View style={styles.headerRow}>
    <View style={styles.grow}><Text style={styles.heading}>{title}</Text>{help ? <Text style={styles.help}>{help}</Text> : null}</View>
    <View style={styles.actions}>{children}</View>
  </View>;
}

/** The whole row is one touch target: name, detail line and a disclosure mark. */
export function SettingsListRow({ title, detail, expanded, onPress, disabled = false, testID, accessibilityLabel, divider = true, style, identifierTitle = false, badge, trailing, detailLines, detailStyle, leading, selected, metaLines, wrapDetail = false, rowRef }: { title: string; /** 배열은 식별자 값들이다. 고정폭으로 쓴다. */ detail?: string | readonly string[]; /** 주면 이동이 아니라 아래를 펼치는 행이다. */ expanded?: boolean; onPress(): void; disabled?: boolean; testID?: string; accessibilityLabel?: string; divider?: boolean; style?: StyleProp<ViewStyle>; /** 이름이 식별자 값이면 고정폭 한 줄로 쓴다. */ identifierTitle?: boolean; /** 이름과 같은 줄에 서는 상태 표시. */ badge?: React.ReactNode; /** 행 끝 표시 앞의 짧은 값. */ trailing?: React.ReactNode; detailLines?: number; detailStyle?: TextStyle; leading?: React.ReactNode; selected?: boolean; /** 이름 아래의 보조 줄들. 각각 meta 크기 한 줄로 줄인다. */ metaLines?: readonly string[]; /** 설명 글을 어절 단위로 줄바꿈한다. */ wrapDetail?: boolean; rowRef?: React.Ref<View> }) {
  const styles = useSettingsFormStyles();
  const DetailText = wrapDetail ? WrappedText : Text;
  const name = <Text numberOfLines={identifierTitle || badge || metaLines ? 1 : undefined} style={[styles.body, identifierTitle && styles.monoName, badge ? styles.shrink : undefined]}>{title}</Text>;
  return <TouchableOpacity ref={rowRef} testID={testID} style={[styles.listRow, divider === false && styles.listRowNoDivider, selected !== undefined && styles.listRowSelectable, selected && styles.listRowSelected, style]} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={expanded !== undefined ? { expanded } : selected !== undefined ? { selected } : undefined} aria-expanded={expanded}>{leading}<View style={styles.grow}>{badge ? <View style={styles.titleLine}>{name}<View>{badge}</View></View> : name}{detail === undefined ? null : typeof detail === 'string' ? <DetailText numberOfLines={detailLines} style={[styles.help, detailStyle]}>{detail}</DetailText> : <SettingsValueLine values={detail} identifier selectable />}{metaLines?.map((line, index) => <Text key={index} numberOfLines={1} style={styles.meta}>{line}</Text>)}</View>{trailing}{expanded === undefined ? <Text style={styles.disclosure}>›</Text> : <DisclosureIcon expanded={expanded} />}</TouchableOpacity>;
}

/** 값 여럿을 가운뎃점으로 잇고, 배열인 값은 쉼표로 잇는다. 좁으면 점이나 쉼표 뒤에서만 줄이 넘어간다. */
export function SettingsValueLine({ values, identifier = false, selectable, testID }: { values: readonly (string | readonly string[])[]; identifier?: boolean; selectable?: boolean; testID?: string }) {
  const styles = useSettingsFormStyles();
  const pieces = values.flatMap((value, index) => {
    const names = typeof value === 'string' ? [value] : value;
    const end = index < values.length - 1 ? '\u00a0·\u00a0' : '';
    return names.map((name, at) => name + (at < names.length - 1 ? ',\u00a0' : end));
  });
  return <View testID={testID} style={styles.valueLine}>
    {pieces.map((piece, index) => <Text key={index} selectable={selectable} style={[styles.help, identifier && styles.identifier]}>{piece}</Text>)}
  </View>;
}

export function SettingsField({ label, trailing, children }: { label: string; /** 이름표 줄 오른쪽 끝에 서는 것. */ trailing?: React.ReactNode; children: React.ReactNode }) {
  const styles = useSettingsFormStyles();
  return <View>{trailing ? <SettingsLabelRow label={label} trailing={trailing}/> : <Text style={styles.label}>{label}</Text>}{children}</View>;
}

/** 이름표 줄. 긴 이름표는 어절 단위로 줄바꿈하고 오른쪽 것을 밀거나 덮지 않는다. */
export function SettingsLabelRow({ label, trailing }: { label: string; trailing: React.ReactNode }) {
  const styles = useSettingsFormStyles();
  return <View style={styles.labelRow}><WrappedText style={[styles.label, styles.labelRowText]}>{label}</WrappedText>{trailing}</View>;
}

/** A value the user can read but not edit. */
export function SettingsReadOnlyField({ label, value, identifier = false }: { label: string; value: string; identifier?: boolean }) {
  const styles = useSettingsFormStyles();
  return <SettingsField label={label}><Text selectable style={[styles.body, identifier && styles.identifier]}>{value}</Text></SettingsField>;
}

/** One editor group: a heading and its fields. */
export function SettingsFormGroup({ title, children, inset = true, testID }: { title?: string; children: React.ReactNode; inset?: boolean; testID?: string }) {
  const styles = useSettingsFormStyles();
  return <View testID={testID} style={[styles.group, !inset && { padding: 0 }]}>{title ? <Text style={styles.heading}>{title}</Text> : null}{children}</View>;
}

export function SettingsToggleRow({ label, value, onValueChange, disabled, testID, help, meta, error, divider = true, accessibilityLabel = label, firstLine, identifierLabel, blocked }: {
  label: string;
  accessibilityLabel?: string;
  value: boolean;
  onValueChange(value: boolean): void;
  disabled?: boolean;
  testID?: string;
  help?: string;
  /** 이름 아래에 서는 시각 같은 보조 줄. 안내보다 작은 meta 꼴이다. */
  meta?: string;
  /** 이름 아래에 서는 오류 글. 읽기 실패의 오류 글과 같은 색·꼴이다. */
  error?: string;
  divider?: boolean;
  /** 이름과 안내가 여러 줄로 넘어가는 행. 어절 단위로 줄바꿈하고 스위치는 이름 첫 줄의 가운데에 선다. */
  firstLine?: boolean;
  /** 이름이 식별자 값이면 고정폭으로 쓴다. */
  identifierLabel?: boolean;
  /** 다른 쓰기가 진행 중. 누름을 무시하고 흐리게 하되 초점은 남긴다. */
  blocked?: boolean;
}) {
  const styles = useSettingsFormStyles();
  const input = useRef<Switch>(null);
  // react-native-web의 Switch는 accessibilityState를 안의 입력에 전하지 않고, disabled는 초점을 잃게 한다.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = input.current as unknown as Element | null;
    if (blocked) node?.setAttribute('aria-disabled', 'true'); else node?.removeAttribute('aria-disabled');
  }, [blocked]);
  return <SettingsControlRow label={label} help={help} meta={meta} error={error} divider={divider} firstLine={firstLine} identifierLabel={identifierLabel}>
    <View style={blocked ? styles.disabled : undefined}>
      <Switch ref={input} accessibilityLabel={accessibilityLabel} accessibilityState={blocked ? { disabled: true } : undefined} testID={testID} value={value} disabled={disabled}
        onValueChange={blocked ? () => undefined : onValueChange} />
    </View>
  </SettingsControlRow>;
}

/** The toggle row's frame with a short number field in place of the switch. */
export function SettingsNumberRow({ label, ...input }: { label: string; accessibilityLabel: string } & React.ComponentProps<typeof TextInput>) {
  const t = useTokens();
  return <SettingsControlRow label={label} labelLines={1} divider={false}>
    <View style={{ width: t.hitTarget.min * 2 }}><SettingsInput keyboardType="number-pad" {...input} label="" /></View>
  </SettingsControlRow>;
}

/** The name on the left, its control at the row's end. */
function SettingsControlRow({ label, labelLines, help, meta, error, divider, firstLine, identifierLabel, children }: { label: string; labelLines?: number; help?: string; meta?: string; error?: string; divider: boolean; firstLine?: boolean; identifierLabel?: boolean; children: React.ReactNode }) {
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const { fontScale } = useWindowDimensions();
  const lineHeight = t.foundation.typography.body.lineHeight * fontScale;
  const words = firstLine ? { lineBreakStrategyIOS: 'hangul-word' as const } : undefined;
  return <View style={[styles.listRow, divider === false && styles.listRowNoDivider, firstLine && { alignItems: 'flex-start', paddingVertical: Math.max(t.spacing.sm, (t.hitTarget.min - lineHeight) / 2) }]}>
    <View style={styles.grow}>
      <Text {...words} numberOfLines={labelLines} style={[styles.body, identifierLabel && styles.identifier, firstLine && keepWords]}>{label}</Text>
      {help ? <Text {...words} style={[styles.help, firstLine && keepWords]}>{help}</Text> : null}
      {meta ? <Text {...words} style={[styles.meta, firstLine && keepWords]}>{meta}</Text> : null}
      {error ? <Text accessibilityRole="alert" lineBreakStrategyIOS="hangul-word"
        style={[styles.errorHelp, Platform.OS === 'web' ? ({ wordBreak: 'keep-all' } as TextStyle) : undefined]}>{error}</Text> : null}
    </View>
    {firstLine ? <View style={{ height: lineHeight, justifyContent: 'center' }}>{children}</View> : children}
  </View>;
}

const keepWords = Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as TextStyle) : undefined;

/** Two fields side by side beside the settings sidebar, stacked on a phone. */
export function SettingsFieldPair({ sideBySide, children }: { sideBySide: boolean; children: [React.ReactNode, React.ReactNode] }) {
  const t = useTokens();
  return <View style={{ flexDirection: sideBySide ? 'row' : 'column', alignItems: sideBySide ? 'flex-start' : 'stretch', gap: t.spacing.sm }}>
    {children.map((child, index) => <View key={index} style={sideBySide ? { flex: 1, minWidth: 0 } : undefined}>{child}</View>)}
  </View>;
}

/** Props of the scroll page that holds a settings list or editor; a hidden page stays mounted. */
export function settingsPanelPage(t: DesignTokens, hidden: boolean) {
  return {
    style: { flex: 1, minHeight: 0, display: hidden ? 'none' as const : 'flex' as const },
    accessibilityElementsHidden: hidden,
    importantForAccessibility: hidden ? 'no-hide-descendants' as const : 'auto' as const,
    contentContainerStyle: { padding: t.foundation.pageInset, gap: t.spacing.md },
    keyboardShouldPersistTaps: 'handled' as const,
  };
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    block: { gap: t.spacing.sm },
    editor: { paddingBottom: t.spacing.xl, gap: t.spacing.md },
    group: { padding: t.cardLayout.padding, gap: t.spacing.md },
    headerRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.spacing.sm },
    grow: { flex: 1, minWidth: 0 },
    titleLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: t.spacing.sm, rowGap: t.spacing.xxs },
    shrink: { flexShrink: 1, minWidth: 0 },
    heading: { ...t.foundation.typography.body, fontWeight: '700', color: t.colors.textPrimary },
    label: { ...t.foundation.typography.body, color: t.colors.textSecondary, marginBottom: t.spacing.xs },
    labelRow: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
    labelRowText: { flex: 1, minWidth: 0, marginBottom: 0 },
    help: { ...t.foundation.typography.body, color: t.colors.textMuted },
    meta: { ...t.foundation.typography.meta, color: t.colors.textSecondary },
    errorHelp: { ...t.foundation.typography.body, color: t.colors.errorText },
    error: { ...t.foundation.typography.body, color: t.colors.error },
    listRow: { flexDirection: 'row', gap: t.spacing.sm, alignItems: 'center', minHeight: t.hitTarget.min, paddingVertical: t.spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
    listRowNoDivider: { borderBottomWidth: 0 },
    listRowSelectable: { paddingHorizontal: t.spacing.sm },
    listRowSelected: { backgroundColor: t.colors.accentTint },
    body: { ...t.foundation.typography.body, color: t.colors.textPrimary },
    identifier: { ...t.foundation.typography.mono, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
    monoName: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
    disclosure: { color: t.colors.textMuted, fontSize: t.iconSize.standard },
    valueLine: { flexDirection: 'row', flexWrap: 'wrap' },
    input: { minHeight: t.hitTarget.min, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, borderRadius: t.radius.floor, color: t.colors.textPrimary, paddingHorizontal: t.spacing.sm, paddingVertical: t.spacing.sm, ...t.foundation.typography.body },
    inputLocked: { color: t.colors.textMuted, backgroundColor: t.colors.surfaceMuted },
    inputTrailing: { position: 'absolute', right: 0, top: 0, bottom: 0, justifyContent: 'center' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm },
    action: { minHeight: t.hitTarget.min, justifyContent: 'center', alignItems: 'center', paddingHorizontal: t.spacing.md, borderRadius: t.radius.capsule, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border },
    actionPrimary: { backgroundColor: t.colors.accent, borderColor: t.colors.accent },
    actionText: { ...t.foundation.typography.body, color: t.colors.textPrimary, fontWeight: '700' },
    actionTextPrimary: { color: t.colors.accentText },
    actionTextBusy: { opacity: 0 },
    disabled: { opacity: 0.45 },
  });
}
