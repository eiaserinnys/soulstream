import { useCallback, useEffect, useRef } from 'react';
import { ScrollView, View } from 'react-native';

import { useTokens } from '../../../theme';
import { sessionLabel } from '../connections/connectionsText';
import { focusSoon } from '../connections/focus';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { settingsPanelPage } from '../SettingsFormParts';
import { useSettingsWorkspace, type SettingsWebhookDestination } from '../SettingsWorkspaceContext';
import { InboundCreate } from './InboundCreate';
import { InboundDetail } from './InboundDetail';
import { OutboundCreate } from './OutboundCreate';
import { OutboundDetail } from './OutboundDetail';
import { WebhooksList } from './WebhooksList';
import { useWebhooksData } from './useWebhooksData';

interface Props { flattened: boolean; serverUrl: string; active: boolean }
type Section = 'inbound' | 'outbound';

export function WebhooksSettingsSection(props: Props) {
  return <Webhooks key={props.serverUrl} {...props} />;
}

function Webhooks({ flattened, serverUrl, active }: Props) {
  const t = useTokens();
  const workspace = useSettingsWorkspace();
  const destination: SettingsWebhookDestination = workspace?.destinations.webhooks ?? { kind: 'list' };
  const setDestination = workspace?.setDestination;
  const data = useWebhooksData(serverUrl, active && (workspace?.screenActive ?? true));
  const inboundAdd = useRef<View>(null);
  const outboundAdd = useRef<View>(null);
  const rows = useRef(new Map<string, View | null>());
  const returnTo = useRef<{ row: string } | { add: Section } | null>(null);
  const previous = useRef(destination.kind);

  const toList = useCallback(() => setDestination?.('webhooks', { kind: 'list' }), [setDestination]);
  /** 상세에서 폐기나 삭제가 끝났다. 그 구역만 다시 읽고 초점은 그 구역의 만들기 단추로 간다. */
  const removed = (section: Section) => { returnTo.current = { add: section }; void data[section].reload(); toList(); };

  useEffect(() => {
    const was = previous.current;
    previous.current = destination.kind;
    if (destination.kind !== 'list' || was === 'list') return;
    if (was === 'inboundCreate') { void data.inbound.reload(); returnTo.current = { add: 'inbound' }; }
    if (was === 'outboundCreate') { void data.outbound.reload(); returnTo.current = { add: 'outbound' }; }
    const target = returnTo.current;
    returnTo.current = null;
    focusSoon(() => !target ? null : 'add' in target ? (target.add === 'inbound' ? inboundAdd : outboundAdd).current : rows.current.get(target.row));
  }, [destination.kind, data.inbound.reload, data.outbound.reload]);

  // 다른 항목으로 옮기면 1회 값을 쥔 만들기 화면을 떠난 것이다.
  const creating = destination.kind === 'inboundCreate' || destination.kind === 'outboundCreate';
  useEffect(() => { if (!active && creating) toList(); }, [active, creating, toList]);
  // 되살린 상세가 목록에 없으면 목록으로 돌아간다.
  const gone = (destination.kind === 'inbound' && data.inbound.items && !data.inbound.items.some(item => item.id === destination.id))
    || (destination.kind === 'outbound' && data.outbound.items && !data.outbound.items.some(item => item.id === destination.id));
  useEffect(() => { if (gone) toList(); }, [gone, toList]);

  const names = new Map(data.sessions?.map(session => [session.session_id, sessionLabel(session)]));
  const common = { flattened, serverUrl, sessions: data.sessions, names };
  const detail = destination.kind === 'list' ? null : destination.kind === 'inboundCreate'
    ? <InboundCreate {...common} onDone={toList} />
    : destination.kind === 'outboundCreate' ? <OutboundCreate {...common} onDone={toList} />
      : destination.kind === 'inbound'
        ? <InboundDetail {...common} item={data.inbound.items?.find(item => item.id === destination.id) ?? null} onRemoved={() => removed('inbound')} />
        : <OutboundDetail {...common} item={data.outbound.items?.find(item => item.id === destination.id) ?? null} data={data.outbound} onRemoved={() => removed('outbound')} onGone={() => removed('outbound')} />;
  const open = (next: SettingsWebhookDestination) => {
    returnTo.current = next.kind === 'inbound' || next.kind === 'outbound' ? { row: `${next.kind}-${next.id}` } : null;
    setDestination?.('webhooks', next);
  };

  return <View testID="webhooks-panel" style={{ flex: 1, minHeight: 0 }}>
    <ScrollView {...settingsPanelPage(t, destination.kind !== 'list')} testID="settings-webhooks-list-scroll">
      <WebhooksList flattened={flattened} data={data} names={names} inboundAdd={inboundAdd} outboundAdd={outboundAdd} rows={rows.current} onOpen={open} />
    </ScrollView>
    {detail ? <SettingsPageScroll key={JSON.stringify(destination)} {...settingsPanelPage(t, false)} testID="settings-webhooks-detail-scroll">{detail}</SettingsPageScroll> : null}
  </View>;
}
