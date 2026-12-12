import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  ASSEMBLY_BACKENDS, CALLER_SOURCES, CARD_ROLES, buildRows, countRows, previewRequestBody,
  type AssemblyTarget, type PreviewResponse,
} from '../../../../../packages/wire-schema/src/agent_profile_context';
import { createApiClient } from '../../../api/client';
import { translate as appTranslate } from '../../../i18n/appI18n';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { readAdminFailure } from '../adminSettingsFailure';
import { useContextTranslate, WrappedText } from '../context/contextText';
import { SettingsAction, SettingsField, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsOptionRow } from '../SettingsOptionRow';
import { useSettingsReveal } from '../SettingsPageScroll';
import { AgentAssemblySources } from './AgentAssemblySources';
import { AgentNodeRow } from './AgentNodeRow';
import { focusElement, useIdentifierStyle } from './agentParts';

type Preview = { status: 'loading' } | { status: 'ready'; data: PreviewResponse } | { status: 'error'; message: string };

/**
 * 배치 노드 한 줄과 펼친 조립 결과. 펼칠 때와 「다시 조립」, 조건을 바꿀 때만 그 노드의 미리보기를 읽는다.
 * 초안 편집은 「다시 조립」을 눌러야 반영한다(요청 본문은 읽는 순간의 target 을 쓴다).
 */
