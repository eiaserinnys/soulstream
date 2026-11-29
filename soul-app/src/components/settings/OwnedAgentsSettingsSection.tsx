import { formatAppDateTime } from '../../i18n/appI18n';
import { useTranslation } from 'react-i18next';
import { translate } from '../../i18n/appI18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { createApiClient } from '../../api/client';
import type { OwnedAgentsApi } from '../../api/ownedAgentsEndpoints';
import type { OwnedAgent, OwnedAgentKey, OwnedAgentsResponse } from '../../../../packages/soul-ui/src/lib/owned-agents';
import { useTokens, type DesignTokens } from '../../theme';
import { AppModalSurface } from '../AppModalSurface';
import { FrameLoading } from '../FrameLoading';
import { AppKeyboardAvoidingView } from '../AppKeyboardAvoidingView';
import { GlassButton } from '../GlassSurface';
import { SettingsDivider, SettingsSection } from './SettingsSection';

/** Owners unmount the panel or pass active=false when leaving its settings detail. */
export function OwnedAgentsSettingsSection({ flattened, api, serverUrl, active = true }: {
  flattened: boolean;
  api?: OwnedAgentsApi;
  serverUrl?: string;
  active?: boolean;
}) {
  const service = useMemo(() => api ?? (serverUrl ? createApiClient(serverUrl) : null), [api, serverUrl]);
  return active ? <OwnedAgentsPanel key={serverUrl} flattened={flattened} api={service} /> : null;
}

