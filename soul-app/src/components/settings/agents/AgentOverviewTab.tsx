import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import type { AgentProfileAlias } from '../../../../../packages/wire-schema/src/agent_profile';
import { useTokens } from '../../../theme';
import { GlassButton } from '../../GlassSurface';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsDivider, SettingsSection } from '../SettingsSection';
import { AgentModelField } from './AgentModelField';
import { AgentFace, useIdentifierStyle } from './agentParts';
import type { AgentEditor } from './useAgentEditor';
import type { AgentModelPresets } from './useAgentModelPresets';

export function AgentPortraitField({ serverUrl, editor, name, savedUrl }: { serverUrl: string; editor: AgentEditor; name: string; savedUrl: string }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const { file, remove, problem } = editor.portrait;
  return <SettingsField label={translate('agents:portrait.label')}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.md }}>
      <View testID={file ? 'agent-portrait-preview' : 'agent-portrait-current'}>
        <AgentFace serverUrl={serverUrl} uri={file?.uri ?? (remove ? '' : savedUrl)} name={name} large/>
      </View>
      <View style={[styles.actions, styles.grow]}>
        <SettingsAction testID="agent-portrait-choose" label={translate('agents:portrait.chooseFile')} blocked={editor.saving} onPress={() => void editor.choosePortrait()}/>
        {savedUrl ? <SettingsAction testID="agent-portrait-remove" label={translate(remove ? 'app-settings:agentSettings.keepPortrait' : 'app-settings:agentSettings.removePortrait')} blocked={editor.saving} onPress={editor.toggleRemovePortrait}/> : null}
      </View>
    </View>
    {problem ? <Text accessibilityRole="alert" style={[styles.errorHelp, { marginTop: t.spacing.xs }]}>{problem}</Text> : null}
  </SettingsField>;
}

function AliasRows({ aliases, presets, onChange }: { aliases: AgentProfileAlias[]; presets: AgentModelPresets; onChange(next: AgentProfileAlias[]): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const addButton = useRef<View>(null);
  const added = useRef<number | null>(null);
  const removed = useRef(false);
  useEffect(() => {
    added.current = null;
    if (!removed.current) return;
    removed.current = false;
    const button = addButton.current;
    if (!button) return;
    if (Platform.OS === 'web') (button as unknown as { focus(): void }).focus();
    else AccessibilityInfo.sendAccessibilityEvent(button, 'focus');
  }, [aliases.length]);
  const update = (index: number, next: Partial<AgentProfileAlias>) =>
    onChange(aliases.map((alias, position) => position === index ? { ...alias, ...next } : alias));

  return <SettingsFormGroup title={translate('agents:profile.aliases')}>
    {aliases.map((alias, index) => <View key={index} testID="agent-alias-row" style={{ gap: t.spacing.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: t.spacing.sm }}>
        <View style={styles.grow}>
          <SettingsInput variant="code" label={translate('agents:profile.aliasId')} accessibilityLabel={`${translate('agents:profile.aliasId')} ${index + 1}`}
            autoFocus={added.current === index} value={alias.id} onChangeText={id => update(index, { id })}/>
        </View>
        <GlassButton testID={`agent-alias-remove-${index}`} iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
          accessibilityLabel={translate('agents:profile.removeAlias', { number: index + 1 })}
          onPress={() => { removed.current = true; onChange(aliases.filter((_, position) => position !== index)); }}>
          {({ contentColor }) => <Ionicons name="trash-outline" size={t.iconSize.standard} color={contentColor}/>}
        </GlassButton>
      </View>
      <AgentModelField testID={`agent-model-alias-${index}`} label={translate('agents:profile.aliasPreset')} value={alias.default_preset}
        emptyLabel={translate('agents:profile.inheritPreset')} presets={presets} onChange={default_preset => update(index, { default_preset })}/>
      <SettingsDivider/>
    </View>)}
    <View style={styles.actions}>
      <SettingsAction actionRef={addButton} testID="agent-alias-add" label={translate('agents:profile.addAlias')}
        onPress={() => { added.current = aliases.length; onChange([...aliases, { id: '', default_preset: '' }]); }}/>
    </View>
  </SettingsFormGroup>;
}

export function AgentOverviewTab({ serverUrl, editor, presets, savedUrl }: { serverUrl: string; editor: AgentEditor; presets: AgentModelPresets; savedUrl: string }) {
  const { t: translate } = useTranslation();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const { draft } = editor;
  if (!draft) return null;
  const idLabel = translate('agents:profile.agentId');
  return <>
    <SettingsSection id="agent-overview" title="" flattened fullWidthChildIndexes={[0, 1]}>
      <SettingsFormGroup>
        {editor.isNew
          ? <SettingsInput variant="code" label={idLabel} value={draft.agent_id} onChangeText={agent_id => editor.change({ agent_id })}/>
          : <SettingsField label={idLabel}><Text selectable style={[styles.body, identifier]}>{draft.agent_id}</Text></SettingsField>}
        <SettingsInput label={translate('agents:profile.name')} value={draft.name} onChangeText={name => editor.change({ name })}/>
        <AgentPortraitField serverUrl={serverUrl} editor={editor} name={draft.name || draft.agent_id} savedUrl={savedUrl}/>
      </SettingsFormGroup>
      <AliasRows aliases={draft.aliases} presets={presets} onChange={aliases => editor.change({ aliases })}/>
    </SettingsSection>
    <View style={styles.actions}>
      <SettingsAction testID="agent-delete" label={translate('agents:editor.delete')} blocked={editor.saving || editor.conflict} onPress={editor.confirmDelete}/>
    </View>
  </>;
}
