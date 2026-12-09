import type { DeliveryDto, DeliveryStateDto, InboundRequestDto, InboundWebhookDto, OutboundEventDto, OutboundSubscriptionDto } from '../../../api/webhooksEndpoints';
import { getAppLocale, translate } from '../../../i18n/appI18n';
import { formatStamp } from '../connections/connectionsText';

export const PREAMBLE_MAX = 4000;
export const INBOUND_LABEL_MAX = 80;
export const OUTBOUND_LABEL_MAX = 200;
export const URL_MAX = 2048;

export const DURATIONS = [
  { id: 'none', seconds: null, label: 'webhooks:inbound.unlimited' },
  { id: 'day', seconds: 86400, label: 'webhooks:common.oneDay' },
  { id: 'week', seconds: 604800, label: 'webhooks:common.sevenDays' },
  { id: 'month', seconds: 2592000, label: 'webhooks:common.thirtyDays' },
  { id: 'quarter', seconds: 7776000, label: 'webhooks:inbound.ninetyDays' },
  { id: 'year', seconds: 31536000, label: 'webhooks:inbound.oneYear' },
] as const;
export type DurationId = typeof DURATIONS[number]['id'];

export const EVENTS: readonly { value: OutboundEventDto; id: string; label: string; help?: string }[] = [
  { value: 'session.reply', id: 'reply', label: 'webhooks:outbound.reply' },
  { value: 'session.question', id: 'question', label: 'webhooks:outbound.question', help: 'webhooks:outbound.questionHelp' },
  { value: 'session.failed', id: 'sessionFailed', label: 'webhooks:outbound.sessionFailed', help: 'webhooks:outbound.sessionFailedHelp' },
  { value: 'session.ended', id: 'sessionEnded', label: 'webhooks:outbound.sessionEnded', help: 'webhooks:outbound.sessionEndedHelp' },
];
export const DEFAULT_EVENTS: OutboundEventDto[] = ['session.reply', 'session.question', 'session.failed'];
export const DELIVERY_FILTERS: readonly { value: 'all' | 'dead' | 'pending'; label: string }[] = [
  { value: 'all', label: 'webhooks:outbound.all' },
  { value: 'dead', label: 'webhooks:outbound.failed' },
  { value: 'pending', label: 'webhooks:outbound.pending' },
];

export const validHttps = (value: string) => { try { return new URL(value).protocol === 'https:'; } catch { return false; } };
export const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

export const eventTypesLabel = (types: readonly OutboundEventDto[]) =>
  EVENTS.filter(event => types.includes(event.value)).map(event => translate(event.label)).join(', ');
export const eventLabel = (type: OutboundEventDto) => { const known = EVENTS.find(event => event.value === type); return known ? translate(known.label) : type; };

export function pastDate(item: InboundWebhookDto) {
  const revoked = item.state === 'revoked';
  return translate(revoked ? 'webhooks:common.revokedAt' : 'webhooks:common.expiredAt', { date: formatStamp(revoked ? item.revoked_at ?? item.created_at : item.expires_at ?? item.created_at) });
}

export function inboundDescription(item: InboundWebhookDto) {
  if (item.state === 'revoked') return translate('webhooks:inbound.revokedDetail', { date: formatStamp(item.revoked_at ?? item.created_at) });
  if (item.state === 'expired') return translate('webhooks:inbound.expiredDetail', { date: formatStamp(item.expires_at ?? item.created_at) });
  return translate(item.auth_mode === 'key' ? 'webhooks:inbound.bearerHelp' : 'webhooks:inbound.signatureHelp');
}

export function lastReceivedLabel(value: string | null, now = Date.now()) {
  if (!value) return translate('webhooks:inbound.neverReceived');
  const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60000));
  if (minutes < 60) return translate('webhooks:inbound.receivedMinutes', { count: minutes });
  if (minutes < 1440) return translate('webhooks:inbound.receivedHours', { count: Math.floor(minutes / 60) });
  if (minutes < 2880) return translate('webhooks:inbound.receivedYesterday');
  if (minutes < 10080) return translate('webhooks:inbound.receivedDays', { count: Math.floor(minutes / 1440) });
  const date = new Intl.DateTimeFormat(getAppLocale(), { month: 'long', day: 'numeric' }).format(new Date(value));
  return translate('webhooks:inbound.receivedDate', { date });
}

export function requestStatusLabel(request: Pick<InboundRequestDto, 'status' | 'session'>) {
  switch (request.status) {
    case 'filtered': return translate('webhooks:inbound.filtered');
    case 'accepted': return translate('webhooks:inbound.accepted');
    case 'completed': return translate('webhooks:inbound.completed');
    case 'failed': return translate('webhooks:inbound.failed');
    case 'processing': return translate(request.session.state === 'running' ? 'webhooks:inbound.processing' : 'webhooks:inbound.stalled');
    default: return request.status;
  }
}

export const deliveryStateLabel = (state: DeliveryStateDto) =>
  translate(state === 'delivered' ? 'webhooks:outbound.delivered' : state === 'pending' ? 'webhooks:outbound.pending' : 'webhooks:outbound.failed');

const CHALLENGE_REASONS = new Set(['verification_failed', 'timeout', 'dns_failed', 'network_error', 'unsafe_callback', 'redirect_forbidden', 'response_too_large']);
export const challengeReasonText = (reason: unknown) =>
  translate(`webhooks:outbound.challenge.${typeof reason === 'string' && CHALLENGE_REASONS.has(reason) ? reason : 'unknown'}`);

const LAST_ERRORS = new Set(['timeout', 'dns_failed', 'network_error', 'unsafe_callback', 'redirect_forbidden', 'response_too_large', 'target_missing', 'access_revoked', 'disabled_while_pending']);
export function lastErrorText(code: string) {
  const http = /^http_(\d{3})$/.exec(code);
  if (http) return translate('webhooks:outbound.response', { status: http[1] });
  return LAST_ERRORS.has(code) ? translate(`webhooks:outbound.deliveryError.${code}`) : code;
}

export function deliveryPieces(item: DeliveryDto, clock: (value: string) => string) {
  const pieces: string[] = [clock(item.created_at)];
  if (item.attempt_count >= 1) pieces.push(translate('webhooks:outbound.attempts', { count: item.attempt_count }));
  if (item.last_status !== null) pieces.push(translate('webhooks:outbound.response', { status: item.last_status }));
  else if (item.last_error !== null) pieces.push(lastErrorText(item.last_error));
  if (item.state === 'pending') pieces.push(translate('webhooks:outbound.nextAttempt', { time: clock(item.next_attempt_at) }));
  return pieces;
}

export function disabledText(item: Pick<OutboundSubscriptionDto, 'active' | 'disabled_reason'>): { text: string; danger: boolean } | null {
  if (item.active) return null;
  if (item.disabled_reason === 'consecutive_failures') return { text: translate('webhooks:outbound.offForFailures'), danger: true };
  if (item.disabled_reason === 'gone') return { text: translate('webhooks:outbound.offForGone'), danger: true };
  return { text: translate('webhooks:outbound.off'), danger: false };
}

export function disabledDetail(reason: string | null) {
  if (reason === 'consecutive_failures') return translate('webhooks:outbound.offForFailuresDetail');
  if (reason === 'gone') return translate('webhooks:outbound.offForGoneDetail');
  return null;
}
