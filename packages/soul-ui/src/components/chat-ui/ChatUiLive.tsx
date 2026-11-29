import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, Lock, RefreshCw, SquareCheck } from 'lucide-react';
import { LIVE_TIMING, liveCardProgress, liveClock, liveNodeTiles, type LiveListBinding, type LiveNode, type LiveRead, type LiveSource, type Node } from '@soulstream/chat-ui';
import { cardElapsed, cardStatusLabel, cardStatusTone } from '../../cards/card-display';
import type { CardRow } from '../../cards/card-types';
import type { SessionSummary } from '../../shared/session-types';
import { useInternalLinkClick } from '../InternalLinkProvider';
import { getSessionStatusLabel } from '../SessionItem';
import { Button } from '../ui/button';
import { StatusChip } from '../ui/status-chip';
import { ChatUiStat } from './ChatUiStat';
import { useLiveCardList, useLiveCards, useLiveNodes, useLiveSessions } from './live/use-live-binding';
import './chat-ui-live.css';

type LiveList = Extract<Node, { kind: 'list' }> & { live: LiveListBinding };
type LiveStats = Extract<Node, { kind: 'stats' }> & { live: NonNullable<Extract<Node, { kind: 'stats' }>['live']> };
type Translate = ReturnType<typeof useTranslation>['t'];
type SourceKey = 'card_list' | 'card' | 'session' | 'node';
type Row = { id: string; number?: number | null; title: string; meta: string[]; badge?: { label: string; tone: string }; value?: string; items?: boolean; href?: string; deleted?: boolean; muted?: boolean };

function LiveIndicator({ stale, at }: { stale: boolean; at: string | number | undefined }) {
  const { t } = useTranslation();
  return <span className="chat-ui-live-indicator" data-state={stale ? 'stale' : 'live'}>
    <span className="chat-ui-live-dot" aria-hidden="true" />
    {stale && at !== undefined ? t('ui.chatUi.live.asOf', { time: liveClock(at) }) : t('ui.chatUi.live.indicator')}
  </span>;
}

