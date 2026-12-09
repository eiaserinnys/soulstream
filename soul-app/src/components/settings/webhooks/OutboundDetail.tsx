import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Text, View } from 'react-native';

import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';
import type { OutboundSubscriptionDto } from '../../../api/webhooksEndpoints';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsToggleRow, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import { anywhere } from '../connections/textStyles';
import { focusNode } from '../connections/focus';
import { OutboundDeliveries, type DeliveryFilter } from './OutboundDeliveries';
import { useRecordList } from './useRecordList';
import type { WebhooksData } from './useWebhooksData';
import { disabledDetail } from './webhooksText';

/** 나가는 웹훅 하나: 받는 주소, 「소식 보내기」 스위치, 전달 기록, 삭제. 머리는 이미 읽은 목록 항목으로 그리고 기록만 읽는다. */
export function OutboundDetail({ flattened, serverUrl, item, data, onRemoved, onGone }: {
  flattened: boolean; serverUrl: string; item: OutboundSubscriptionDto | null; data: WebhooksData['outbound']; onRemoved(): void; onGone(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const id = item?.id ?? '';
  const [filter, setFilter] = useState<DeliveryFilter>('all');
  const deliveries = useRecordList(() => createApiClient(serverUrl).listOutboundDeliveries(id, filter === 'all' ? undefined : filter), [serverUrl, id, filter]);
  const [pending, setPending] = useState<boolean | null>(null);
  const [switchError, setSwitchError] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const deleteButton = useRef<View>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  /** 스위치는 누르는 즉시 바뀌고 응답을 기다린다. 같은 구독은 한 번에 한 건이고, 실패하면 이 스위치만 되돌린다. */
  async function toggle(next: boolean) {
    if (pending !== null || !item) return;
    setPending(next); setSwitchError(false);
    try {
      const updated = await createApiClient(serverUrl).setOutboundWebhookActive(item.id, next);
      data.patch(updated);
      if (alive.current) { setPending(null); void deliveries.refresh(); }
    } catch (cause) {
      if (!alive.current) return;
      setPending(null);
      if (cause instanceof ApiHttpError && cause.status === 404) onGone(); else setSwitchError(true);
    }
  }

  async function remove() {
    if (deleting || !item) return;
    setDeleting(true); setDeleteFailed(false);
    try {
      try { await createApiClient(serverUrl).deleteOutboundWebhook(item.id); } catch (cause) { if (!(cause instanceof ApiHttpError && cause.status === 404)) throw cause; }
      onRemoved();
    } catch { if (alive.current) setDeleteFailed(true); } finally { if (alive.current) setDeleting(false); }
  }
  const confirm = () => {
    if (!item) return;
    const back = () => focusNode(deleteButton.current);
    Alert.alert(translate('webhooks:outbound.deleteTitle'), translate('webhooks:outbound.deleteHelp', { label: item.label }), [
      { text: translate('webhooks:common.cancel'), style: 'cancel', onPress: back },
      { text: translate('webhooks:outbound.delete'), style: 'destructive', onPress: () => void remove() },
    ], { onDismiss: back });
  };

  const title = translate('settings:tabs.webhooks.label');
  if (!item) return <SettingsSection id="outbound-detail" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
    <SettingsFormGroup><FrameLoading testID="outbound-detail-loading" inline text={translate('webhooks:common.loading')} /></SettingsFormGroup>
  </SettingsSection>;

  const active = pending ?? item.active;
  const reason = !item.active ? disabledDetail(item.disabled_reason) : null;
  return <View testID="outbound-detail">
    <SettingsSection id="outbound-detail" title={title} flattened={flattened} fullWidthChildIndexes={[0]}>
      <SettingsFormGroup title={item.label}>
        <SettingsField label={translate('webhooks:outbound.callback')}>
          <Text selectable testID="outbound-detail-url" style={[form.body, form.identifier, anywhere]}>{item.url}</Text>
        </SettingsField>
        <View accessibilityState={{ busy: pending !== null }} style={{ opacity: pending === null ? 1 : 0.6 }}>
          <SettingsToggleRow testID="outbound-active" label={translate('webhooks:outbound.sendEvents')} value={active} divider={false}
            help={!active ? translate('webhooks:outbound.reenableHelp') : undefined} error={switchError ? translate('webhooks:outbound.toggleError') : undefined}
            onValueChange={next => void toggle(next)} />
          {reason ? <Text testID="outbound-off-reason" style={form.errorHelp}>{reason}</Text> : null}
        </View>
        <OutboundDeliveries serverUrl={serverUrl} item={item} list={deliveries} filter={filter} onFilter={setFilter} onSubscription={data.patch} onDelivered={() => void data.reload()} />
        <View style={{ gap: t.spacing.sm }}>
          <View style={form.actions}><SettingsAction actionRef={deleteButton} testID="outbound-delete" busy={deleting} label={translate('webhooks:outbound.delete')} onPress={confirm} /></View>
          {deleteFailed ? <Text testID="outbound-delete-error" accessibilityRole="alert" style={form.errorHelp}>{translate('webhooks:outbound.deleteError')}</Text> : null}
        </View>
      </SettingsFormGroup>
    </SettingsSection>
  </View>;
}
