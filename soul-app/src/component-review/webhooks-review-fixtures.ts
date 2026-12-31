import type {
  DeliveryDto, InboundRequestDto, InboundWebhookDto, InboundWebhookIssue, InboundWebhookIssuedDto, OutboundSubscriptionDto,
  OutboundWebhookCreatedDto, OutboundWebhookInput, ReactionChangeDto, ReactionRulesDto, RedeliverOutcomeDto,
} from '../api/webhooksEndpoints';
import { ApiHttpError } from '../api/clientCore';

const state = () => new URLSearchParams(window.location.search).get('state') ?? '';
const is = (name: string) => state() === `hooks-${name}`;
const never = () => new Promise<never>(() => {});
const later = () => new Promise(resolve => setTimeout(resolve, 2500));
const failure = (status: number, body: unknown) => new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify(body));
const failedOnce = new Set<string>();
const once = (name: string) => { if (failedOnce.has(name)) return false; failedOnce.add(name); return true; };

export const SAMPLE_INBOUND_URL = 'https://example.test/hooks/in/whk_AbCdEfGhIjKlMnOpQrStUv_0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456';
export const SAMPLE_INBOUND_KEY = 'whk_sample_key_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxYz';
export const SAMPLE_KEY_URL = 'https://example.test/hooks/in/whk_AbCdEfGhIjKlMnOpQrStUv_0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456?key=sample_key_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
export const SAMPLE_SIGNING_SECRET = 'whsec_sampleAbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxYz';
const longName = '공개 예시 이름이 아주 길어지면 줄바꿈 없이 말줄임으로 끊겨야 하는 웹훅 이름입니다 '.repeat(2);
const longHost = 'a-very-long-sample-subdomain-name.another-long-sample-label.example-company-sample.test';
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
const recent = (count: number, failed: number, last: number | null) => ({ count_24h: count, failed_24h: failed, last_received_at: last === null ? null : ago(last) });

const inboundBase = (id: string, label: string, target: string, extra: Partial<InboundWebhookDto> = {}): InboundWebhookDto => ({
  id, label, target_session_id: target, auth_mode: 'key', preamble: null, url: `https://example.test/hooks/in/${id}`, created_at: ago(5 * day),
  expires_at: null, revoked_at: null, last_used_at: null, state: 'active', recent: recent(0, 0, null), ...extra,
});
const initialInbound = (): InboundWebhookDto[] => {
  const long = state() === 'hooks-long';
  return [
    inboundBase('review-in-1', long ? longName : '공개 예시 알림 수신', long ? 'review-pas-3' : 'review-pas-1', { expires_at: ahead(26 * day), recent: recent(12, 3, 5 * minute), last_used_at: ago(5 * minute) }),
    inboundBase('review-in-2', '공개 예시 서명 수신', 'review-pas-2', { auth_mode: 'signature', recent: recent(0, 0, null) }),
    inboundBase('review-in-3', '세션 목록에 없는 대상', '99999999-aaaa-4bbb-8ccc-dddddddddddd', { recent: recent(4, 0, 26 * hour), last_used_at: ago(26 * hour) }),
    inboundBase('review-in-4', '공개 예시 폐기한 수신', 'review-pas-1', { state: 'revoked', revoked_at: ago(2 * day) }),
    inboundBase('review-in-5', long ? longName : '공개 예시 만료된 수신', long ? 'review-pas-3' : 'review-pas-2', { state: 'expired', expires_at: ago(day), recent: recent(1, 0, 3 * day) }),
  ];
};
let inboundStore: InboundWebhookDto[] | null = null;
const currentInbound = () => {
  inboundStore ??= initialInbound();
  if (is('empty')) return [];
  if (is('inbound-no-active')) return inboundStore.filter(item => item.state !== 'active');
  return inboundStore;
};

