import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View, type TextInput } from 'react-native';
import type { AgentAtomContext } from '../../../../../packages/wire-schema/src/agent_profile_context';
import { useTokens } from '../../../theme';
import { focusElement } from '../agents/agentParts';
import { SettingsAction, SettingsFormGroup, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsDivider } from '../SettingsSection';
import { AtomContextFields } from './AtomContextFields';

/** 프로필이나 번들 자신의 Atom 항목. 행을 더하면 새 행 첫 칸으로, 빼면 남은 이웃 행이나 「추가」 단추로 초점이 간다. 순서 이동은 없다. */
export function AtomContextSection({ contexts, testIDPrefix, onChange }: { contexts: AgentAtomContext[]; testIDPrefix: string; onChange(next: AgentAtomContext[]): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const inputs = useRef<(TextInput | null)[]>([]);
  const addButton = useRef<View>(null);
  const focus = useRef<{ kind: 'added' } | { kind: 'removed'; index: number } | null>(null);

  useEffect(() => {
    const target = focus.current;
    focus.current = null;
    if (target?.kind === 'added') focusElement({ current: inputs.current[contexts.length - 1] ?? null });
    else if (target?.kind === 'removed') focusElement(contexts.length ? { current: inputs.current[Math.min(target.index, contexts.length - 1)] ?? null } : addButton);
  }, [contexts.length]);

  return <SettingsFormGroup title={translate('agents:context.atom')}>
    {contexts.length === 0 ? <Text style={styles.help}>{translate('agents:context.noSources')}</Text> : null}
    {contexts.map((context, index) => <View key={index} style={{ gap: t.spacing.md }}>
      {index > 0 ? <SettingsDivider/> : null}
      <AtomContextFields context={context} number={index + 1} testIDBase={`${testIDPrefix}-${index}`} nodeInputRef={input => { inputs.current[index] = input; }}
        onChange={next => onChange(contexts.map((current, at) => at === index ? next : current))}
        onRemove={() => { focus.current = { kind: 'removed', index }; onChange(contexts.filter((_, at) => at !== index)); }}/>
    </View>)}
    <View style={styles.actions}>
      <SettingsAction actionRef={addButton} testID={`${testIDPrefix}-add`} label={translate('agents:context.addSource')}
        onPress={() => { focus.current = { kind: 'added' }; onChange([...contexts, { node_id: '', mode: 'full' }]); }}/>
    </View>
  </SettingsFormGroup>;
}
