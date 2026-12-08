import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { createApiClient } from '../../../api/client';
import { nodeGitFailureOf, type NodeGitFailure } from '../../../api/nodeGitEndpoints';
import { SettingsFormGroup, SettingsInput, SettingsNotice } from '../SettingsFormParts';
import { useSettingsSaveScope } from '../SettingsWorkspaceContext';
import { GitFieldError, GitLoadingGroup, GitRequestFailure } from './gitParts';
import type { NodeGitSectionProps } from './useNodeGit';

type Identity = { name: string; email: string };

type Props = Omit<NodeGitSectionProps, 'snapshot'> & { snapshot: NodeGitSectionProps['snapshot'] | null };

export function GitIdentitySection({ serverUrl, nodeId, snapshot, onSnapshot }: Props) {
  const { t: translate } = useTranslation();
  const [draft, setDraft] = useState<Identity | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<NodeGitFailure | null>(null);
  const stored = { name: snapshot?.identity.name ?? '', email: snapshot?.identity.email ?? '' };
  const value = draft ?? stored;
  const dirty = value.name !== stored.name || value.email !== stored.email;

  const edit = (patch: Partial<Identity>) => { setDraft({ ...value, ...patch }); setSaved(false); };
  const save = async () => {
    if (busy || !dirty) return;
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      onSnapshot(await createApiClient(serverUrl).updateNodeGitIdentity(nodeId, value));
      setDraft(current => current === draft ? null : current);
      setSaved(true);
    } catch (caught) {
      setError(nodeGitFailureOf(caught));
    } finally {
      setBusy(false);
    }
  };
  useSettingsSaveScope('git-repos', {
    dirty,
    busy,
    canSave: dirty && !busy,
    save,
    discard: () => { setDraft(null); setError(null); setSaved(false); },
  });

  if (!snapshot) return <GitLoadingGroup title={translate('accounts:git.identity')} testID="git-loading-identity" />;

  return <SettingsFormGroup title={translate('accounts:git.identity')}>
    <View testID="git-field-name">
      <SettingsInput label={translate('accounts:git.name')} value={value.name} onChangeText={name => edit({ name })} autoCorrect={false} />
      <GitFieldError error={error} field="name" />
    </View>
    <View testID="git-field-email">
      <SettingsInput label={translate('accounts:git.email')} value={value.email} onChangeText={email => edit({ email })} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" />
      <GitFieldError error={error} field="email" />
    </View>
    {saved ? <SettingsNotice text={translate('accounts:git.saved')} /> : null}
    {error && error.field !== 'name' && error.field !== 'email' ? <GitRequestFailure error={error} /> : null}
  </SettingsFormGroup>;
}
