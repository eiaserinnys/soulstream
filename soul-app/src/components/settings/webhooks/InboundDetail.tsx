import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Text, View } from 'react-native';

import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';
import type { InboundWebhookDto } from '../../../api/webhooksEndpoints';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { SettingsAction, SettingsFormGroup, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import { ConnectionRecord } from '../connections/ConnectionRow';
import { ConnectionValue, connectionValueIds } from '../connections/ConnectionValue';
import { formatClock } from '../connections/connectionsText';
import { buttonIn, focusNode, focusSoon } from '../connections/focus';
import { InboundReactionRules } from './InboundReactionRules';
import { RefreshButton } from './RefreshButton';
import { useRecordList } from './useRecordList';
import { inboundDescription, requestStatusLabel } from './webhooksText';

const REQUESTS = 20;

export function InboundDetail({ flattened, serverUrl, item, onRemoved }: { flattened: boolean; serverUrl: string; item: InboundWebhookDto | null; onRemoved(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const id = item?.id ?? '';
  const requests = useRecordList(() => createApiClient(serverUrl).listInboundWebhookRequests(id, REQUESTS), [serverUrl, id]);
  const [revoking, setRevoking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [replaying, setReplaying] = useState<string | null>(null);
  const [replayFailed, setReplayFailed] = useState<string | null>(null);
  const revokeButton = useRef<View>(null);
  const refreshButton = useRef<View>(null);
  const addressCopy = useRef<View>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => { if (item) focusSoon(() => item.state === 'active' ? addressCopy.current : null); }, [id]);

  async function replay(requestId: string) {
    if (replaying || requests.refreshing) return;
    setReplaying(requestId);
    setReplayFailed(null);
    let refreshed = false;
    try {
      await createApiClient(serverUrl).replayInboundWebhookRequest(id, requestId);
      if (alive.current) {
        await requests.refresh();
        refreshed = true;
      }
    } catch {
      if (alive.current) setReplayFailed(requestId);
    } finally {
      if (alive.current) {
        setReplaying(null);
        if (refreshed) focusSoon(() => buttonIn(refreshButton.current));
      }
    }
  }

  async function revoke() {
    if (revoking || !item) return;
    setRevoking(true); setFailed(false);
    try {
      try { await createApiClient(serverUrl).revokeInboundWebhook(item.id); } catch (cause) { if (!(cause instanceof ApiHttpError && cause.status === 404)) throw cause; }
      onRemoved();
    } catch { if (alive.current) setFailed(true); } finally { if (alive.current) setRevoking(false); }
  }
  const confirm = () => {
    if (!item) return;
    const back = () => focusNode(revokeButton.current);
    Alert.alert(translate('webhooks:inbound.revokeTitle'), translate('webhooks:inbound.revokeHelp', { label: item.label }), [
      { text: translate('webhooks:common.cancel'), style: 'cancel', onPress: back },
      { text: translate('webhooks:common.revoke'), style: 'destructive', onPress: () => void revoke() },
    ], { onDismiss: back });
  };

  const title = translate('settings:tabs.webhooks.label');
  if (!item) return <SettingsSection id="inbound-detail" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
    <SettingsFormGroup><FrameLoading testID="inbound-detail-loading" inline text={translate('webhooks:common.loading')} /></SettingsFormGroup>
  </SettingsSection>;

  return <View testID="inbound-detail">
    <SettingsSection id="inbound-detail" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
      <SettingsFormGroup title={item.label}>
        <SettingsNotice text={inboundDescription(item)} />
        {item.state === 'active' ? <ConnectionValue grouped ids={connectionValueIds('inbound-detail-url')} name={translate('webhooks:common.address')} value={item.url} copyRef={addressCopy}
          copyAccessibilityLabel={translate('webhooks:common.copyAddress')} copyErrorText={translate('webhooks:common.copyValueError')} /> : null}
        {item.state === 'active' ? <InboundReactionRules key={item.id} serverUrl={serverUrl} id={item.id} onGone={onRemoved} /> : null}
        <View style={{ gap: t.spacing.sm }}>
          <View style={[form.headerRow, { flexWrap: 'nowrap', justifyContent: 'space-between' }]}>
            <Text style={form.heading}>{translate('webhooks:inbound.recentRequests')}</Text>
            <View ref={refreshButton}><RefreshButton testID="inbound-requests-refresh" busy={requests.refreshing || replaying !== null} onPress={() => void requests.refresh()} /></View>
          </View>
          {requests.failed ? <View testID="inbound-requests-error" style={{ gap: t.spacing.sm }}>
            <Text accessibilityRole="alert" selectable style={form.errorHelp}>{translate('webhooks:inbound.requestsError')}</Text>
            <View style={form.actions}><SettingsAction testID="inbound-requests-retry" label={translate('webhooks:common.retry')} onPress={() => void requests.reload()} /></View>
          </View> : requests.items === null ? <FrameLoading testID="inbound-requests-loading" inline text={translate('webhooks:common.loading')} />
            : !requests.items.length ? <SettingsNotice text={translate('webhooks:inbound.noRequests')} />
              : <View>{requests.items.map((request, index) => <ConnectionRecord key={request.request_id} testID={`inbound-request-${request.request_id}`}
                title={requestStatusLabel(request)} danger={request.status === 'failed'}
                pieces={[{ text: formatClock(request.received_at) }, ...(request.last_error ? [{ text: request.last_error }] : [])]}
                identifier={request.request_id} last={index === requests.items!.length - 1}
                notice={replayFailed === request.request_id ? translate('webhooks:outbound.redeliveryError') : undefined}
                action={request.can_replay ? <SettingsAction testID={`inbound-replay-${request.request_id}`}
                  busy={replaying === request.request_id} label={translate(replaying === request.request_id ? 'webhooks:outbound.sending' : 'webhooks:outbound.resend')}
                  onPress={() => void replay(request.request_id)} /> : undefined} />)}</View>}
        </View>
        {item.state === 'active' ? <View style={{ gap: t.spacing.sm }}>
          <View style={form.actions}><SettingsAction actionRef={revokeButton} testID="inbound-revoke" busy={revoking} label={translate('webhooks:common.revoke')} onPress={confirm} /></View>
          {failed ? <Text testID="inbound-revoke-error" accessibilityRole="alert" style={form.errorHelp}>{translate('webhooks:common.revokeError')}</Text> : null}
        </View> : null}
      </SettingsFormGroup>
    </SettingsSection>
  </View>;
}
