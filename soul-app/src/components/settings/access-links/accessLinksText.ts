import type { AccessLinkDto, AccessLinkGrant } from '../../../api/accessLinksEndpoints';
import type { PersistentSessionResource } from '../../../api/persistentSessionEndpoints';
import { getAppLocale, translate } from '../../../i18n/appI18n';
import { clock24Options } from '../../../../../packages/i18n/src/app';

export const PERMISSIONS: readonly { value: AccessLinkGrant; label: string; help?: string }[] = [
  { value: 'send', label: 'webhooks:access.send' },
  { value: 'read_own', label: 'webhooks:access.readOwn', help: 'webhooks:access.readOwnHelp' },
  { value: 'read_history', label: 'webhooks:access.readHistory', help: 'webhooks:access.readHistoryHelp' },
  { value: 'control', label: 'webhooks:access.control' },
];
export const DEFAULT_PERMISSIONS: AccessLinkGrant[] = ['send', 'read_own'];
export const DURATIONS = [
  { id: '3600', label: 'webhooks:common.oneHour' },
  { id: '86400', label: 'webhooks:common.oneDay' },
  { id: '604800', label: 'webhooks:common.sevenDays' },
  { id: '2592000', label: 'webhooks:common.thirtyDays' },
] as const;
export const DEFAULT_DURATION = '86400';
export const MANUAL_TARGET = 'manual';
export const LABEL_MAX = 80;
export const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AccessLinkState = 'active' | 'expired' | 'revoked';
export const accessLinkState = (link: AccessLinkDto, now = Date.now()): AccessLinkState =>
  link.revoked_at ? 'revoked' : Date.parse(link.expires_at) <= now ? 'expired' : 'active';

/** 올해가 아니면 연도까지, 시각은 요청할 때만. */
export function formatStamp(value: string, withTime = false, now = Date.now()) {
  const date = new Date(value);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(getAppLocale(), {
    ...(sameYear ? {} : { year: 'numeric' as const }), month: 'short', day: 'numeric', ...(withTime ? clock24Options : {}),
  }).format(date);
}

export function lastUsedText(value: string | null, now = Date.now()) {
  if (!value) return translate('webhooks:access.neverUsed');
  const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60000));
  if (minutes < 60) return translate('webhooks:access.usedMinutes', { count: minutes });
  if (minutes < 1440) return translate('webhooks:access.usedHours', { count: Math.floor(minutes / 60) });
  if (minutes < 2880) return translate('webhooks:access.usedYesterday');
  if (minutes < 10080) return translate('webhooks:access.usedDays', { count: Math.floor(minutes / 1440) });
  return translate('webhooks:access.usedDate', { date: formatStamp(value) });
}

export const sessionLabel = (session: Pick<PersistentSessionResource, 'display_name' | 'agent_name'>) =>
  session.display_name || translate('webhooks:common.sessionName', { agent: session.agent_name || translate('webhooks:common.agent') });
export const sessionShortLabel = (id: string) => translate('webhooks:common.sessionIdShort', { id: id.slice(0, 8) });

export const permissionsText = (permissions: readonly AccessLinkGrant[]) =>
  permissions.map(value => { const known = PERMISSIONS.find(item => item.value === value); return known ? translate(known.label) : value; }).join(', ');