/** Name and live indicator share one header line; the indicator appears only once values have arrived. */
function LiveFrame<T>({ label, source, staleAt, children, skeleton, sourceKey }: {
  label?: string; source: LiveSource<T>; staleAt?: (read: Extract<LiveRead<T>, { phase: 'ready' }>) => string | number;
  skeleton: ReactNode; sourceKey: SourceKey; children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation();
  const { read } = source;
  const [skeletonVisible, setSkeletonVisible] = useState(false);
  useEffect(() => {
    if (read.phase !== 'loading') return;
    setSkeletonVisible(false);
    const timer = setTimeout(() => setSkeletonVisible(true), LIVE_TIMING.skeletonDelayMs);
    return () => clearTimeout(timer);
  }, [read.phase]);
  const stale = read.phase === 'ready' && (!source.online || read.refreshFailed);
  return <section className="chat-ui-display-container chat-ui-live" data-phase={read.phase} aria-busy={read.phase === 'loading'}>
    <div className="chat-ui-live-head">
      {label ? <span className="chat-ui-display-label">{label}</span> : null}
      {read.phase === 'ready' ? <LiveIndicator stale={stale} at={staleAt ? staleAt(read) : read.receivedAt} /> : null}
    </div>
    {read.phase === 'loading' ? <div className="chat-ui-live-skeleton" data-visible={skeletonVisible}>{skeleton}</div>
      : read.phase === 'forbidden' ? <div className="chat-ui-live-notice" role="status"><Lock aria-hidden="true" />{t(`ui.chatUi.live.forbidden.${sourceKey}`)}</div>
      : read.phase === 'failed' ? <div className="chat-ui-live-notice" role="alert">
        <CircleAlert aria-hidden="true" data-tone="bad" />{t(`ui.chatUi.live.failed.${sourceKey}`)}
        <Button variant="outline" onClick={source.retry}><RefreshCw aria-hidden="true" />{t('ui.chatUi.live.retry')}</Button>
      </div>
      : read.phase === 'ready' ? children(read.data) : null}
  </section>;
}

function RowSkeleton() {
  return <div className="chat-ui-list" aria-hidden="true">{[0, 1, 2].map(i => <div key={i} className="chat-ui-list-row">
    <div className="chat-ui-list-title"><span className="chat-ui-live-bone" data-size="title" /></div>
    <div className="chat-ui-list-note"><span className="chat-ui-live-bone" data-size="meta" /></div>
    <div className="chat-ui-list-badge"><span className="chat-ui-live-bone" data-size="badge" /></div>
  </div>)}</div>;
}

function LiveRows({ rows, empty }: { rows: Row[]; empty: string }) {
  const handleLink = useInternalLinkClick();
  if (!rows.length) return <div className="chat-ui-live-notice" data-empty="true">{empty}</div>;
  return <div className="chat-ui-list">{rows.map(row => {
    const content = <>
      <div className="chat-ui-list-title" data-deleted={row.deleted} data-muted={row.muted}>{row.number != null && <span>#{row.number} </span>}{row.title}</div>
      {row.meta.length > 0 && <div className="chat-ui-display-meta chat-ui-list-note chat-ui-live-meta" data-wide={row.value === undefined}>{row.meta.map((part, i) => <span key={i}>{part}</span>)}</div>}
      {row.badge && <div className="chat-ui-list-badge"><StatusChip label={row.badge.label} tone={row.badge.tone} /></div>}
      {row.value !== undefined && <div className="chat-ui-display-meta chat-ui-list-value chat-ui-live-value">{row.items && <SquareCheck aria-hidden="true" />}{row.value}</div>}
    </>;
    return row.href
      ? <a key={row.id} className="chat-ui-list-row" href={row.href} onClick={handleLink}>{content}</a>
      : <div key={row.id} className="chat-ui-list-row" data-deleted={row.deleted}>{content}</div>;
  })}</div>;
}

const present = (parts: Array<string | null | undefined>) => parts.filter((part): part is string => !!part);

function cardRow(card: CardRow, t: Translate): Row {
  const progress = liveCardProgress(card.items);
  return {
    id: card.id, number: card.number, title: card.title,
    meta: present([card.assigneeAgent?.agentName ?? card.assigneeAgentId ?? card.assigneeUserId, card.nodeId, cardElapsed(card.updatedAt, t)]),
    badge: { label: cardStatusLabel(card, t), tone: cardStatusTone(card) },
    ...(progress ? { value: progress, items: true } : {}),
    href: `/?card=${encodeURIComponent(card.id)}`,
  };
}

function deletedRow(id: string, card: CardRow | undefined, t: Translate): Row {
  if (!card) return { id, title: t('ui.chatUi.live.deletedCard'), muted: true, meta: [] };
  return { id, number: card.number, title: card.title, deleted: true,
    meta: present([card.assigneeAgent?.agentName ?? card.assigneeAgentId, card.nodeId]),
    badge: { label: t('ui.chatUi.live.deleted'), tone: 'open' } };
}

function sessionRow(session: SessionSummary, t: Translate): Row {
  const title = session.displayName || session.agentName || session.agentSessionId;
  return {
    id: session.agentSessionId, title,
    meta: present([session.agentName === title ? undefined : session.agentName, session.nodeId, session.updatedAt ? cardElapsed(session.updatedAt, t) : undefined]),
    badge: { label: getSessionStatusLabel(session.status, session.sessionType, t), tone: session.status },
    href: `/?session=${encodeURIComponent(session.agentSessionId)}`,
  };
}

function nodeRow(node: LiveNode, t: Translate): Row {
  const cpu = node.resources ? Math.round(node.resources.cpu.usagePercent) : undefined;
  return {
    id: node.nodeId, title: node.nodeId,
    meta: [t('ui.chatUi.live.sessionCount', { count: node.sessionCount ?? 0 })],
    badge: node.connected ? { label: t('ui.chatUi.live.connected'), tone: 'running' } : { label: t('ui.chatUi.live.disconnected'), tone: 'open' },
    ...(cpu === undefined ? {} : { value: t('ui.chatUi.live.cpuValue', { value: cpu }) }),
  };
}

const newestCollected = (nodes: LiveNode[], fallback: number) =>
  nodes.reduce<string | number>((latest, node) => node.resources && Date.parse(node.resources.collectedAt) > new Date(latest).getTime() ? node.resources.collectedAt : latest, 0) || fallback;

function CardListPart({ node, live }: { node: LiveList; live: Extract<LiveListBinding, { source: 'card_list' }> }) {
  const { t } = useTranslation();
  const source = useLiveCardList(live);
  const open = !live.statuses && !live.include_completed;
  return <LiveFrame label={node.label} source={source} sourceKey="card_list" skeleton={<RowSkeleton />}>
    {cards => <LiveRows rows={cards.map(card => cardRow(card, t))} empty={t(open ? 'ui.chatUi.live.empty.card_list' : 'ui.chatUi.live.empty.cards')} />}
  </LiveFrame>;
}

function CardsPart({ node, ids }: { node: LiveList; ids: string[] }) {
  const { t } = useTranslation();
  const source = useLiveCards(ids);
  return <LiveFrame label={node.label} source={source} sourceKey="card" skeleton={<RowSkeleton />}>
    {entries => <LiveRows rows={entries.map(entry => entry.deleted || !entry.card ? deletedRow(entry.id, entry.card, t) : cardRow(entry.card, t))} empty={t('ui.chatUi.live.empty.cards')} />}
  </LiveFrame>;
}

function SessionsPart({ node, ids }: { node: LiveList; ids: string[] }) {
  const { t } = useTranslation();
  const source = useLiveSessions(ids);
  return <LiveFrame label={node.label} source={source} sourceKey="session" skeleton={<RowSkeleton />}>
    {sessions => <LiveRows rows={sessions.map(session => sessionRow(session, t))} empty={t('ui.chatUi.live.empty.session')} />}
  </LiveFrame>;
}

function NodesPart({ node, ids }: { node: LiveList; ids: string[] | undefined }) {
  const { t } = useTranslation();
  const source = useLiveNodes();
  return <LiveFrame label={node.label} source={source} sourceKey="node" skeleton={<RowSkeleton />} staleAt={read => newestCollected(read.data, read.receivedAt)}>
    {nodes => <LiveRows rows={nodes.filter(item => !ids || ids.includes(item.nodeId)).map(item => nodeRow(item, t))} empty={t('ui.chatUi.live.empty.node')} />}
  </LiveFrame>;
}

export function ChatUiLiveList({ node }: { node: LiveList }) {
  const live = node.live;
  switch (live.source) {
    case 'card_list': return <CardListPart node={node} live={live} />;
    case 'card': return <CardsPart node={node} ids={live.card_ids} />;
    case 'session': return <SessionsPart node={node} ids={live.session_ids} />;
    case 'node': return <NodesPart node={node} ids={live.node_ids} />;
  }
}

export function ChatUiLiveStats({ node }: { node: LiveStats }) {
  const { t } = useTranslation();
  const source = useLiveNodes();
  const target = (nodes: LiveNode[]) => nodes.find(item => item.nodeId === node.live.node_id);
  const skeleton = <div className="chat-ui-stats chat-ui-stats-3" aria-hidden="true">{[0, 1, 2].map(i => <div key={i} className="chat-ui-stat">
    <div className="chat-ui-stat-label"><span className="chat-ui-tone-dot" /><span className="chat-ui-live-bone" data-size="meta" /></div>
    <div className="chat-ui-stat-value"><span className="chat-ui-live-bone" data-size="value" /></div>
    <div className="chat-ui-display-meta"><span className="chat-ui-live-bone" data-size="meta" /></div>
  </div>)}</div>;
  return <LiveFrame label={node.label} source={source} sourceKey="node" skeleton={skeleton}
    staleAt={read => target(read.data)?.resources?.collectedAt ?? read.receivedAt}>
    {nodes => {
      const tiles = liveNodeTiles(target(nodes)?.resources);
      if (!tiles) return <div className="chat-ui-live-notice" data-empty="true">{t(target(nodes) ? 'ui.chatUi.live.empty.resources' : 'ui.chatUi.live.empty.node')}</div>;
      return <div className={`chat-ui-stats chat-ui-stats-${tiles.length}`}>{tiles.map(tile => {
        const [label, note] = tile.key === 'cpu' ? [t('ui.chatUi.live.cpu'), t('ui.chatUi.live.cores', { count: tile.cores })]
          : tile.key === 'memory' ? [t('ui.chatUi.live.memory'), t('ui.chatUi.live.memoryOf', { total: tile.totalGiB })]
          : [t('ui.chatUi.live.diskFree'), t('ui.chatUi.live.diskThreshold', { value: tile.thresholdGiB })];
        return <ChatUiStat key={tile.key} label={label} text={tile.value} symbol={tile.unit} note={note} tone={tile.tone} />;
      })}</div>;
    }}
  </LiveFrame>;
}
