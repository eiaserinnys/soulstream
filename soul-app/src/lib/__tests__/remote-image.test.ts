import { remoteImageCacheKey, remoteImageCachePolicy, resolveRemoteImageSource } from '../remote-image';

const SERVER = 'https://soul.test';

describe('remoteImageCachePolicy', () => {
  test.each([
    ['버전 초상', `${SERVER}/api/agent-portraits/seoyoung?v=abc123`, 'memory-disk'],
    ['버전 초상 상대 경로', '/api/agent-portraits/seoyoung?v=abc123', 'memory-disk'],
    ['첨부 content', `${SERVER}/api/attachments/att-1/content`, 'memory-disk'],
    ['첨부 content 맥락 질의', `${SERVER}/api/attachments/att-1/content?context_type=card&context_id=c1`, 'memory-disk'],
    ['v 있는 배경', `${SERVER}/api/user/background?v=1700000000`, 'memory-disk'],
    ['v 없는 중앙 초상', `${SERVER}/api/agent-portraits/seoyoung`, 'memory'],
    ['빈 v 중앙 초상', `${SERVER}/api/agent-portraits/seoyoung?v=`, 'memory'],
    ['옛 노드 초상', `${SERVER}/api/nodes/n1/agents/seoyoung/portrait`, 'memory'],
    ['옛 에이전트 초상', `${SERVER}/api/agents/seoyoung/portrait`, 'memory'],
    ['시스템 초상', `${SERVER}/api/system/portraits/system.png`, 'memory'],
    ['v 없는 배경', `${SERVER}/api/user/background`, 'memory'],
    ['첨부 files', `${SERVER}/api/attachments/files?nodeId=n1&path=a.png`, 'memory-disk'],
    ['구글 사진', 'https://lh3.googleusercontent.com/a/photo=s96-c', 'memory'],
    ['file 주소', 'file:///tmp/before.jpg', 'memory'],
  ])('%s → %s', (_name, uri, expected) => {
    expect(remoteImageCachePolicy(uri)).toBe(expected);
  });
});

describe('remoteImageCacheKey', () => {
  test('첨부 content 키는 맥락 질의와 JWT·다운로드 질의에 흔들리지 않는다', () => {
    const key = remoteImageCacheKey(`${SERVER}/api/attachments/asset%2F1/content?context_type=card&context_id=c1`);
    expect(key).toBeTruthy();
    expect(remoteImageCacheKey(`${SERVER}/api/attachments/asset%2F1/content?context_type=session&context_id=s2&download=true`))
      .toBe(key);
    expect(remoteImageCacheKey(`${SERVER}/api/attachments/other/content?context_type=card&context_id=c1`))
      .not.toBe(key);
    expect(remoteImageCacheKey(`${SERVER}/api/attachments/asset%2F1/content?variant=thumb`)).not.toBe(key);
    expect(remoteImageCacheKey(`${SERVER}/api/attachments/asset%2F1/content?variant=thumb`))
      .toBe(remoteImageCacheKey(`${SERVER}/api/attachments/asset%2F1/content?variant=thumb&context_type=card&context_id=c1`));
  });

  test('첨부 files 키는 nodeId와 path로 정해지고 맥락 질의를 무시한다', () => {
    const key = remoteImageCacheKey(`${SERVER}/api/attachments/files?nodeId=n1&path=%2Fincoming%2Fa.png&context_type=card&context_id=c1`);
    expect(key).toBeTruthy();
    expect(remoteImageCacheKey(`${SERVER}/api/attachments/files?nodeId=n1&path=%2Fincoming%2Fa.png&download=true`)).toBe(key);
    expect(remoteImageCacheKey(`${SERVER}/api/attachments/files?nodeId=n2&path=%2Fincoming%2Fa.png`)).not.toBe(key);
    expect(remoteImageCacheKey(`${SERVER}/api/attachments/files?nodeId=n1&path=%2Fincoming%2Fb.png`)).not.toBe(key);
  });

  test('버전 초상과 배경은 버전을 포함하고 v가 없으면 키가 없다', () => {
    const portrait = remoteImageCacheKey(`${SERVER}/api/agent-portraits/seoyoung?v=abc`);
    expect(portrait).toBeTruthy();
    expect(remoteImageCacheKey(`${SERVER}/api/agent-portraits/seoyoung?v=def`)).not.toBe(portrait);
    expect(remoteImageCacheKey(`${SERVER}/api/agent-portraits/seoyoung`)).toBeUndefined();
    expect(remoteImageCacheKey(`${SERVER}/api/user/background?v=1`)).toBeTruthy();
    expect(remoteImageCacheKey(`${SERVER}/api/user/background?v=2`))
      .not.toBe(remoteImageCacheKey(`${SERVER}/api/user/background?v=1`));
    expect(remoteImageCacheKey(`${SERVER}/api/user/background`)).toBeUndefined();
  });

  test('정규화 대상이 아닌 주소에는 키가 없다', () => {
    expect(remoteImageCacheKey('https://lh3.googleusercontent.com/a/photo=s96-c')).toBeUndefined();
    expect(remoteImageCacheKey('file:///tmp/before.jpg')).toBeUndefined();
    expect(remoteImageCacheKey(`${SERVER}/api/agent-portraits/a?v=1&variant=x`)).toBeTruthy();
  });
});

describe('resolveRemoteImageSource', () => {
  test('같은 출처 절대 주소와 서버 상대 경로에만 Bearer를 붙인다', () => {
    expect(resolveRemoteImageSource(`${SERVER}/api/x.png`, SERVER, 'tok')).toEqual({
      uri: `${SERVER}/api/x.png`,
      headers: { Authorization: 'Bearer tok' },
    });
    expect(resolveRemoteImageSource('/api/x.png', `${SERVER}/`, 'tok')).toEqual({
      uri: `${SERVER}/api/x.png`,
      headers: { Authorization: 'Bearer tok' },
    });
  });

  test('바깥 출처와 토큰 없음에는 머리를 붙이지 않는다', () => {
    expect(resolveRemoteImageSource('https://lh3.googleusercontent.com/a.png', SERVER, 'tok')).toEqual({
      uri: 'https://lh3.googleusercontent.com/a.png',
    });
    expect(resolveRemoteImageSource(`${SERVER}/api/x.png`, SERVER, null)).toEqual({ uri: `${SERVER}/api/x.png` });
    expect(resolveRemoteImageSource(`${SERVER}.evil.test/api/x.png`, SERVER, 'tok')).toEqual({
      uri: `${SERVER}.evil.test/api/x.png`,
    });
  });
});