const outboundBase = (id: string, label: string, target: string, extra: Partial<OutboundSubscriptionDto> = {}): OutboundSubscriptionDto => ({
  id, label, target_session_id: target, event_types: ['session.reply', 'session.question', 'session.failed'], url: `https://example.test/receive/${id}`, active: true,
  disabled_reason: null, consecutive_failures: 0, created_at: ago(5 * day), updated_at: ago(day), recent_failures: 0, ...extra,
});
const initialOutbound = (): OutboundSubscriptionDto[] => {
  const long = state() === 'hooks-long';
  return [
    outboundBase('review-out-1', long ? longName : '공개 예시 답변 받기', long ? 'review-pas-3' : 'review-pas-1', { recent_failures: 2, url: long ? `https://${longHost}/receive/review-out-1` : 'https://example.test/receive/review-out-1' }),
    outboundBase('review-out-2', '공개 예시 연속 실패', 'review-pas-2', { active: false, disabled_reason: 'consecutive_failures', consecutive_failures: 20, event_types: ['session.reply', 'session.question', 'session.failed', 'session.ended'] }),
    outboundBase('review-out-3', '공개 예시 거절한 주소', 'review-pas-1', { active: false, disabled_reason: 'gone' }),
    outboundBase('review-out-4', '세션 목록에 없는 대상', '99999999-aaaa-4bbb-8ccc-dddddddddddd', { event_types: ['session.ended'] }),
  ];
};
let outboundStore: OutboundSubscriptionDto[] | null = null;
const currentOutbound = () => {
  outboundStore ??= initialOutbound();
  if (is('empty')) return [];
  return outboundStore;
};

const delivery = (id: string, type: DeliveryDto['event_type'], deliveryState: DeliveryDto['state'], extra: Partial<DeliveryDto> = {}): DeliveryDto => ({
  id, event_id: Number(id.replace(/\D/g, '')), event_type: type, state: deliveryState, attempt_count: 0, next_attempt_at: ahead(5 * minute), last_status: null, last_error: null,
  created_at: ago(2 * hour), delivered_at: null, ...extra,
});
let deliveryStore: DeliveryDto[] | null = null;
const initialDeliveries = (): DeliveryDto[] => [
  delivery('review-d-1', 'session.reply', 'dead', { attempt_count: 3, last_status: 500, created_at: ago(2 * hour) }),
  delivery('review-d-2', 'session.question', 'dead', { last_status: 404, created_at: ago(5 * hour) }),
  delivery('review-d-3', 'session.failed', 'pending', { attempt_count: 1, last_error: 'network_error', created_at: ago(20 * minute) }),
  delivery('review-d-4', 'session.reply', 'delivered', { delivered_at: ago(minute), created_at: ago(3 * day) }),
  delivery('review-d-5', 'session.ended', 'dead', { attempt_count: 20, last_error: 'dns_failed', created_at: ago(2 * day) }),
  delivery('review-d-6', 'session.ended', 'delivered', { created_at: ago(40 * day), delivered_at: ago(40 * day) }),
];
const currentDeliveries = () => { deliveryStore ??= initialDeliveries(); return deliveryStore; };

const replayedRequests = new Set<string>();
const initialRequests = (): InboundRequestDto[] => [
  { request_id: 'req_01HZSAMPLE000000000000001', status: 'accepted', session: { state: 'idle' }, received_at: ago(2 * minute) },
  { request_id: 'req_01HZSAMPLE000000000000002', status: 'processing', session: { state: 'running' }, received_at: ago(20 * minute) },
  { request_id: 'req_01HZSAMPLE000000000000003', status: 'completed', session: { state: 'idle' }, received_at: ago(3 * hour) },
  { request_id: 'req_01HZSAMPLE000000000000004', status: 'failed', session: { state: 'error' }, received_at: ago(26 * hour),
    last_error: 'Execution admission failed and running transition compensation failed.', can_replay: true },
  { request_id: 'req_01HZSAMPLE000000000000005', status: 'processing', session: { state: 'idle' }, received_at: ago(3 * day) },
  { request_id: `req_01HZSAMPLE${'0'.repeat(80)}6`, status: 'completed', session: { state: 'idle' }, received_at: ago(400 * day) },
  { request_id: 'req_01HZSAMPLE000000000000007', status: 'filtered', session: { state: 'idle' }, received_at: ago(401 * day) },
];

