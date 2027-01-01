import type { ApiRequestContext } from './clientCore';

export type WebhookAuthModeDto = 'key' | 'signature';
export type InboundStateDto = 'active' | 'expired' | 'revoked';
export interface InboundRecentDto { count_24h: number; failed_24h: number; last_received_at: string | null }
export interface ReactionRowDto { values: unknown[]; enabled: boolean; last_seen_at: string | null }
export interface ReactionRulesDto { keys: string[]; new_rows_enabled: boolean; rows: ReactionRowDto[] }
export type ReactionChangeDto =
  | { keys: string[]; new_rows_enabled: boolean; previous_keys?: string[] }
  | { keys: string[]; values: unknown[]; enabled: boolean; create_only?: boolean };
export interface InboundWebhookDto {
  id: string;
  label: string;
  target_session_id: string;
  auth_mode: WebhookAuthModeDto;
  preamble: string | null;
  url: string;
  key_url?: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  state: InboundStateDto;
  recent?: InboundRecentDto;
  reaction_rules?: ReactionRulesDto;
}
export type InboundWebhookIssuedDto = InboundWebhookDto & { secret: string };
export interface InboundWebhookIssue {
  target_session_id: string;
  label: string;
  auth_mode: WebhookAuthModeDto;
  preamble: string | null;
  expires_in_seconds: number | null;
}
export type InboundRequestStatusDto = 'filtered' | 'accepted' | 'processing' | 'completed' | 'failed';
export interface InboundRequestDto {
  request_id: string;
  last_error?: string;
  can_replay?: boolean;
  status: InboundRequestStatusDto;
  session: { state: 'running' | 'idle' | 'error' | 'stopped' };
  received_at: string;
}

export type OutboundEventDto = 'session.reply' | 'session.question' | 'session.failed' | 'session.ended';
export type DeliveryStateDto = 'pending' | 'delivered' | 'dead';
export type RedeliverOutcomeDto = 'delivered' | 'retrying' | 'dead' | 'skipped';
export interface OutboundSubscriptionDto {
  id: string;
  label: string;
  target_session_id: string;
  event_types: OutboundEventDto[];
  url: string;
  active: boolean;
  disabled_reason: string | null;
  consecutive_failures: number;
  created_at: string;
  updated_at: string;
  recent_failures?: number;
}
export interface OutboundWebhookInput { target_session_id: string; label: string; url: string; event_types: OutboundEventDto[] }
export interface OutboundWebhookCreatedDto { subscription: OutboundSubscriptionDto; signing_secret: string }
export interface DeliveryDto {
  id: string;
  event_id: number;
  event_type: OutboundEventDto;
  state: DeliveryStateDto;
  attempt_count: number;
  next_attempt_at: string;
  last_status: number | null;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
}

export function createWebhooksEndpoints({ base, authFetch, readJson, requireOk }: ApiRequestContext) {
  const inbound = `${base}/api/webhooks/inbound`;
  const outbound = `${base}/api/webhooks/outbound`;
  const json = (method: string, body: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return {
    listInboundWebhooks: (): Promise<InboundWebhookDto[]> => authFetch(inbound).then(res => readJson(res, 'listInboundWebhooks')),
    issueInboundWebhook: (input: InboundWebhookIssue): Promise<InboundWebhookIssuedDto> =>
      authFetch(inbound, json('POST', input)).then(res => readJson(res, 'issueInboundWebhook')),
    getReactionRules: (id: string): Promise<ReactionRulesDto> =>
      authFetch(`${inbound}/${encodeURIComponent(id)}/rules`).then(res => readJson(res, 'getReactionRules')),
    changeReactionRules: (id: string, change: ReactionChangeDto): Promise<ReactionRulesDto> =>
      authFetch(`${inbound}/${encodeURIComponent(id)}/rules`, json('PATCH', change)).then(res => readJson(res, 'changeReactionRules')),
    listInboundWebhookRequests: (id: string, limit = 20): Promise<InboundRequestDto[]> =>
      authFetch(`${inbound}/${encodeURIComponent(id)}/requests?limit=${limit}`)
        .then(res => readJson<{ items: InboundRequestDto[] }>(res, 'listInboundWebhookRequests')).then(result => result.items),
    replayInboundWebhookRequest: (id: string, requestId: string): Promise<void> =>
      authFetch(`${inbound}/${encodeURIComponent(id)}/requests/replay`, json('POST', { request_id: requestId }))
        .then(res => requireOk(res, 'replayInboundWebhookRequest')),
    revokeInboundWebhook: (id: string): Promise<void> =>
      authFetch(`${inbound}/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(res => requireOk(res, 'revokeInboundWebhook')),
    listOutboundWebhooks: (): Promise<OutboundSubscriptionDto[]> =>
      authFetch(outbound).then(res => readJson<{ subscriptions: OutboundSubscriptionDto[] }>(res, 'listOutboundWebhooks')).then(result => result.subscriptions),
    createOutboundWebhook: (input: OutboundWebhookInput): Promise<OutboundWebhookCreatedDto> =>
      authFetch(outbound, json('POST', input)).then(res => readJson(res, 'createOutboundWebhook')),
    listOutboundDeliveries: (id: string, state?: DeliveryStateDto): Promise<DeliveryDto[]> =>
      authFetch(`${outbound}/${encodeURIComponent(id)}/deliveries${state ? `?state=${state}` : ''}`)
        .then(res => readJson<{ deliveries: DeliveryDto[] }>(res, 'listOutboundDeliveries')).then(result => result.deliveries),
    redeliverOutboundDelivery: (id: string, deliveryId: string): Promise<RedeliverOutcomeDto> =>
      authFetch(`${outbound}/${encodeURIComponent(id)}/deliveries/${encodeURIComponent(deliveryId)}/redeliver`, { method: 'POST' })
        .then(res => readJson<{ outcome: RedeliverOutcomeDto }>(res, 'redeliverOutboundDelivery')).then(result => result.outcome),
    setOutboundWebhookActive: (id: string, active: boolean): Promise<OutboundSubscriptionDto> =>
      authFetch(`${outbound}/${encodeURIComponent(id)}`, json('PATCH', { active }))
        .then(res => readJson<{ subscription: OutboundSubscriptionDto }>(res, 'setOutboundWebhookActive')).then(result => result.subscription),
    deleteOutboundWebhook: (id: string): Promise<void> =>
      authFetch(`${outbound}/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(res => requireOk(res, 'deleteOutboundWebhook')),
  };
}
