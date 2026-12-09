import { useTranslation } from 'react-i18next';
import { translate } from '../../i18n/appI18n';
import { useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, ScrollView, Text, TextInput, TouchableOpacity, View, type StyleProp, type TextStyle } from 'react-native';
import { useTokens } from '../../theme';
import { AppModalSurface } from '../AppModalSurface';
import { GlassButton } from '../GlassSurface';
import { SettingsInput } from './SettingsFormParts';
import { GroupedGlassRow, GroupedGlassSheet } from '../planner/GroupedGlassSheet';
import { cardStyles } from '../planner/Card.styles';

export interface SettingsOption { id: string; label: string; available?: boolean; reason?: string | null }

/** 설정의 고르기 시트 틀. 제목, 내용, 닫기 단추. */
export function SettingsPickerSheet({ title, onClose, textStyles, testID, closeTestID, children }: {
  title: string;
  onClose(): void;
  textStyles?: { heading: StyleProp<TextStyle>; body: StyleProp<TextStyle> };
  testID?: string;
  closeTestID?: string;
  children: ReactNode;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = textStyles ?? cardStyles(t);
  return <AppModalSurface visible modalId="modal_card_assignment" variant="expanded" presentationStyle="pageSheet" onRequestClose={onClose}>
    <View testID={testID} style={{ flex: 1, padding: t.cardLayout.padding, gap: t.spacing.md }}>
      <Text style={styles.heading}>{title}</Text>
      {children}
      <GlassButton testID={closeTestID} accessibilityLabel={translate('ui:common.close')} onPress={onClose}><Text style={styles.body}>{translate('ui:common.close')}</Text></GlassButton>
    </View>
  </AppModalSurface>;
}

export function SettingsOptionRow({ selected, options, onSelect, emptyLabel, label = translate('app-settings:settingsOptionRow.chooseAnItem'), variant, presentation = 'default', pickerMode = 'auto', stabilizePickerWidth = false, truncateSelected = false, minimumLabel, loading = false, disabled = false }: {
  selected: string; options: SettingsOption[]; onSelect(value: string): void; emptyLabel: string; label?: string;
  /** 선택지를 받는 중이면 고르기 단추 자리에 같은 높이의 진행 표시를 둔다. 저장된 값을 「목록에 없음」으로 보이지 않는다. */
  loading?: boolean;
  variant?: 'chat'; presentation?: 'default' | 'manuscript';
  pickerMode?: 'auto' | 'picker';
  /** 피커 폭을 가장 긴 선택지의 내용 폭에 고정한다. 보기를 바꿔도 줄 모양이 흔들리지 않는다. 기본 꺼짐. */
  stabilizePickerWidth?: boolean;
  truncateSelected?: boolean;
  minimumLabel?: string;
  disabled?: boolean;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const baseStyles = useMemo(() => cardStyles(t), [t]);
  const styles = variant === 'chat'
    ? { ...baseStyles, body: { ...baseStyles.body, fontSize: t.chatFontSize.body, lineHeight: t.chatFontSize.body * t.lineHeightRatio } }
    : baseStyles;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const items = selected && !options.some(option => option.id === selected) ? [...options, { id: selected, label: selected, available: false, reason: translate('app-settings:settingsOptionRow.theSavedValueIsntInTheList') }] : options;
  const selectedOption = items.find(option => option.id === selected);
  const description = (option: SettingsOption) => option.reason ?? (option.available === false ? translate('app-settings:settingsOptionRow.unavailable') : null);
  const choose = (id: string) => { onSelect(id); setOpen(false); setQuery(''); };
  const selectedText = <Text numberOfLines={truncateSelected ? 1 : undefined} style={truncateSelected ? [styles.body, { flexShrink: 1 }, minimumLabel && { position: 'absolute', left: 0, right: 0 }] : styles.body}>{selectedOption?.label ?? translate('app-settings:settingsOptionRow.chooseAnOption')}{selectedOption && description(selectedOption) ? ' · ' : ''}{selectedOption && description(selectedOption) ? <Text style={styles.meta}>{description(selectedOption)}</Text> : null}</Text>;
  const large = pickerMode === 'picker' || items.length > 5 || items.some(option => option.label.length > 24);
  if (loading) return <View>
    <GlassButton borderRadius={t.radius.floor} busy accessibilityLabel={translate('app-settings:settingsOptionRow.loadingValue1', { value1: label })} onPress={() => undefined}>
      <View style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Text style={[styles.body, { opacity: 0 }]}> </Text>
        <ActivityIndicator color={t.colors.accent} style={StyleSheet.absoluteFill} />
      </View>
    </GlassButton>
  </View>;
  if (!items.length) return <Text style={styles.body}>{emptyLabel}</Text>;
  const rows = items.filter(option => `${option.label} ${option.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <View>
    {large ? <GlassButton {...(variant === 'chat' ? { variant: presentation === 'manuscript' ? 'paper' as const : 'secondary' as const, size: 'compact' as const } : { borderRadius: t.radius.floor })} {...(truncateSelected ? { variant: 'paper' as const, padding: { horizontal: t.spacing.xs }, contentStyle: { justifyContent: 'space-between' as const } } : {})} accessibilityLabel={`${label}: ${selectedOption?.label ?? translate('app-settings:settingsOptionRow.noneSelected')}`} disabled={disabled} onPress={() => { setQuery(''); setOpen(true); }}>
      {stabilizePickerWidth ? <View style={{ alignItems: 'center' }}>
        {selectedText}
        {/* 모든 선택지 라벨을 높이 0으로 겹쳐 두어 첫 레이아웃부터 폭이 가장 긴 라벨을 따른다. 읽히지도 눌리지도 않는다. */}
        <View testID="settings-option-hidden-labels" aria-hidden accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ height: 0, overflow: 'hidden', alignItems: 'center' }}>
          {items.map(option => <Text key={option.id} numberOfLines={1} style={styles.body}>{option.label}</Text>)}
        </View>
      </View> : minimumLabel ? <View style={{ flexGrow: 1, flexShrink: 1, justifyContent: 'center' }}>
        <Text aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" numberOfLines={1} style={[styles.body, { opacity: 0 }]}>{minimumLabel}</Text>
        {selectedText}
      </View> : selectedText}
      {truncateSelected ? <Text aria-hidden accessibilityElementsHidden importantForAccessibility="no" style={styles.body}>⌄</Text> : null}
    </GlassButton> : <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.xs }}>
      {items.map(option => variant === 'chat'
        ? <GlassButton key={option.id} variant={presentation === 'manuscript' ? 'paper' : 'secondary'} size="compact"
            accessibilityLabel={`${label}: ${option.label}`} accessibilityState={{ selected: selected === option.id }}
            aria-pressed={selected === option.id} onPress={() => choose(option.id)}
            contentStyle={selected === option.id ? { backgroundColor: t.colors.accentTint } : undefined}>
            <Text style={styles.body}>{option.label}</Text>{description(option) ? <Text style={styles.meta}>{description(option)}</Text> : null}
          </GlassButton>
        : <TouchableOpacity key={option.id} accessibilityRole="button" accessibilityState={{ selected: selected === option.id }} onPress={() => choose(option.id)} style={{ minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, padding: t.spacing.sm, borderRadius: t.radius.capsule, borderWidth: StyleSheet.hairlineWidth, borderColor: selected === option.id ? t.colors.accent : t.colors.border, backgroundColor: selected === option.id ? t.colors.accentTint : t.colors.surfaceMuted }}><Text style={styles.body}>{option.label}</Text>{description(option) ? <Text style={styles.meta}>{description(option)}</Text> : null}</TouchableOpacity>)}
    </View>}
    {open ? <SettingsPickerSheet title={label} textStyles={styles} onClose={() => setOpen(false)}>
      {variant === 'chat'
        ? <SettingsInput variant="chat" label="" accessibilityLabel={translate('app-settings:settingsOptionRow.searchValue1', { value1: label })} placeholder={translate('app-settings:settingsOptionRow.search')} value={query} onChangeText={setQuery}/>
        : <TextInput accessibilityLabel={translate('app-settings:settingsOptionRow.searchValue1', { value1: label })} placeholder={translate('app-settings:settingsOptionRow.search')} value={query} onChangeText={setQuery} style={styles.input} placeholderTextColor={t.colors.textPlaceholder}/>}
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={variant === 'chat' ? false : undefined} style={{ flex: 1 }}>
        <GroupedGlassSheet>{rows.map(option => <GroupedGlassRow key={option.id} selected={option.id === selected} accessibilityLabel={[option.label, description(option)].filter(Boolean).join(' · ')} onPress={() => choose(option.id)} style={{ padding: t.cardLayout.padding, gap: t.spacing.xs }}><Text style={styles.body}>{option.label}</Text>{description(option) ? <Text style={styles.meta}>{description(option)}</Text> : null}</GroupedGlassRow>)}</GroupedGlassSheet>
        {!rows.length ? <Text style={styles.body}>{translate('app-settings:settingsOptionRow.noSearchResults')}</Text> : null}
      </ScrollView>
    </SettingsPickerSheet> : null}
  </View>;
}
