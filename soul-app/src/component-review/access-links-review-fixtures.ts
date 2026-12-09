import type { AccessLinkCreate, AccessLinkDto, AccessLinkIssued } from '../api/accessLinksEndpoints';
import { ApiHttpError } from '../api/clientCore';

// 가상 값만 쓴다. `?state=`로 장면을 고른다.
const state = () => new URLSearchParams(window.location.search).get('state');
const never = () => new Promise<never>(() => {});
const later = () => new Promise(resolve => setTimeout(resolve, 2500));
const detail = (status: number, message: string) => new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify({ detail: message }));
let listFailed = false;

export const SAMPLE_ACCESS_URL = 'https://example.test/x/ssxl_AbCdEfGhIjKlMnOpQrStUv_0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456';
const longName = '공개 예시 이름이 아주 길어지면 줄바꿈 없이 말줄임으로 끊겨야 하는 접속 링크 이름입니다 '.repeat(2);
const minute = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

const base = (id: string, label: string, target: string, extra: Partial<AccessLinkDto> = {}): AccessLinkDto => ({
  id, label, target_session_id: target, permissions: ['send', 'read_own'], created_at: ago(3 * 24 * 60 * minute),
  expires_at: ahead(26 * 60 * minute), revoked_at: null, last_used_at: null, ...extra,
});
const initial = (): AccessLinkDto[] => {
  const long = state() === 'links-long';
  return [
    base('review-link-1', long ? longName : '공개 예시 외부 에이전트', long ? 'review-pas-3' : 'review-pas-1', { last_used_at: ago(5 * minute), permissions: ['send', 'read_own', 'read_history', 'control'] }),
    base('review-link-2', '공개 예시 읽기 전용', 'review-pas-2', { permissions: ['read_own'], last_used_at: ago(26 * 60 * minute) }),
    base('review-link-3', '세션 목록에 없는 대상', '99999999-aaaa-4bbb-8ccc-dddddddddddd', { last_used_at: ago(10 * 24 * 60 * minute) }),
    base('review-link-4', '공개 예시 폐기한 링크', 'review-pas-1', { revoked_at: ago(2 * 24 * 60 * minute) }),
    base('review-link-5', long ? longName : '공개 예시 만료된 링크', long ? 'review-pas-3' : 'review-pas-2', { expires_at: ago(24 * 60 * minute), last_used_at: ago(3 * 24 * 60 * minute) }),
  ];
};
let links: AccessLinkDto[] | null = null;
const current = (): AccessLinkDto[] => {
  links ??= initial();
  if (state() === 'links-empty') return [];
  if (state() === 'links-no-active') return links.filter(link => link.revoked_at || Date.parse(link.expires_at) <= Date.now());
  return links;
};

export const accessLinksFixtures = {
  listAccessLinks: async (): Promise<AccessLinkDto[]> => {
    if (state() === 'links-loading') return never();
    if (state() === 'links-slow') await later();
    if (state() === 'links-error' && !listFailed) { listFailed = true; throw detail(503, 'unavailable'); }
    return current();
  },
  createAccessLink: async (input: AccessLinkCreate): Promise<AccessLinkIssued> => {
    if (state() === 'create-404') throw detail(404, 'not found');
    if (state() === 'create-422') throw detail(422, 'invalid');
    if (state() === 'create-error') throw detail(500, 'unavailable');
    const link = base(`review-link-new-${current().length}`, input.label, input.target_session_id, { permissions: input.permissions, expires_at: ahead(input.expires_in_seconds * 1000) });
    links = [link, ...current()];
    return { id: link.id, label: link.label, target_session_id: link.target_session_id, permissions: link.permissions, expires_at: link.expires_at, url: SAMPLE_ACCESS_URL };
  },
  revokeAccessLink: async (id: string): Promise<void> => {
    if (state() === 'revoke-error') throw detail(500, 'unavailable');
    links = current().map(link => link.id === id ? { ...link, revoked_at: new Date().toISOString() } : link);
    if (state() === 'revoke-404') throw detail(404, 'not found');
  },
};
