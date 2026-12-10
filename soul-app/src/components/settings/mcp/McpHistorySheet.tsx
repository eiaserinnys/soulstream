import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, ScrollView, View } from 'react-native';
import { isMcpVersionConflict, type McpConfig } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import type { McpRevision } from '../../../api/agentMcpEndpoints';
import { createApiClient } from '../../../api/client';
import { formatAppDateTime } from '../../../i18n/appI18n';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { GroupedGlassSheet } from '../../planner/GroupedGlassSheet';
import { focusElement } from '../agents/agentParts';
import { WrappedText } from '../context/contextText';
import { SettingsAction, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPickerSheet } from '../SettingsOptionRow';
import { mcpRequestFailure, mcpWriteFailureText } from './mcpFailure';

/** 서버나 프로필의 저장된 판. 시트를 열 때 읽고, 되돌리기는 확인 창을 거친다. */
export function McpHistorySheet({ serverUrl, config, target, targetId, onClose, onReread, onRestored }: {
  serverUrl: string;
  config: McpConfig;
  target: 'server' | 'profile';
  targetId: string;
  onClose(): void;
  onReread(): Promise<unknown>;
  onRestored(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const [revisions, setRevisions] = useState<McpRevision[] | null>(null);
  const [failure, setFailure] = useState<{ text: string; conflict: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const buttons = useRef<Record<number, View | null>>({});
  const open = useRef(true);

  const failed = (cause: unknown) => {
    if (open.current) setFailure({ text: mcpWriteFailureText(cause, config, targetId, 'rollback'), conflict: isMcpVersionConflict(mcpRequestFailure(cause)) });
  };
  const read = async () => {
    setFailure(null);
    try {
      const next = (await createApiClient(serverUrl).getMcpRevisions(target, targetId)).revisions;
      if (open.current) setRevisions(next);
    } catch (cause) {
      failed(cause);
    }
  };
  useEffect(() => {
    open.current = true;
    void read();
    return () => { open.current = false; };
  }, []);

  const restore = async (revisionId: number) => {
    setBusy(true);
    setFailure(null);
    try {
      await createApiClient(serverUrl).rollbackMcpRevision(revisionId, config.current_revision);
      if (open.current) onRestored();
    } catch (cause) {
      failed(cause);
    } finally {
      if (open.current) setBusy(false);
    }
  };
  const confirm = (revisionId: number) => Alert.alert(
    translate('app-settings:mcpSettings.rollbackTitle', { revision: revisionId }),
    translate('app-settings:mcpSettings.rollbackDetail'),
    [
      { text: translate('mcp:cancel'), style: 'cancel', onPress: () => setTimeout(() => focusElement({ current: buttons.current[revisionId] ?? null }), 0) },
      { text: translate('mcp:restoreRevision'), style: 'destructive', onPress: () => void restore(revisionId) },
    ],
  );
  const reread = async () => {
    await onReread();
    await read();
  };

  return <SettingsPickerSheet title={translate('mcp:rollback')} onClose={onClose} testID="mcp-history-sheet" closeTestID="mcp-history-close">
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: t.spacing.md }}>
      <WrappedText style={styles.help}>{translate('mcp:chooseRevision', { id: targetId })}</WrappedText>
      {failure ? <View style={{ gap: t.spacing.sm }}>
        <WrappedText accessibilityRole="alert" selectable style={styles.errorHelp}>{failure.text}</WrappedText>
        {failure.conflict || !revisions ? <View style={styles.actions}><SettingsAction testID="mcp-history-reload" label={translate('mcp:reload')} onPress={() => void reread()}/></View> : null}
      </View> : null}
      {!revisions ? failure ? null : <FrameLoading testID="mcp-history-loading" inline text={translate('mcp:loading')}/>
        : revisions.length ? <GroupedGlassSheet>{revisions.map(revision => <View key={revision.id} testID={`mcp-history-row-${revision.id}`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, padding: t.cardLayout.padding }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <WrappedText style={styles.body}>{`${translate('mcp:revision', { revision: revision.id })} · ${formatAppDateTime(new Date(revision.created_at))}`}</WrappedText>
          </View>
          <View style={{ flexShrink: 0 }}>
            <SettingsAction actionRef={button => { buttons.current[revision.id] = button; }} testID={`mcp-history-restore-${revision.id}`}
              label={translate('mcp:restoreRevision')} blocked={busy} onPress={() => confirm(revision.id)}/>
          </View>
        </View>)}</GroupedGlassSheet> : <WrappedText style={styles.help}>{translate('mcp:noRevisions')}</WrappedText>}
    </ScrollView>
  </SettingsPickerSheet>;
}
