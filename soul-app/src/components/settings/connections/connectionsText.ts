import type { PersistentSessionResource } from '../../../api/persistentSessionEndpoints';
import { getAppLocale, translate } from '../../../i18n/appI18n';
import { clock24Options } from '../../../../../packages/i18n/src/app';

export const MANUAL_TARGET = 'manual';
export const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 올해가 아니면 연도까지, 시각은 요청할 때만. */
export function formatStamp(value: string, withTime = false, now = Date.now()) {
  const date = new Date(value);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat(getAppLocale(), {
    ...(sameYear ? {} : { year: 'numeric' as const }), month: 'short', day: 'numeric', ...(withTime ? clock24Options : {}),
  }).format(date);
}

/** 기록 시각. 오늘이면 시각만, 아니면 날짜와 시각이고 올해가 아니면 연도까지. */
export function formatClock(value: string, now = Date.now()) {
  const date = new Date(value);
  const today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  return new Intl.DateTimeFormat(getAppLocale(), {
    ...(sameDay ? {} : { ...(date.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' as const }), month: 'long' as const, day: 'numeric' as const }),
    ...clock24Options,
  }).format(date);
}

export const sessionLabel = (session: Pick<PersistentSessionResource, 'display_name' | 'agent_name'>) =>
  session.display_name || translate('webhooks:common.sessionName', { agent: session.agent_name || translate('webhooks:common.agent') });
export const sessionShortLabel = (id: string) => translate('webhooks:common.sessionIdShort', { id: id.slice(0, 8) });
