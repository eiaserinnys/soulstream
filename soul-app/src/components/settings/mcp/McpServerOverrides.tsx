import { useTranslation } from 'react-i18next';
import { Text, View, type TextInput } from 'react-native';
import * as Crypto from 'expo-crypto';
import { newUnit, type DefinitionDraft, type Unit } from '../../../../../packages/wire-schema/src/agent_profile_mcp_definition';
import { useTokens } from '../../../theme';
import { SettingsCheckRow } from '../SettingsCheckRow';
import { useSettingsFormStyles } from '../SettingsFormParts';
import { McpServerDefinition } from './McpServerDefinition';
import type { McpAddKind, McpServerDraft } from './useMcpServerEditor';

export function McpServerOverrides({ value, secretNames, toggle, change, problemOf, onReferenceRef }: {
  value: McpServerDraft;
  secretNames: string[];
  toggle(node: string): void;
  change(node: string, next: Partial<DefinitionDraft>): void;
  problemOf(unit: Unit, node: string): string | null;
  onReferenceRef(node: string, index: number, input: TextInput | null): void;
}) {
  const { t } = useTranslation();
  const tokens = useTokens();
  const styles = useSettingsFormStyles();
  return <View testID="mcp-server-overrides" style={{ gap: tokens.spacing.md }}>
    <Text style={styles.heading}>{t('mcp:nodeOverrides')}</Text>
    <View>{value.nodeScope.map((node, index) => {
      const draft = value.nodeOverrides[node];
      const setUnits = (units: Unit[]) => change(node, { units });
      const add = (kind: McpAddKind) => setUnits([...draft.units, newUnit(
        kind === 'bearer' ? { kind: 'header', name: 'Authorization', value: 'Bearer {{secret:}}' }
          : { kind, name: '', value: kind === 'env' ? { env: '' } : '{{secret:}}' }, () => Crypto.randomUUID(),
      )]);
      return <View key={node}>
        <SettingsCheckRow testID={`mcp-server-override-toggle-${node}`} label={node} identifierLabel accessibilityLabel={t('mcp:differentNodeDefinition', { node })}
          checked={!!draft} divider={index < value.nodeScope.length - 1 && !draft} onPress={() => toggle(node)}/>
        {draft ? <View style={{ paddingTop: tokens.spacing.lg, paddingBottom: index < value.nodeScope.length - 1 ? tokens.spacing.xl : 0 }}><McpServerDefinition embedded prefix={`mcp-server-override-${node}`} value={draft} secretNames={secretNames}
          problemOf={unit => problemOf(unit, node)} onChange={next => change(node, next)} onAdd={add}
          onUpdateUnit={(id, update) => setUnits(draft.units.map(unit => unit.id === id ? update(unit) : unit))}
          onRemoveUnit={id => setUnits(draft.units.filter(unit => unit.id !== id))}
          onReferenceRef={(index, input) => onReferenceRef(node, index, input)}/></View> : null}
      </View>;
    })}</View>
  </View>;
}