function OwnedAgentsPanel({ flattened, api }: { flattened: boolean; api: OwnedAgentsApi | null }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const s = useMemo(() => makeStyles(t), [t]);
  const [data, setData] = useState<OwnedAgentsResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const alive = useRef(false);
  const selection = useRef(selectedId); selection.current = selectedId;
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ id: string | null; name: string } | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [revoking, setRevoking] = useState<{ agent: OwnedAgent; key: OwnedAgentKey } | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!api) { setLoading(false); setError(translate('app-settings:ownedAgentsSettingsSection.setUpAServerConnectionFirst')); return; }
    setLoading(true); setError(null);
    try {
      const next = await api.listOwnedAgents();
      if (!alive.current) return;
      setData(next);
      setSelectedId(current => next.agents.some(a => a.id === current) ? current : next.agents[0]?.id ?? null);
    } catch (cause) { if (alive.current) setError(message(cause)); }
    finally { if (alive.current) setLoading(false); }
  }, [api]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [load]);
  async function mutate(operation: () => Promise<void>, onError = setError) {
    if (inFlight.current || !api) return;
    inFlight.current = true; setBusy(true); onError(null);
    try { await operation(); } catch (cause) { if (alive.current) onError(message(cause)); }
    finally { inFlight.current = false; if (alive.current) setBusy(false); }
  }
  function closeKey() { setToken(null); setCopied(false); setCopyError(false); }
  function action(label: string, onPress: () => void, disabled = false, primary = false, isBusy = busy) {
    return <GlassButton accessibilityLabel={label} onPress={onPress} disabled={disabled} busy={isBusy} variant={primary ? 'primary' : 'secondary'} tone={primary ? undefined : 'link'} contentStyle={s.buttonContent}>
      {({ contentColor }: { contentColor: string }) =>
        primary
          ? <Text style={[s.primary, { color: contentColor }]}>{label}</Text>
          : <Text style={[s.button, { color: contentColor }]}>{label}</Text>}
    </GlassButton>;
  }
  const existing = data?.existingConnection;
  return <SettingsSection id="owned-agents" title={translate('settings:tabs.owned_agents.label')} flattened={flattened}>
    <View style={s.block}>
      <Text style={s.body}>{translate('settings:tabs.owned_agents.description')}</Text>
      {action(translate('app-settings:ownedAgentsSettingsSection.addAgent'), () => { setEditorError(null); setEditor({ id: null, name: '' }); }, !api)}
      {loading && <FrameLoading testID="owned-agents-loading" accessibilityLabel={translate('ui:common.loading')} inline />}
      {error && <><Text accessibilityRole="alert" style={s.error}>{error}</Text>{action(translate('ui:common.retry'), () => void load())}</>}
      {existing?.canRegister ? <><Text style={s.body}>{translate('app-settings:ownedAgentsSettingsSection.registerYourExistingConnectionAsAnAgent')}</Text>{action(translate('app-settings:ownedAgentsSettingsSection.registerExistingConnection'), () => void mutate(async () => { await api!.registerExistingOwnedAgent(); await load(); }))}</> : existing ? <Text style={s.body}>{existing.registered ? translate('app-settings:ownedAgentsSettingsSection.theExistingConnectionIsRegistered') : existing.configured ? translate('app-settings:ownedAgentsSettingsSection.askAnAdministratorToRegisterTheExisting') : translate('app-settings:ownedAgentsSettingsSection.thereIsNoExistingConnectionToRegister')}</Text> : null}
      {data?.agents.length === 0 && <Text style={s.body}>{translate('app-settings:ownedAgentsSettingsSection.youHaventRegisteredAnyAgentsYet')}</Text>}
    </View>
    {data?.agents.map(agent => <React.Fragment key={agent.id}>
      <SettingsDivider />
      <View style={s.block}>
        <View style={s.row}>
          <GlassButton accessibilityLabel={translate('app-settings:ownedAgentsSettingsSection.selectValue1', { value1: agent.name })} style={s.nameButton} contentStyle={s.buttonContent} onPress={() => { closeKey(); selection.current = agent.id; setSelectedId(agent.id); }}><Text numberOfLines={1} style={s.name}>{agent.name}</Text></GlassButton>
          <Switch accessibilityLabel={translate('app-settings:ownedAgentsSettingsSection.enableValue1', { value1: agent.name })} value={agent.enabled} disabled={busy} onValueChange={enabled => void mutate(async () => { await api!.updateOwnedAgent(agent.id, { enabled }); await load(); })}/>
          {action(translate('ui:session.rename'), () => { closeKey(); setEditorError(null); setEditor({ id: agent.id, name: agent.name }); })}
        </View>
        {selectedId === agent.id && <>
          <View style={s.row}><Text style={[s.heading, s.grow]}>{translate('app-settings:ownedAgentsSettingsSection.connectionKeys')}</Text>{action(busy ? translate('app-settings:ownedAgentsSettingsSection.working') : translate('app-settings:ownedAgentsSettingsSection.issueNewKey'), () => void mutate(async () => {
            const result = await api!.issueOwnedAgentKey(agent.id);
            if (alive.current && selection.current === agent.id) { setToken(result.token); setCopied(false); setCopyError(false); }
            await load();
          }))}</View>
          {!agent.keys.length && <Text style={s.body}>{translate('app-settings:ownedAgentsSettingsSection.noKeysHaveBeenIssued')}</Text>}
          {agent.keys.map(key => <View key={key.id} style={s.keyRow}>
            <View style={s.grow}><Text style={s.body}>{key.revokedAt ? translate('app-settings:ownedAgentsSettingsSection.revoked') : translate('app-settings:ownedAgentsSettingsSection.available')}{key.isExistingConnection ? " " + translate('app-settings:ownedAgentsSettingsSection.existingConnection') : ''}</Text><Text style={s.meta}>{translate('app-settings:ownedAgentsSettingsSection.created')} {date(key.createdAt)} {translate('app-settings:ownedAgentsSettingsSection.lastUsed')} {key.lastUsedAt ? date(key.lastUsedAt) : translate('jobs:common.none')}</Text></View>
            {!key.revokedAt && action(translate('app-settings:ownedAgentsSettingsSection.revokeKey'), () => { setRevokeError(null); setRevoking({ agent, key }); })}
          </View>)}
        </>}
      </View>
    </React.Fragment>)}
    {editor && <AppModalSurface visible modalId="modal_settings" variant="compact" onRequestClose={() => { if (!busy) setEditor(null); }}>
      <AppKeyboardAvoidingView style={s.modal} behavior={Platform.OS === 'ios' ? 'height' : undefined}>
      <ScrollView showsVerticalScrollIndicator={false} style={s.modal} keyboardShouldPersistTaps="handled"><View style={s.block}>
        <Text style={s.heading}>{editor.id ? translate('ui:session.rename') : translate('app-settings:ownedAgentsSettingsSection.addAgent')}</Text>
        <Text style={s.body}>{translate('app-settings:ownedAgentsSettingsSection.enterANameYoullRecognizeInSettings')}</Text>
        <TextInput accessibilityLabel={translate('app-settings:ownedAgentsSettingsSection.agentName')} style={s.input} value={editor.name} onChangeText={name => setEditor(current => current && { ...current, name })} editable={!busy} autoCorrect={false}/>
        {editorError && <Text accessibilityRole="alert" style={s.error}>{editorError}</Text>}
        <View style={s.actions}>{action(translate('ui:common.cancel'), () => setEditor(null))}{action(busy ? translate('ui:attachment.saving') : translate('accounts:common.save'), () => void mutate(async () => {
          if (editor.id) await api!.updateOwnedAgent(editor.id, { name: editor.name.trim() }); else await api!.createOwnedAgent({ name: editor.name.trim() });
          if (alive.current) setEditor(null); await load();
        }, setEditorError), busy || !editor.name.trim(), true)}</View>
      </View></ScrollView>
      </AppKeyboardAvoidingView>
    </AppModalSurface>}
    {token !== null && <AppModalSurface visible modalId="modal_settings" variant="compact" onRequestClose={closeKey}>
      <ScrollView showsVerticalScrollIndicator={false} style={s.modal}><View style={s.block}>
        <Text style={s.heading}>{translate('app-settings:ownedAgentsSettingsSection.newConnectionKey')}</Text><Text style={s.body}>{translate('app-settings:ownedAgentsSettingsSection.youWontSeeThisKeyAgainAfter')}</Text>
        <Text selectable testID="owned-agent-token" style={s.body}>{token}</Text>
        {copyError && <Text accessibilityRole="alert" style={s.error}>{translate('app-settings:ownedAgentsSettingsSection.couldntCopyTryAgain')}</Text>}
        <View style={s.actions}>{action(translate('ui:common.close'), closeKey, false, false, false)}{action(copied ? translate('accounts:common.copied') : translate('accounts:common.copy'), () => { const value = token; void Clipboard.setStringAsync(value).then(() => setCopied(true)).catch(() => setCopyError(true)); }, false, true, false)}</View>
      </View></ScrollView>
    </AppModalSurface>}
    {revoking && <AppModalSurface visible modalId="modal_settings" variant="compact" onRequestClose={() => { if (!busy) setRevoking(null); }}>
      <ScrollView showsVerticalScrollIndicator={false} style={s.modal}><View style={s.block}>
        <Text style={s.heading}>{translate('app-settings:ownedAgentsSettingsSection.revokeConnectionKey')}</Text><Text style={s.body}>{revoking.agent.name}{translate('app-settings:ownedAgentsSettingsSection.connectionsUsingThisKeyCanNoLonger')}</Text>
        {revokeError && <Text accessibilityRole="alert" style={s.error}>{revokeError}</Text>}
        <View style={s.actions}>{action(translate('ui:common.cancel'), () => setRevoking(null))}{action(busy ? translate('app-settings:ownedAgentsSettingsSection.revoking') : translate('app-settings:ownedAgentsSettingsSection.revoke'), () => void mutate(async () => {
          await api!.revokeOwnedAgentKey(revoking.agent.id, revoking.key.id); if (alive.current) setRevoking(null); await load();
        }, setRevokeError))}</View>
      </View></ScrollView>
    </AppModalSurface>}
  </SettingsSection>;
}
function message(cause: unknown) { return cause instanceof Error ? cause.message : translate('app-settings:ownedAgentsSettingsSection.couldntCompleteTheRequest'); }
function date(value: string) { return formatAppDateTime(new Date(value)); }
function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    block: { padding: t.cardLayout.padding, gap: t.spacing.md },
    row: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
    keyRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: t.spacing.sm },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: t.spacing.sm, flexWrap: 'wrap' },
    grow: { flex: 1, minWidth: 0 },
    nameButton: { flex: 1, minWidth: 0 },
    name: { ...t.foundation.typography.body, color: t.colors.textPrimary, flexShrink: 1 },
    body: { ...t.foundation.typography.body, color: t.colors.textPrimary },
    heading: { ...t.foundation.typography.section, color: t.colors.textPrimary },
    meta: { ...t.foundation.typography.meta, color: t.colors.textSecondary },
    error: { ...t.foundation.typography.body, color: t.colors.errorText },
    button: { ...t.foundation.typography.body, fontWeight: '600' },
    primary: { ...t.foundation.typography.body, color: t.colors.accentText, fontWeight: '700' },
    buttonContent: { minHeight: t.foundation.minHeight.secondary },
    modal: { flexShrink: 1 },
    input: { ...t.foundation.typography.body, color: t.colors.textPrimary, minHeight: t.foundation.minHeight.field, padding: t.spacing.md, borderRadius: t.radius.floor, backgroundColor: t.colors.surfaceMuted, borderColor: t.colors.border, borderWidth: StyleSheet.hairlineWidth },
  });
}
