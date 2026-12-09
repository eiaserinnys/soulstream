import { useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';

import type { InboundWebhookDto, OutboundSubscriptionDto } from '../../../api/webhooksEndpoints';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { ConnectionFlow, ConnectionLine, ConnectionRow, type MetaPiece } from '../connections/ConnectionRow';
import { PastRow } from '../connections/PastRow';
import { formatStamp, sessionShortLabel } from '../connections/connectionsText';
import { SettingsAction, SettingsFormGroup, SettingsListHeader, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import type { SettingsWebhookDestination } from '../SettingsWorkspaceContext';
import { disabledText, eventTypesLabel, hostOf, lastReceivedLabel, pastDate } from './webhooksText';
import type { WebhooksData } from './useWebhooksData';

const FIRST_LOAD_ROWS_HEIGHT = 56;
type Rows = Map<string, View | null>;

interface Props {
  flattened: boolean;
  data: WebhooksData;
  names: Map<string, string>;
  inboundAdd: RefObject<View | null>;
  outboundAdd: RefObject<View | null>;
  rows: Rows;
  onOpen(destination: SettingsWebhookDestination): void;
}

/** 위는 들어오는 웹훅, 아래는 나가는 웹훅. 구역마다 따로 읽고 따로 실패한다. */
export function WebhooksList({ flattened, data, names, inboundAdd, outboundAdd, rows, onOpen }: Props) {
  const { t: translate } = useTranslation();
  return <SettingsSection id="webhooks" title={translate('settings:tabs.webhooks.label')} flattened={flattened} fullWidthChildIndexes={[0, 1]}>
    <SettingsFormGroup>
      <ListHead title={translate('webhooks:inbound.title')} addID="inbound-add" addLabel={translate('webhooks:inbound.create')} addRef={inboundAdd} onAdd={() => onOpen({ kind: 'inboundCreate' })} />
      <Body id="inbound" failed={data.inbound.failed} loaded={data.inbound.items !== null} errorText={translate('webhooks:inbound.loadError')} onRetry={() => void data.inbound.reload()}>
        {data.inbound.items ? <InboundRows items={data.inbound.items} names={names} rows={rows} onOpen={id => onOpen({ kind: 'inbound', id })} /> : null}
      </Body>
    </SettingsFormGroup>
    <SettingsFormGroup>
      <ListHead title={translate('webhooks:outbound.title')} addID="outbound-add" addLabel={translate('webhooks:outbound.create')} addRef={outboundAdd} onAdd={() => onOpen({ kind: 'outboundCreate' })} />
      <Body id="outbound" failed={data.outbound.failed} loaded={data.outbound.items !== null} errorText={translate('webhooks:outbound.loadError')} onRetry={() => void data.outbound.reload()}>
        {data.outbound.items ? <OutboundRows items={data.outbound.items} names={names} rows={rows} onOpen={id => onOpen({ kind: 'outbound', id })} /> : null}
      </Body>
    </SettingsFormGroup>
  </SettingsSection>;
}

function ListHead({ title, addID, addLabel, addRef, onAdd }: { title: string; addID: string; addLabel: string; addRef: RefObject<View | null>; onAdd(): void }) {
  return <SettingsListHeader title={title}><SettingsAction actionRef={addRef} testID={addID} label={addLabel} onPress={onAdd} /></SettingsListHeader>;
}

/** 제목 아래의 자리: 읽는 중, 읽기 실패와 다시 시도, 아니면 내용. */
function Body({ id, failed, loaded, errorText, onRetry, children }: { id: string; failed: boolean; loaded: boolean; errorText: string; onRetry(): void; children: React.ReactNode }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  if (failed) return <View testID={`${id}-load-error`} style={{ gap: t.spacing.sm }}>
    <Text accessibilityRole="alert" selectable style={form.errorHelp}>{errorText}</Text>
    <View style={form.actions}><SettingsAction testID={`${id}-retry`} label={translate('webhooks:common.retry')} onPress={onRetry} /></View>
  </View>;
  if (!loaded) return <FrameLoading testID={`${id}-loading`} inline style={{ minHeight: FIRST_LOAD_ROWS_HEIGHT }} text={translate('webhooks:common.loading')} />;
  return <View>{children}</View>;
}

function InboundRows({ items, names, rows, onOpen }: { items: InboundWebhookDto[]; names: Map<string, string>; rows: Rows; onOpen(id: string): void }) {
  const { t: translate } = useTranslation();
  const [showPast, setShowPast] = useState(false);
  if (!items.length) return <SettingsNotice text={translate('webhooks:inbound.empty')} />;
  const active = items.filter(item => item.state === 'active');
  const past = items.filter(item => item.state !== 'active');
  const row = (item: InboundWebhookDto, isPast: boolean, last: boolean) => {
    const pieces: MetaPiece[] = [];
    if (isPast) pieces.push({ text: pastDate(item) });
    else if (item.expires_at !== null) pieces.push({ text: translate('webhooks:common.expiresAt', { date: formatStamp(item.expires_at, true) }) });
    pieces.push({ text: lastReceivedLabel(item.recent?.last_received_at ?? item.last_used_at) });
    if (item.recent && item.recent.count_24h > 0) pieces.push({ text: translate('webhooks:inbound.requests24h', { count: item.recent.count_24h }) });
    if (item.recent && item.recent.failed_24h > 0) pieces.push({ text: translate('webhooks:inbound.failures24h', { count: item.recent.failed_24h }), danger: true });
    return <ConnectionRow key={item.id} testID={`inbound-row-${item.id}`} title={item.label} last={last} rowRef={node => { rows.set(`inbound-${item.id}`, node); }} onPress={() => onOpen(item.id)}>
      <ConnectionLine text={names.get(item.target_session_id) ?? sessionShortLabel(item.target_session_id)} />
      <ConnectionFlow pieces={pieces} />
    </ConnectionRow>;
  };
  return <>
    {active.length ? active.map((item, index) => row(item, false, index === active.length - 1 && !past.length)) : <SettingsNotice text={translate('webhooks:inbound.noActive')} />}
    {past.length ? <>
      <PastRow testID="inbound-past" title={translate('webhooks:inbound.past')} count={past.length} expanded={showPast} onPress={() => setShowPast(open => !open)} />
      {showPast ? past.map((item, index) => row(item, true, index === past.length - 1)) : null}
    </> : null}
  </>;
}

function OutboundRows({ items, names, rows, onOpen }: { items: OutboundSubscriptionDto[]; names: Map<string, string>; rows: Rows; onOpen(id: string): void }) {
  const { t: translate } = useTranslation();
  if (!items.length) return <SettingsNotice text={translate('webhooks:outbound.empty')} />;
  return <>{items.map((item, index) => {
    const off = disabledText(item);
    const pieces: MetaPiece[] = [];
    if (off) pieces.push({ text: off.text, danger: off.danger });
    const events = eventTypesLabel(item.event_types);
    if (events) pieces.push({ text: events });
    if (item.active && (item.recent_failures ?? 0) > 0) pieces.push({ text: translate('webhooks:outbound.failures24h', { count: item.recent_failures }), danger: true });
    return <ConnectionRow key={item.id} testID={`outbound-row-${item.id}`} title={item.label} dim={!item.active} last={index === items.length - 1}
      rowRef={node => { rows.set(`outbound-${item.id}`, node); }} onPress={() => onOpen(item.id)}>
      <ConnectionLine dim={!item.active} text={names.get(item.target_session_id) ?? sessionShortLabel(item.target_session_id)} />
      <ConnectionFlow dim={!item.active} pieces={pieces} />
      <ConnectionLine dim={!item.active} identifier text={hostOf(item.url)} />
    </ConnectionRow>;
  })}</>;
}
