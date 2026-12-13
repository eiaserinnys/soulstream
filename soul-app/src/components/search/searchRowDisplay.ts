import type { Session } from '../../api/types';
import { translate } from '../../i18n/appI18n';
import { formatShortRelativeTime } from '../../lib/relative-time';
import { SESSION_STATUS_KEYS } from '../../lib/session-status-keys';
import type { SearchScope } from '../../../../packages/search-contract/src/search_model';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../../packages/search-contract/src/session_search_rows';
import { leadSearchExcerpt } from '../../../../packages/search-contract/src/search_highlight';

const EVENT_LABEL_KEYS: Record<string, string> = {
  user_message: 'ui:chat.message',
  user_text: 'ui:chat.message',
  intervention_sent: 'ui:chat.intervention',
  assistant_message: 'app-sessions:search.responseBadge',
  assistant_text: 'app-sessions:search.responseBadge',
  text_delta: 'app-sessions:search.responseBadge',
  result: 'app-chat:tool.result',
  complete: 'ui:chat.done',
  thinking: 'app-sessions:search.thinkingRecords',
  thinking_start: 'app-sessions:search.thinkingRecords',
  thinking_delta: 'app-sessions:search.thinkingRecords',
  thinking_end: 'app-sessions:search.thinkingRecords',
  tool_start: 'app-sessions:search.toolRecords',
  tool_use: 'app-sessions:search.toolRecords',
  tool_result: 'app-sessions:search.toolRecords',
};

const SOURCE_LABEL_KEYS: Record<string, string> = {
  turn_summary: 'app-sessions:search.turnSummaryBadge',
  highlight: 'ui:session.highlights',
  story: 'ui:session.plot',
  session_title: 'app-sessions:search.sessionName',
  session: 'app-sessions:search.sessionName',
};

const SOURCE_ICONS: Record<string, string> = {
  turn_summary: 'list-outline',
  highlight: 'color-wand-outline',
  story: 'book-outline',
  session_title: 'chatbox-outline',
  session: 'chatbox-outline',
};

const EVENT_ICONS: Record<string, string> = {
  user_message: 'person-outline',
  user_text: 'person-outline',
  intervention_sent: 'person-outline',
  assistant_message: 'chatbubble-ellipses-outline',
  assistant_text: 'chatbubble-ellipses-outline',
  text_delta: 'chatbubble-ellipses-outline',
  result: 'chatbubble-ellipses-outline',
  complete: 'chatbubble-ellipses-outline',
  thinking: 'bulb-outline',
  thinking_start: 'bulb-outline',
  thinking_delta: 'bulb-outline',
  thinking_end: 'bulb-outline',
  tool_start: 'construct-outline',
  tool_result: 'construct-outline',
};

export interface SearchRowDisplay {
  title: string | null;
  meta: string;
  excerpt: string;
  time: string;
  status: string;
  statusLabel: string;
  reviewRequired: boolean;
  archived: boolean;
  representative: SessionSearchMatch | undefined;
  accessibilityLabel: string;
}

export function resolveSearchRowDisplay({
  row,
  session,
  folderName,
  showFolder,
  scope,
  query,
  titlePending,
  nowMs = Date.now(),
}: {
  row: SessionSearchRow;
  session: Session | undefined;
  folderName: string | null | undefined;
  showFolder: boolean;
  scope: SearchScope;
  query: string;
  titlePending: boolean;
  nowMs?: number;
}): SearchRowDisplay {
  const contractTitle = row.session?.title.trim() || null;
  const knownTitle = session?.displayName?.trim() || null;
  const title = contractTitle ?? knownTitle ?? (titlePending ? null : translate('app-sessions:search.untitled'));
  const status = row.session?.status ?? session?.status ?? '';
  const statusKey = SESSION_STATUS_KEYS[status];
  const statusLabel = statusKey ? translate(statusKey) : status;
  const matches = scope === 'sessions' ? [] : row.matches;
  const representative = matches[0];
  const rawExcerpt = representative?.excerpt.trim()
    || (scope === 'sessions' ? '' : row.session?.excerpt.trim() || '');
  const excerpt = rawExcerpt.length > 0
    ? leadSearchExcerpt(rawExcerpt, query)
    : '';
  const meta = [
    row.session?.card_title ?? session?.cardTitle,
    row.session?.agent_name ?? session?.agentName,
    showFolder ? row.session?.folder_name ?? folderName : null,
  ]
    .map((part) => part?.trim())
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' / ');
  const updatedAt = row.session?.updated_at ?? session?.updatedAt ?? null;
  const displayTitle = title ?? translate('app-sessions:search.titleLoading');
  return {
    title,
    meta,
    excerpt,
    time: updatedAt ? formatShortRelativeTime(updatedAt, nowMs) : '',
    status,
    statusLabel,
    reviewRequired: row.session?.review_required === true || session?.reviewRequired === true,
    archived: session?.historyArchived === true,
    representative,
    accessibilityLabel: [displayTitle, statusLabel, excerpt]
      .filter((part) => part.length > 0)
      .join(', '),
  };
}

export function searchMatchSourceLabel(match: SessionSearchMatch): string {
  const key = SOURCE_LABEL_KEYS[match.source]
    ?? EVENT_LABEL_KEYS[match.event_type ?? ''];
  return key ? translate(key) : (match.event_type ?? '').replaceAll('_', ' ');
}

export function searchMatchSourceIcon(match: SessionSearchMatch): string {
  return SOURCE_ICONS[match.source]
    ?? EVENT_ICONS[match.event_type ?? '']
    ?? 'chatbox-outline';
}