export function AgentAssemblyNode({ nodeId, connected, target, initialBackend, serverUrl, focused, onFocusHandled }: {
  nodeId: string;
  connected: boolean;
  target: AssemblyTarget;
  initialBackend: string;
  serverUrl: string;
  /** 노드 탭에서 이 줄로 건너왔다. 펼치고 초점을 옮긴다. */
  focused: boolean;
  onFocusHandled(): void;
}) {
  const { t: text } = useTranslation();
  const contextText = useContextTranslate();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const [expanded, setExpanded] = useState(false);
  const [opened, setOpened] = useState(false);
  const [source, setSource] = useState('browser');
  const [backend, setBackend] = useState(initialBackend);
  const [cardRole, setCardRole] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState<Preview>({ status: 'loading' });
  const latest = useRef(target);
  latest.current = target;
  const reveal = useSettingsReveal();
  const head = useRef<View>(null);
  const root = useRef<View>(null);
  const status = useRef(preview.status);
  status.current = preview.status;
  /** 건너온 줄은 조립 결과를 읽고 나면 한 번 더 보인다. */
  const following = useRef(false);

  useEffect(() => {
    if (!focused) return undefined;
    if (connected) { setExpanded(true); setOpened(true); }
    const timer = setTimeout(() => {
      onFocusHandled();
      following.current = connected && status.current === 'loading';
      if (root.current) reveal(root.current);
      focusElement(head);
    }, 60);
    return () => clearTimeout(timer);
  }, [focused]);

  useEffect(() => {
    if (preview.status === 'loading' || !following.current) return undefined;
    const timer = setTimeout(() => {
      following.current = false;
      if (root.current) reveal(root.current);
    }, 60);
    return () => clearTimeout(timer);
  }, [preview.status]);

  useEffect(() => {
    if (!opened || !connected) return undefined;
    let active = true;
    setPreview({ status: 'loading' });
    createApiClient(serverUrl).previewAgentContext(nodeId, previewRequestBody(latest.current, { source, backend, cardRole })).then(data => {
      if (active) setPreview({ status: 'ready', data });
    }, cause => {
      if (!active) return;
      const failure = readAdminFailure(cause);
      setPreview({ status: 'error', message: failure.serverMessage ? failure.message : appTranslate('agents:assembly.error') });
    });
    return () => { active = false; };
  }, [opened, connected, serverUrl, nodeId, source, backend, cardRole, attempt]);

  const data = preview.status === 'ready' ? preview.data : null;
  const rows = data ? buildRows(target.kind === 'central' ? target.specs : null, data, text('agents:profile.nodeSettings')) : [];
  const counts = data ? countRows(rows) : null;
  const summary = !connected ? text('agents:node.disconnected')
    : opened && preview.status === 'loading' ? text('agents:assembly.loading')
      : opened && preview.status === 'error' ? text('agents:assembly.failed')
      : counts ? [text('agents:assembly.includedCount', { count: counts.included }), text('agents:assembly.excludedCount', { count: counts.excluded }),
        ...(counts.failed ? [text('agents:assembly.failedCount', { count: counts.failed })] : [])].join(' · ') : undefined;
  const busy = preview.status === 'loading';
  const toggle = () => { setExpanded(value => !value); setOpened(true); };
  const copy = () => void Clipboard.setStringAsync(data?.assembled ?? '').then(() => setCopied(true), () => setCopied(false));
  const option = (value: string) => ({ id: value, label: value });

  const failureBlock = preview.status === 'error' ? <View testID={`agent-assembly-failure-${nodeId}`} style={{ gap: t.spacing.sm }}>
    <WrappedText accessibilityRole="alert" style={styles.errorHelp}>{preview.message}</WrappedText>
    <View style={styles.actions}><SettingsAction testID={`agent-assembly-retry-${nodeId}`} label={text('agents:retry')} onPress={() => setAttempt(value => value + 1)}/></View>
  </View> : null;
  return <AgentNodeRow testID={`agent-assembly-node-${nodeId}`} rootRef={root} headRef={head} nodeId={nodeId} connected={connected} summary={summary}
    expanded={connected && expanded} onToggle={connected ? toggle : undefined}
    note={connected && !expanded && preview.status === 'error' && opened ? failureBlock : null}>
    <View style={{ gap: t.spacing.md }}>
      <SettingsField label={text('agents:context.callerSource')}>
        <SettingsOptionRow pickerMode="picker" truncateSelected label={text('agents:assembly.callerSource')} emptyLabel={source} selected={source}
          options={CALLER_SOURCES.map(option)} onSelect={setSource}/>
      </SettingsField>
      <SettingsField label={text('agents:context.backend')}>
        <SettingsOptionRow pickerMode="picker" truncateSelected label={text('agents:assembly.backend')} emptyLabel={backend} selected={backend}
          options={ASSEMBLY_BACKENDS.map(option)} onSelect={setBackend}/>
      </SettingsField>
      <SettingsField label={text('agents:context.cardRole')}>
        <SettingsOptionRow pickerMode="picker" truncateSelected label={text('agents:assembly.cardRole')} emptyLabel={text('agents:assembly.noCard')} selected={cardRole}
          options={CARD_ROLES.map(([value, label]) => ({ id: value, label: contextText(label) }))} onSelect={setCardRole}/>
      </SettingsField>
      {target.kind === 'central' ? <View style={styles.actions}>
        <SettingsAction testID={`agent-assembly-rebuild-${nodeId}`} label={text('agents:assembly.rebuild')} blocked={busy} onPress={() => setAttempt(value => value + 1)}/>
      </View> : null}
      {preview.status === 'loading' ? <FrameLoading testID={`agent-assembly-loading-${nodeId}`} inline text={text('agents:assembly.loading')}/> : failureBlock}
      {data ? <AgentAssemblySources nodeId={nodeId} rows={rows}/> : null}
      {data ? <View style={{ gap: t.spacing.sm }}>
        <View style={[styles.actions, { gap: t.spacing.sm }]}>
          <SettingsAction testID={`agent-assembly-all-${nodeId}`} label={text('agents:assembly.all')} onPress={() => { setShowAll(value => !value); setCopied(false); }}/>
          {showAll ? <SettingsAction testID={`agent-assembly-copy-${nodeId}`} label={copied ? text('agents:copied') : text('agents:assembly.copyAll')} onPress={copy}/> : null}
        </View>
        {showAll ? data.assembled
          ? <WrappedText selectable testID={`agent-assembly-assembled-${nodeId}`} style={[styles.body, identifier]}>{data.assembled}</WrappedText>
          : <Text style={styles.help}>{text('agents:assembly.noBody')}</Text> : null}
      </View> : null}
    </View>
  </AgentNodeRow>;
}
