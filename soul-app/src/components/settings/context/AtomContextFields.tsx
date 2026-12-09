import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { TouchableOpacity, View, type TextInput } from 'react-native';
import {
  ATOM_CONTEXT_MODES, CONDITION_FIELDS, appliesChips, conditionText, updateCondition,
  type AgentAtomContext, type AtomContextMode,
} from '../../../../../packages/wire-schema/src/agent_profile_context';
import { useTokens } from '../../../theme';
import { createPrimitiveRoles } from '../../../theme/surfacePrimitives';
import { DisclosureIcon } from '../../DisclosureIcon';
import { GlassButton } from '../../GlassSurface';
import { SettingsField, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsOptionRow } from '../SettingsOptionRow';
import { ConditionChips } from './ConditionChips';
import { useContextTranslate, WrappedText } from './contextText';

/**
 * Atom 컨텍스트 한 항목의 칸: 노드 UUID, mode, depth, 접어 둔 조건 일곱 칸.
 * 화면에 없는 키(titles_only 등)는 지우지 않고 그대로 되보낸다. 번들 항목 편집이 다시 쓴다.
 */
export function AtomContextFields({ context, number, testIDBase, nodeInputRef, onChange, onRemove }: {
  context: AgentAtomContext;
  number: number;
  testIDBase: string;
  nodeInputRef?: Ref<TextInput>;
  onChange(next: AgentAtomContext): void;
  onRemove?(): void;
}) {
  const { t: translate } = useTranslation();
  const contextText = useContextTranslate();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const [open, setOpen] = useState(false);
  const chips = appliesChips(context.applies_when);
  const pickerHeight = Math.max(t.hitTarget.min, createPrimitiveRoles(t).buttonSecondary.minHeight);
  const changeDepth = (value: string) => {
    const { depth: _removed, ...withoutDepth } = context;
    const digits = value.replace(/\D/g, '');
    onChange(digits === '' ? withoutDepth : { ...context, depth: Number(digits) });
  };

  return <View testID={testIDBase} style={{ gap: t.spacing.md }}>
    <SettingsField label={translate('app-settings:agentInstructions.atomNodeLabel')}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
        <View style={styles.grow}>
          <SettingsInput variant="code" label="" testID={`${testIDBase}-node`} inputRef={nodeInputRef}
            accessibilityLabel={translate('app-settings:agentInstructions.atomNodeId', { number })}
            value={context.node_id} onChangeText={value => onChange({ ...context, node_id: value })}/>
        </View>
        {onRemove ? <GlassButton testID={`${testIDBase}-remove`} iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
          accessibilityLabel={translate('agents:context.remove', { number })} onPress={onRemove}>
          {({ contentColor }) => <Ionicons name="trash-outline" size={t.iconSize.standard} color={contentColor}/>}
        </GlassButton> : null}
      </View>
    </SettingsField>
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: t.spacing.sm }}>
      <View style={styles.grow}>
        <SettingsField label={translate('agents:context.mode')}>
          <SettingsOptionRow pickerMode="picker" truncateSelected label={translate('agents:context.modeLabel', { number })} emptyLabel={translate('agents:context.mode')}
            selected={context.mode ?? 'full'} options={ATOM_CONTEXT_MODES.map(mode => ({ id: mode, label: mode }))}
            onSelect={mode => onChange({ ...context, mode: mode as AtomContextMode })}/>
        </SettingsField>
      </View>
      <View style={styles.grow}>
        <SettingsField label={translate('agents:context.depth')}>
          <SettingsInput variant="code" label="" testID={`${testIDBase}-depth`} keyboardType="number-pad" inputStyle={{ minHeight: pickerHeight }}
            accessibilityLabel={translate('app-settings:agentInstructions.atomDepth', { number })}
            value={context.depth === undefined ? '' : String(context.depth)} onChangeText={changeDepth}/>
        </SettingsField>
      </View>
    </View>
    <View>
      <TouchableOpacity testID={`${testIDBase}-conditions`} accessibilityRole="button" accessibilityLabel={translate('app-settings:agentInstructions.conditionsLabel', { number })}
        accessibilityState={{ expanded: open }} aria-expanded={open} onPress={() => setOpen(value => !value)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, minHeight: t.hitTarget.min }}>
        <DisclosureIcon expanded={open}/>
        <WrappedText style={styles.body}>{translate('app-settings:agentInstructions.conditions')}</WrappedText>
      </TouchableOpacity>
      {chips.length ? <ConditionChips testID={`${testIDBase}-summary`} chips={chips} style={styles.help}/> : null}
    </View>
    {open ? CONDITION_FIELDS.map(({ field, label }) => {
      const fieldLabel = translate('agents:context.conditionLabel', { label: contextText(label) });
      return <SettingsInput key={field} variant="code" label={fieldLabel} testID={`${testIDBase}-condition-${field}`}
        accessibilityLabel={translate('app-settings:agentInstructions.conditionField', { number, label: fieldLabel })}
        placeholder={translate('agents:context.separateConditions')}
        value={conditionText(context.applies_when?.[field])} onChangeText={value => onChange(updateCondition(context, field, value))}/>;
    }) : null}
  </View>;
}
