import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { reference, type Unit } from '../../../../../packages/wire-schema/src/agent_profile_mcp_definition';
import { useTokens } from '../../../theme';
import { WrappedText } from '../context/contextText';
import { SettingsAction, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';

/** 값 행 하나: 이름, 참조 종류(secret 또는 env), 참조 이름. 값 자체는 앱이 받지도 보내지도 않는다. */
export function McpServerValueRow({ unit, index, secretNames, problem, onChange, onRemove }: {
  unit: Unit;
  index: number;
  secretNames: string[];
  /** 저장을 막는 까닭. 없으면 그리지 않는다. */
  problem: string | null;
  onChange(next: Unit): void;
  onRemove(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const sheet = StyleSheet.create({
    row: { gap: t.spacing.sm, padding: t.spacing.sm, borderRadius: t.radius.floor, backgroundColor: t.colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border },
    head: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
    grow: { flex: 1, minWidth: 0 },
  });
  const ref = reference(unit.value);
  const kind = ref.kind === 'env' ? 'env' : 'secret';
  const updateReference = (nextKind: 'secret' | 'env', name: string) => {
    const pattern = /\{\{(?:secret|env):[^}]*\}\}/;
    const next = `{{${nextKind}:${name}}}`;
    onChange({ ...unit, value: typeof unit.value === 'string' && pattern.test(unit.value) ? unit.value.replace(pattern, next) : next });
  };
  const kindLabel = unit.kind === 'header' ? translate('mcp:header') : unit.kind === 'query' ? translate('mcp:query') : translate('mcp:environmentVariable');
  const nameLabel = unit.kind === 'header' ? translate('mcp:headerName') : unit.kind === 'query' ? translate('mcp:queryName') : translate('mcp:envName');

  return <View testID={`mcp-server-unit-${index}`} style={sheet.row}>
    <View style={sheet.head}>
      <View style={sheet.grow}><Text style={styles.label}>{kindLabel}</Text></View>
      <SettingsAction testID={`mcp-server-unit-remove-${index}`} label={translate('mcp:removeRow')} onPress={onRemove}/>
    </View>
    <SettingsInput label={nameLabel} testID={`mcp-server-unit-name-${index}`} value={unit.name} onChangeText={name => onChange({ ...unit, name })}/>
    <SettingsSegmentedControl id={`mcp-server-unit-kind-${index}`} intrinsicOptions value={kind}
      onChange={next => updateReference(next, ref.name)} options={[
        { value: 'secret', label: translate('mcp:secretReference') },
        { value: 'env', label: translate('mcp:environmentVariable') },
      ]}/>
    <SettingsInput variant="code" label={translate('mcp:referenceName')} testID={`mcp-server-unit-reference-${index}`}
      value={ref.name} onChangeText={name => updateReference(kind, name)}/>
    {kind === 'secret' ? <Text testID={`mcp-server-unit-state-${index}`} style={styles.help}>
      {translate(secretNames.includes(ref.name) ? 'mcp:storedInDb' : 'mcp:missingFromDb')}
    </Text> : null}
    {problem ? <WrappedText testID={`mcp-server-unit-error-${index}`} accessibilityRole="alert" selectable style={styles.errorHelp}>{problem}</WrappedText> : null}
  </View>;
}
