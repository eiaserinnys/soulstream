import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';

import { createApiClient } from '../../../api/client';
import { ApiHttpError } from '../../../api/clientCore';
import type { DeliveryDto, DeliveryStateDto, OutboundSubscriptionDto } from '../../../api/webhooksEndpoints';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { SettingsAction, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { ConnectionRecord } from '../connections/ConnectionRow';
import { formatClock } from '../connections/connectionsText';
import { focusSoon } from '../connections/focus';
import { RefreshButton } from './RefreshButton';
import type { useRecordList } from './useRecordList';
import { DELIVERY_FILTERS, deliveryPieces, deliveryStateLabel, eventLabel } from './webhooksText';

export type DeliveryFilter = 'all' | Exclude<DeliveryStateDto, 'delivered'>;
const EMPTY_TEXT: Record<DeliveryFilter, string> = { all: 'webhooks:outbound.noDeliveries', dead: 'webhooks:outbound.noFailed', pending: 'webhooks:outbound.noPending' };

interface Props {
  serverUrl: string;
  item: OutboundSubscriptionDto;
  /** 목록 응답으로 목록 행과 상세의 구독을 맞춘다. */
  onSubscription(subscription: OutboundSubscriptionDto): void;
  onDelivered(): void;
  list: ReturnType<typeof useRecordList<DeliveryDto>>;
  filter: DeliveryFilter;
  onFilter(filter: DeliveryFilter): void;
}

/** 나가는 웹훅의 전달 기록: 거르기, 새로 고침, 실패한 건의 다시 보내기. */
export function OutboundDeliveries({ serverUrl, item, onSubscription, onDelivered, list, filter, onFilter }: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const [sending, setSending] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const resend = useRef(new Map<string, View | null>());
  const refreshButton = useRef<View>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  async function redeliver(delivery: DeliveryDto) {
    if (sending) return;
    const order = (list.items ?? []).filter(entry => entry.state === 'dead').map(entry => entry.id);
    const next = order[order.indexOf(delivery.id) + 1];
    setSending(delivery.id); setNotice(null);
    let active = item.active;
    try {
      const outcome = await createApiClient(serverUrl).redeliverOutboundDelivery(item.id, delivery.id);
      if (!alive.current) return;
      if (outcome === 'dead') setNotice({ id: delivery.id, text: translate('webhooks:outbound.redeliveryFailed') });
      else if (outcome === 'skipped') setNotice({ id: delivery.id, text: translate('webhooks:outbound.redeliveryError') });
      await list.refresh();
      if (outcome === 'delivered') onDelivered();
    } catch (cause) {
      if (!alive.current) return;
      if (cause instanceof ApiHttpError && cause.status === 409) {
        active = false;
        onSubscription({ ...item, active: false });
        setNotice({ id: delivery.id, text: translate('webhooks:outbound.redeliveryDisabled') });
        await list.refresh(); onDelivered();
      } else setNotice({ id: delivery.id, text: translate('webhooks:outbound.redeliveryError') });
    } finally {
      if (alive.current) {
        setSending(null);
        focusSoon(() => (active ? resend.current.get(delivery.id) ?? (next ? resend.current.get(next) : null) : null) ?? refreshButton.current);
      }
    }
  }

  return <View style={{ gap: t.spacing.sm }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
      <View style={form.grow}>
        <SettingsSegmentedControl<DeliveryFilter> id="outbound-filter" value={filter} wrap onChange={onFilter}
          options={DELIVERY_FILTERS.map(option => ({ value: option.value, label: translate(option.label) }))} />
      </View>
      <View ref={refreshButton}><RefreshButton testID="outbound-deliveries-refresh" busy={list.refreshing} onPress={() => void list.refresh()} /></View>
    </View>
    {list.failed ? <View testID="outbound-deliveries-error" style={{ gap: t.spacing.sm }}>
      <Text accessibilityRole="alert" selectable style={form.errorHelp}>{translate('webhooks:outbound.deliveriesError')}</Text>
      <View style={form.actions}><SettingsAction testID="outbound-deliveries-retry" label={translate('webhooks:common.retry')} onPress={() => void list.reload()} /></View>
    </View> : list.items === null ? <FrameLoading testID="outbound-deliveries-loading" inline text={translate('webhooks:common.loading')} />
      : !list.items.length ? <SettingsNotice text={translate(EMPTY_TEXT[filter])} />
        : <View>{list.items.map((delivery, index) => <ConnectionRecord key={delivery.id} testID={`outbound-delivery-${delivery.id}`}
          title={`${eventLabel(delivery.event_type)} · ${deliveryStateLabel(delivery.state)}`} danger={delivery.state === 'dead'}
          pieces={deliveryPieces(delivery, formatClock).map(text => ({ text }))} notice={notice?.id === delivery.id ? notice.text : undefined} noticeID={`outbound-delivery-notice-${delivery.id}`}
          last={index === list.items!.length - 1}
          action={delivery.state === 'dead' && item.active ? <SettingsAction actionRef={node => { resend.current.set(delivery.id, node); }} testID={`outbound-resend-${delivery.id}`} busy={sending === delivery.id}
            label={translate(sending === delivery.id ? 'webhooks:outbound.sending' : 'webhooks:outbound.resend')} onPress={() => void redeliver(delivery)} /> : undefined} />)}</View>}
  </View>;
}
