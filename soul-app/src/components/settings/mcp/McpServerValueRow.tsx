import Ionicons from '@expo/vector-icons/Ionicons';
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View, type TextInput } from 'react-native';
import { reference, type Unit } from '../../../../../packages/wire-schema/src/agent_profile_mcp_definition';
import { useTokens } from '../../../theme';
import { GlassButton } from '../../GlassSurface';
import { WrappedText } from '../context/contextText';
import { SettingsField, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';

/** 값 행 하나: 이름, 참조 종류(secret 또는 env), 참조 이름. 값 자체는 앱이 받지도 보내지도 않는다. */
export function McpServerValueRow({ unit, index, secretNames, problem, onChange, onRemove, removeRef, referenceRef, prefix = "mcp-server" }: {
  prefix?: string;
  unit: Unit;
  index: number;
  secretNames: string[];
  /** 저장을 막는 까닭. 없으면 그리지 않는다. */
  problem: string | null;
  onChange(next: Unit): void;
  onRemove(): void;
  removeRef?: Ref<View>;
  referenceRef?: Ref<TextInput>;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const sheet = StyleSheet.create({
    row: { gap: t.spacing.sm, padding: t.spacing.sm, borderRadius: t.radius.floor, backgroundColor: t.colors.surface },
  });
  const ref = reference(unit.value);
  const kind = ref.kind === 'env' ? 'env' : 'secret';
  const updateReference = (nextKind: 'secret' | 'env', name: string) => {
    const pattern = /\{\{(?:secret|env):[^}]*\}\}/;
    const next = `{{${nextKind}:${name}}}`;
    onChange({ ...unit, value: typeof unit.value === 'string' && pattern.test(unit.value) ? unit.value.replace(pattern, next) : next });
  };
  const nameLabel = unit.kind === 'header' ? translate('mcp:headerName') : unit.kind === 'query' ? translate('mcp:queryName') : translate('mcp:envName');

  return <View testID={`${prefix}-unit-${index}`} style={sheet.row}>
    <SettingsField label={nameLabel} trailing={
      <View ref={removeRef}>
        <GlassButton testID={`${prefix}-unit-remove-${index}`} iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
          accessibilityLabel={translate('mcp:removeRow')} onPress={onRemove}>
          {({ contentColor }) => <Ionicons name="trash-outline" size={t.iconSize.standard} color={contentColor}/>}
        </GlassButton>
      </View>
    }>
      <SettingsInput label="" testID={`${prefix}-unit-name-${index}`} value={unit.name} onChangeText={name => onChange({ ...unit, name })}/>
    </SettingsField>
    <SettingsSegmentedControl id={`${prefix}-unit-kind-${index}`} intrinsicOptions value={kind}
      onChange={next => updateReference(next, ref.name)} options={[
        { value: 'secret', label: translate('mcp:secretReference') },
        { value: 'env', label: translate('mcp:environmentVariable') },
      ]}/>
    <SettingsInput variant="code" label={translate('mcp:referenceName')} testID={`${prefix}-unit-reference-${index}`} inputRef={referenceRef}
      value={ref.name} onChangeText={name => updateReference(kind, name)}/>
    {kind === 'secret' && !problem ? <Text testID={`${prefix}-unit-state-${index}`} style={styles.help}>
      {translate(secretNames.includes(ref.name) ? 'mcp:storedInDb' : 'mcp:missingFromDb')}
    </Text> : null}
    {problem ? <WrappedText testID={`${prefix}-unit-error-${index}`} accessibilityRole="alert" selectable style={styles.errorHelp}>{problem}</WrappedText> : null}
  </View>;
}
