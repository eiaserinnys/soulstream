/**
 * 원격 이미지의 주소 꼴로 캐시 정책과 정규화 캐시 키를 정하고, 같은 출처일 때만 Bearer를 붙이는 순수 도우미.
 *
 * 디스크 캐시는 "주소가 바뀌어야만 내용이 바뀌는 주소"에만 쓴다. 그 밖의 주소(v 없는 초상,
 * 시스템 초상, 구글 사진 같은 바깥 주소)가 디스크에 남아 바뀐 내용을 못 받는 일이 없게 하려는 규칙이다.
 */

export interface RemoteImageSource {
  uri: string;
  headers?: Record<string, string>;
}

export type RemoteImageCachePolicy = 'memory-disk' | 'memory';

const PARSE_BASE = 'https://remote-image.invalid';
const VERSIONED_PORTRAIT_PATH = /^\/api\/agent-portraits\/[^/]+$/;
const ATTACHMENT_CONTENT_PATH = /^\/api\/attachments\/([^/]+)\/content$/;
const ATTACHMENT_FILES_PATH = '/api/attachments/files';
const BACKGROUND_PATH = '/api/user/background';

export function remoteImageCachePolicy(uri: string): RemoteImageCachePolicy {
  let url: URL;
  try {
    url = new URL(uri, PARSE_BASE);
  } catch {
    return 'memory';
  }
  const versioned = (url.searchParams.get('v') ?? '') !== '';
  if (VERSIONED_PORTRAIT_PATH.test(url.pathname)) return versioned ? 'memory-disk' : 'memory';
  if (ATTACHMENT_CONTENT_PATH.test(url.pathname)) return 'memory-disk';
  if (url.pathname === ATTACHMENT_FILES_PATH) return 'memory-disk';
  if (url.pathname === BACKGROUND_PATH) return versioned ? 'memory-disk' : 'memory';
  return 'memory';
}

/**
 * 맥락 질의와 인증 토큰 갱신에 흔들리지 않는 디스크 캐시 키.
 * 버전이나 식별자가 없는 주소는 캐시 키를 만들지 않는다.
 */
export function remoteImageCacheKey(uri: string): string | undefined {
  let url: URL;
  try {
    url = new URL(uri, PARSE_BASE);
  } catch {
    return undefined;
  }
  const origin = url.origin;
  const content = ATTACHMENT_CONTENT_PATH.exec(url.pathname);
  if (content) {
    let id: string;
    try {
      id = decodeURIComponent(content[1]);
    } catch {
      id = content[1];
    }
    if (!id) return undefined;
    const variant = url.searchParams.get('variant');
    return `attachment:${origin}:${id}${variant ? `:${variant}` : ''}`;
  }
  if (url.pathname === ATTACHMENT_FILES_PATH) {
    const nodeId = url.searchParams.get('nodeId') ?? '';
    const path = url.searchParams.get('path') ?? '';
    if (!nodeId && !path) return undefined;
    return `files:${origin}:${nodeId}:${path}`;
  }
  if (VERSIONED_PORTRAIT_PATH.test(url.pathname)) {
    const version = url.searchParams.get('v');
    if (!version) return undefined;
    return `portrait:${origin}:${url.pathname}:${version}`;
  }
  if (url.pathname === BACKGROUND_PATH) {
    const version = url.searchParams.get('v');
    if (!version) return undefined;
    return `background:${origin}:${version}`;
  }
  return undefined;
}

function sameOrigin(serverUrl: string, uri: string): boolean {
  if (!serverUrl) return false;
  try {
    return new URL(serverUrl).origin === new URL(uri).origin;
  } catch {
    return false;
  }
}

/**
 * 서버 상대 경로는 서버 주소를 붙이고, 같은 출처일 때만 Bearer 머리를 단다.
 * 바깥 주소(구글 사진, 슬랙 CDN)에는 토큰을 보내지 않는다.
 */
export function resolveRemoteImageSource(
  uri: string,
  serverUrl: string | null | undefined,
  jwt: string | null | undefined,
): RemoteImageSource {
  const base = (serverUrl ?? '').replace(/\/$/, '');
  const absolute = uri.startsWith('/') && base ? `${base}${uri}` : uri;
  if (jwt && sameOrigin(base, absolute)) {
    return { uri: absolute, headers: { Authorization: `Bearer ${jwt}` } };
  }
  return { uri: absolute };
}

/** 주소나 머리가 바뀌면 달라지는 식별값. 실패 상태를 풀 때 쓴다. */
export function remoteImageSourceKey(source: { uri?: string; headers?: Record<string, string> } | number): string {
  if (typeof source === 'number') return `asset:${source}`;
  const headers = Object.entries(source.headers ?? {}).sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify([source.uri ?? '', headers]);
}