const longValue = '공개 예시 값이 아주 길어지면 여러 줄로 어절 단위 줄바꿈이 되어야 하는 조합입니다';
const initialRules = (): ReactionRulesDto => {
  if (is('rules-long')) return {
    keys: ['sample_event.repository.owner.display_name_that_goes_on', 'action'], new_rows_enabled: true,
    rows: [
      { values: [longValue, 'sample_identifier_without_any_space_0123456789AbCdEfGhIjKlMnOpQrStUvWxYz'], enabled: true, last_seen_at: ago(400 * day) },
      { values: [longValue, 3], enabled: false, last_seen_at: null },
    ],
  };
  if (['rules', 'rules-error', 'rules-slow', 'rules-save-error', 'rules-limit', 'rules-write-slow'].some(is)) return {
    keys: ['event', 'action'], new_rows_enabled: true,
    rows: [
      { values: ['sample.created', 'opened'], enabled: true, last_seen_at: ago(5 * minute) },
      { values: [42, 'closed'], enabled: false, last_seen_at: ago(3 * day) },
      { values: ['sample.deleted', true], enabled: true, last_seen_at: null },
    ],
  };
  return { keys: [], new_rows_enabled: true, rows: [] };
};
let rulesStore: ReactionRulesDto | null = null;
const currentRules = () => { rulesStore ??= initialRules(); return rulesStore; };
const applyReaction = (rules: ReactionRulesDto, change: ReactionChangeDto): ReactionRulesDto => {
  if (!('values' in change)) {
    const same = JSON.stringify(rules.keys) === JSON.stringify(change.keys);
    return { keys: change.keys, new_rows_enabled: change.new_rows_enabled, rows: same ? rules.rows : [] };
  }
  const at = rules.rows.findIndex(row => JSON.stringify(row.values) === JSON.stringify(change.values));
  const rows = at < 0 ? [...rules.rows, { values: change.values, enabled: change.enabled, last_seen_at: null }]
    : rules.rows.map((row, index) => index === at && !change.create_only ? { ...row, enabled: change.enabled } : row);
  return { ...rules, rows };
};

