import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import {
  nodeGitSshCheckErrorKey,
  type NodeGitSshCheckResult,
} from '../../../../../packages/wire-schema/src/node_git';
import { createApiClient } from '../../../api/client';
import { restoreAttachmentFocus as moveFocus } from '../../../lib/attachment-focus';
import { nodeGitFailureOf, type NodeGitFailure } from '../../../api/nodeGitEndpoints';
import { useTokens } from '../../../theme';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { GitAlert, GitFieldError, GitOutput, GitRequestFailure, useGitStyles } from './gitParts';
import type { NodeGitSectionProps } from './useNodeGit';

const DEFAULT_HOST = 'github.com';
const COPIED_MS = 2000;

export function GitSshSection(props: NodeGitSectionProps) {
  const { t: translate } = useTranslation();
  const { ssh } = props.snapshot;
  const created = useRef(false);
  return <SettingsFormGroup title={translate('accounts:git.sshKey')}>
    {ssh.state === 'ready' && ssh.public_key !== null ? <ReadyKey {...props} publicKey={ssh.public_key} keyPath={ssh.key_path} created={created} />
      : ssh.state === 'missing' ? <MissingKey {...props} onSnapshot={next => { created.current = true; props.onSnapshot(next); }} />
        : <GitAlert text={translate('accounts:git.noPublicKey')} />}
  </SettingsFormGroup>;
}

function MissingKey({ serverUrl, nodeId, onSnapshot }: NodeGitSectionProps) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<NodeGitFailure | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      onSnapshot(await createApiClient(serverUrl).createNodeGitSshKey(nodeId));
    } catch (caught) {
      setError(nodeGitFailureOf(caught));
    } finally {
      setBusy(false);
    }
  };
  return <>
    <View style={form.actions}><SettingsAction testID="git-create-key" label={translate('accounts:git.createSshKey')} busy={busy} onPress={() => void create()} /></View>
    {error ? <GitRequestFailure error={error} /> : null}
  </>;
}

function ReadyKey({ serverUrl, nodeId, publicKey, keyPath, created }: NodeGitSectionProps & { publicKey: string; keyPath: string; created: MutableRefObject<boolean> }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const styles = useGitStyles();
  const [copied, setCopied] = useState(false);
  const [host, setHost] = useState(DEFAULT_HOST);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<NodeGitSshCheckResult | null>(null);
  const [error, setError] = useState<NodeGitFailure | null>(null);
  const copyButton = useRef<View>(null);

  // 방금 만든 키면 사라진 「만들기」 단추의 초점을 복사 단추로 옮긴다.
  useEffect(() => {
    if (!created.current) return;
    created.current = false;
    moveFocus(copyButton.current);
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const check = async () => {
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      setResult(await createApiClient(serverUrl).checkNodeGitSsh(nodeId, host));
    } catch (caught) {
      setError(nodeGitFailureOf(caught));
    } finally {
      setBusy(false);
    }
  };

  return <>
    <SettingsField label={translate('accounts:git.publicKey')}>
      <Text selectable style={form.help}>{keyPath}</Text>
      <Text testID="git-public-key" selectable style={styles.mono}>{publicKey}</Text>
    </SettingsField>
    <View style={form.actions}>
      <SettingsAction actionRef={copyButton} testID="git-copy-key" label={translate(copied ? 'accounts:common.copied' : 'accounts:common.copy')}
        onPress={() => { void Clipboard.setStringAsync(publicKey).then(() => setCopied(true)).catch(() => undefined); }} />
    </View>
    <View testID="git-field-host">
      <SettingsInput variant="code" label={translate('accounts:git.host')} value={host} onChangeText={setHost} />
      <GitFieldError error={error} field="host" />
    </View>
    <View style={[form.actions, { alignItems: 'center' }]}>
      <SettingsAction testID="git-check" label={translate('accounts:git.checkConnection')} busy={busy} onPress={() => void check()} />
      {result?.ok ? <View style={styles.inline}>
        <Ionicons name="checkmark" size={t.iconSize.compact} color={t.colors.textSecondary} />
        <Text style={form.body}>{translate('accounts:git.connected')}</Text>
      </View> : null}
    </View>
    {result && !result.ok ? <GitAlert text={translate(`accounts:${nodeGitSshCheckErrorKey(result.reason)}`)} /> : null}
    {result?.output ? <GitOutput output={result.output} /> : null}
    {error && error.field !== 'host' ? <GitRequestFailure error={error} /> : null}
  </>;
}
