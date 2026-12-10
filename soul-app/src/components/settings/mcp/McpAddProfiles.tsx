import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import type { McpConfig } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { createApiClient } from '../../../api/client';
import { useTokens } from '../../../theme';
import { focusElement } from '../agents/agentParts';
import { WrappedText } from '../context/contextText';
import { SettingsCheckRow } from '../SettingsCheckRow';
import { SettingsAction, SettingsFormGroup, useSettingsFormStyles } from '../SettingsFormParts';
import { McpIcon } from './McpIcon';
import { mcpWriteFailureText } from './mcpFailure';
import type { McpConfigSetting } from './useMcpConfig';

export function McpAddProfiles({ serverId, serverUrl, config, setting, onLater, onSuccess }: {
  serverId: string; serverUrl: string; config: McpConfig; setting: McpConfigSetting; onLater(): void; onSuccess(): void;
}) {
  const { t } = useTranslation();
  const tokens = useTokens();
  const styles = useSettingsFormStyles();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const first = useRef<View>(null);
  const submit = useRef<View>(null);
  useEffect(() => { setTimeout(() => focusElement(first), 0); }, []);
  const add = async () => {
    if (busy || !selected.length) return;
    setBusy(true); setError('');
    let completed = 0;
    try {
      for (const profile of config.profiles.filter(item => selected.includes(item.id))) {
        await createApiClient(serverUrl).putMcpProfile(profile.id, {
          name: profile.name ?? '', description: profile.description ?? '', hosted_tools: profile.hosted_tools,
          mcp_servers: profile.mcp_servers.includes(serverId) ? profile.mcp_servers : [...profile.mcp_servers, serverId], expected_version: profile.version,
        });
        completed++;
      }
      await setting.refresh();
      onSuccess();
    } catch (cause) {
      if (completed) { await setting.refresh(); setError(t('mcp:partialProfileSave')); }
      else setError(mcpWriteFailureText(cause, config, undefined, 'save'));
      setTimeout(() => focusElement(submit), 0);
    } finally { setBusy(false); }
  };
  return <View testID="mcp-add-profiles-card" style={{ backgroundColor: tokens.colors.surfaceMuted, borderColor: tokens.colors.border, borderWidth: StyleSheet.hairlineWidth, borderRadius: tokens.foundation.radius.root, overflow: 'hidden' }}>
    <SettingsFormGroup title={t('mcp:chooseProfiles')}>
    {config.profiles.map((profile, index) => <View key={profile.id}>
      <SettingsCheckRow rowRef={index === 0 ? first : undefined} testID={`mcp-add-profile-${profile.id}`} label={profile.name || profile.id} multilineLabel
        checked={selected.includes(profile.id)} divider={false} onPress={() => setSelected(current => current.includes(profile.id)
          ? current.filter(id => id !== profile.id) : [...current, profile.id])}/>
      {profile.mcp_servers.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: tokens.spacing.xs, marginLeft: tokens.iconSize.prominent + tokens.spacing.sm }}>
        {profile.mcp_servers.map(id => { const server = config.servers.find(item => item.id === id); return server ? <McpIcon key={id} server={server} serverUrl={serverUrl}/> : null; })}
      </View> : null}
    </View>)}
    {error ? <WrappedText accessibilityRole="alert" style={styles.errorHelp}>{error}</WrappedText> : null}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: tokens.spacing.sm, justifyContent: 'flex-end' }}>
      <SettingsAction testID="mcp-add-profiles-later" label={t('mcp:later')} blocked={busy} onPress={onLater}/>
      <SettingsAction actionRef={submit} testID="mcp-add-selected-profiles" label={t('mcp:addToSelectedProfiles')} blocked={busy || !selected.length} onPress={() => void add()}/>
    </View>
    </SettingsFormGroup>
  </View>;
}