export const webhooksFixtures = {
  getReactionRules: async (): Promise<ReactionRulesDto> => {
    if (is('rules-loading')) return never();
    if (is('rules-slow')) await later();
    if (is('rules-error') && once('rules')) throw failure(503, { detail: 'unavailable' });
    return currentRules();
  },
  changeReactionRules: async (_id: string, change: ReactionChangeDto): Promise<ReactionRulesDto> => {
    const probe = window as unknown as { __reactionWrites?: ReactionChangeDto[] };
    probe.__reactionWrites = [...(probe.__reactionWrites ?? []), change];
    if (is('rules-write-slow')) await later();
    if (is('rules-save-error')) throw failure(500, { detail: 'unavailable' });
    if (is('rules-limit')) throw failure(409, { error: 'reaction_rule_limit' });
    rulesStore = applyReaction(currentRules(), change);
    return rulesStore;
  },
  listInboundWebhooks: async (): Promise<InboundWebhookDto[]> => {
    if (is('loading')) return never();
    if (is('slow')) await later();
    if (is('inbound-error') && once('inbound-list')) throw failure(503, { detail: 'unavailable' });
    return currentInbound();
  },
  listOutboundWebhooks: async (): Promise<OutboundSubscriptionDto[]> => {
    if (is('loading')) return never();
    if (is('slow')) await later();
    if (is('outbound-error') && once('outbound-list')) throw failure(503, { detail: 'unavailable' });
    return currentOutbound();
  },
  issueInboundWebhook: async (input: InboundWebhookIssue): Promise<InboundWebhookIssuedDto> => {
    if (is('inbound-create-404')) throw failure(404, { detail: 'not found' });
    if (is('inbound-create-422')) throw failure(422, { detail: 'invalid' });
    if (is('inbound-create-error')) throw failure(500, { detail: 'unavailable' });
    const key = input.auth_mode === 'key';
    const item = inboundBase(`review-in-new-${currentInbound().length}`, input.label, input.target_session_id, {
      auth_mode: input.auth_mode, preamble: input.preamble, expires_at: input.expires_in_seconds === null ? null : ahead(input.expires_in_seconds * 1000), url: SAMPLE_INBOUND_URL,
    });
    inboundStore = [item, ...currentInbound()];
    return { ...item, secret: key ? SAMPLE_INBOUND_KEY : SAMPLE_SIGNING_SECRET, ...(key ? { key_url: SAMPLE_KEY_URL } : {}) };
  },
  listInboundWebhookRequests: async (): Promise<InboundRequestDto[]> => {
    if (is('requests-error') && once('requests')) throw failure(503, { detail: 'unavailable' });
    if (is('requests-loading')) return never();
    if (is('requests-empty')) return [];
    return initialRequests().map(request => replayedRequests.has(request.request_id)
      ? { ...request, status: 'accepted', last_error: undefined, can_replay: undefined }
      : request);
  },
  replayInboundWebhookRequest: async (_id: string, requestId: string): Promise<void> => {
    if (!initialRequests().some(request => request.request_id === requestId && request.can_replay)
      || replayedRequests.has(requestId)) throw failure(409, { detail: 'replay unavailable' });
    replayedRequests.add(requestId);
  },
  revokeInboundWebhook: async (id: string): Promise<void> => {
    if (is('revoke-error')) throw failure(500, { detail: 'unavailable' });
    inboundStore = currentInbound().map(item => item.id === id ? { ...item, state: 'revoked' as const, revoked_at: new Date().toISOString() } : item);
    if (is('revoke-404')) throw failure(404, { detail: 'not found' });
  },
  createOutboundWebhook: async (input: OutboundWebhookInput): Promise<OutboundWebhookCreatedDto> => {
    if (is('outbound-create-slow')) await later();
    if (is('outbound-create-403')) throw failure(403, { detail: 'forbidden' });
    if (is('outbound-create-404')) throw failure(404, { detail: 'not found' });
    if (is('outbound-create-challenge')) throw failure(422, { error: 'challenge_failed', reason: 'timeout' });
    if (is('outbound-create-422')) throw failure(422, { detail: 'invalid' });
    if (is('outbound-create-error')) throw failure(500, { detail: 'unavailable' });
    const subscription = outboundBase(`review-out-new-${currentOutbound().length}`, input.label, input.target_session_id, { url: input.url, event_types: input.event_types });
    outboundStore = [subscription, ...currentOutbound()];
    return { subscription, signing_secret: SAMPLE_SIGNING_SECRET };
  },
  listOutboundDeliveries: async (_id: string, filter?: DeliveryDto['state']): Promise<DeliveryDto[]> => {
    if (is('deliveries-error') && once('deliveries')) throw failure(503, { detail: 'unavailable' });
    if (is('deliveries-empty')) return [];
    if (is('deliveries-slow-dead') && filter === 'dead') await later();
    return currentDeliveries().filter(item => !filter || item.state === filter);
  },
  redeliverOutboundDelivery: async (id: string, deliveryId: string): Promise<RedeliverOutcomeDto> => {
    if (is('resend-409')) {
      outboundStore = currentOutbound().map(item => item.id === id ? { ...item, active: false, disabled_reason: 'consecutive_failures' } : item);
      throw failure(409, { error: 'subscription_disabled' });
    }
    if (is('resend-error')) throw failure(500, { detail: 'unavailable' });
    if (is('resend-dead')) return 'dead';
    if (is('resend-skipped')) return 'skipped';
    deliveryStore = currentDeliveries().map(item => item.id === deliveryId ? { ...item, state: 'delivered' as const, delivered_at: new Date().toISOString() } : item);
    return 'delivered';
  },
  setOutboundWebhookActive: async (id: string, active: boolean): Promise<OutboundSubscriptionDto> => {
    if (is('toggle-slow')) await later();
    if (is('toggle-error')) throw failure(500, { detail: 'unavailable' });
    if (is('toggle-404')) throw failure(404, { detail: 'not found' });
    const { recent_failures: _list, ...saved } = { ...currentOutbound().find(item => item.id === id)!, active, disabled_reason: null, consecutive_failures: 0 };
    outboundStore = currentOutbound().map(item => item.id === id ? { ...item, ...saved } : item);
    return saved;
  },
  deleteOutboundWebhook: async (id: string): Promise<void> => {
    if (is('delete-error')) throw failure(500, { detail: 'unavailable' });
    outboundStore = currentOutbound().filter(item => item.id !== id);
    if (is('delete-404')) throw failure(404, { detail: 'not found' });
  },
};
