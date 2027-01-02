import { File } from 'expo-file-system';
import { Share } from 'react-native';
import type { AttachmentView } from '../attachment-view';
import { clearAuthForScope, isAuthScopeCurrent, type AuthScopeSnapshot } from '../auth-scope';
import { AttachmentSaveError } from '../attachment-save-core';
import { saveAttachmentOriginal } from '../attachment-save.native';
import { saveAttachmentOriginal as saveAttachmentOriginalWeb } from '../attachment-save.web';
import { clearAttachmentDiskCache } from '../attachment-disk-cache';

jest.mock('expo-file-system', () => {
  const join = (...args: unknown[]) => args
    .map((arg) => typeof arg === 'string' ? arg : String((arg as { uri?: string })?.uri ?? ''))
    .filter(Boolean)
    .join('/');
  const files = new Map<string, { uri: string; size: number }>();
  const directories = new Set<string>(['file:///mock/cache']);
  const deleted: string[] = [];
  const state = { downloadSize: 3 };
  class Directory {
    readonly uri: string;

    constructor(...args: unknown[]) {
      this.uri = join(...args);
    }

    get exists() {
      return directories.has(this.uri);
    }

    create() {
      directories.add(this.uri);
    }

    delete() {
      directories.delete(this.uri);
      for (const uri of Array.from(files.keys())) {
        if (uri.startsWith(`${this.uri}/`)) files.delete(uri);
      }
      deleted.push(this.uri);
    }

    list() {
      return Array.from(files.keys())
        .filter(uri => uri.startsWith(`${this.uri}/`))
        .map(uri => new File(uri));
    }
  }
  class File {
    readonly uri: string;

    constructor(...args: unknown[]) {
      if (args.length === 1) {
        this.uri = typeof args[0] === 'string' ? args[0] : String((args[0] as { uri?: string })?.uri ?? '');
      } else {
        const parent = typeof args[0] === 'string' ? args[0] : String((args[0] as { uri?: string })?.uri ?? '');
        this.uri = `${parent}/${String(args[1])}`;
      }
    }

    get exists() {
      return files.has(this.uri);
    }

    get size() {
      return files.get(this.uri)?.size ?? 0;
    }

    get modificationTime() {
      return 0;
    }

    copy(destination: File) {
      const source = files.get(this.uri);
      files.set(destination.uri, { uri: destination.uri, size: source?.size ?? 0 });
    }

    delete() {
      files.delete(this.uri);
      deleted.push(this.uri);
    }

    static readonly downloadFileAsync = jest.fn(async (_url: string, destination: { uri: string }) => {
      files.set(destination.uri, { uri: destination.uri, size: state.downloadSize });
      return { uri: destination.uri };
    });
  }
  return { Directory, File, Paths: { cache: new Directory('file:///mock/cache') }, files, directories, deleted, state };
});

jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  TurboModuleRegistry: { get: () => null },
  Share: {
    share: jest.fn(),
    sharedAction: 'sharedAction',
    dismissedAction: 'dismissedAction',
  },
}));

jest.mock('../auth-scope', () => ({
  clearAuthForScope: jest.fn(),
  isAuthScopeCurrent: jest.fn(),
}));

const scope: AuthScopeSnapshot = {
  serverUrl: 'https://attachments.test',
  jwt: 'captured-jwt',
  generation: 'auth-1',
};

const view: AttachmentView = {
  key: 'asset-1',
  name: '원본 보고서.txt',
  mimeType: 'text/plain',
  byteSize: 3,
  previewKind: 'text',
  readContext: { type: 'card', id: 'card-1' },
  source: {
    kind: 'ready',
    attachmentId: 'asset-1',
    previewUrl: '/api/attachments/asset-1/content?context_type=card&context_id=card-1',
    originalUrl: '/api/attachments/asset-1/content?context_type=card&context_id=card-1&download=true',
  },
};

type MockFs = {
  files: Map<string, { uri: string; size: number }>;
  directories: Set<string>;
  deleted: string[];
  state: { downloadSize: number };
  File: { downloadFileAsync: jest.Mock };
};

afterEach(() => {
  jest.restoreAllMocks();
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 501 }));
  const fs = require('expo-file-system') as MockFs;
  clearAttachmentDiskCache();
  fs.files.clear();
  fs.directories.clear();
  fs.directories.add('file:///mock/cache');
  fs.deleted.length = 0;
  fs.state.downloadSize = 3;
  fs.File.downloadFileAsync.mockReset();
  fs.File.downloadFileAsync.mockImplementation(async (_url: string, destination: { uri: string }) => {
    fs.files.set(destination.uri, { uri: destination.uri, size: fs.state.downloadSize });
    return { uri: destination.uri };
  });
  jest.mocked(isAuthScopeCurrent).mockReturnValue(true);
  jest.mocked(Share.share).mockResolvedValue({ action: Share.sharedAction });
});

test('원본 URL과 캡처된 JWT로 캐시에 내려받고 임시 사본을 원본 파일명과 anchor로 공유한 뒤 임시 파일만 지운다', async () => {
  const fs = require('expo-file-system') as MockFs;
  await expect(saveAttachmentOriginal({ view, scope, anchor: 42 })).resolves.toBe('shared');

  const [url, destination, options] = fs.File.downloadFileAsync.mock.calls[0];
  expect(url).toBe(`${scope.serverUrl}${view.source.kind === 'ready' ? view.source.originalUrl : ''}`);
  expect(url).not.toContain('preview');
  expect(destination.uri).toMatch(/^file:\/\/\/mock\/cache\/attachment-cache\/.+\.txt$/);
  expect(options).toMatchObject({ headers: { Authorization: 'Bearer captured-jwt' }, idempotent: true });

  const [shareArgs, shareOptions] = jest.mocked(Share.share).mock.calls[0];
  expect(shareArgs.url).toMatch(/^file:\/\/\/mock\/cache\/attachment-save\/.+\/원본 보고서\.txt$/);
  expect(shareArgs.url).not.toBe(destination.uri);
  expect(shareOptions).toEqual({ anchor: 42 });
  expect(fs.files.has(destination.uri)).toBe(true);
  expect(fs.files.has(shareArgs.url as string)).toBe(false);
  expect(fs.deleted).toContain(shareArgs.url);
  expect(fs.deleted).not.toContain(destination.uri);
});

test.each([501, 404])('HTTP %i 폴백 시 같은 첨부 원본은 맥락이 바뀌어도 캐시에서 복사해 다시 내려받지 않는다', async (status) => {
  jest.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status }));
  const fs = require('expo-file-system') as MockFs;
  await expect(saveAttachmentOriginal({ view, scope })).resolves.toBe('shared');
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  expect(fs.File.downloadFileAsync).toHaveBeenCalledWith(
    expect.stringContaining('/asset-1/content?'), expect.anything(),
    expect.objectContaining({ headers: { Authorization: 'Bearer captured-jwt' } }),
  );
  const changed = {
    ...view,
    source: {
      kind: 'ready' as const,
      attachmentId: 'asset-1',
      previewUrl: '/api/attachments/asset-1/content?context_type=card&context_id=card-2',
      originalUrl: '/api/attachments/asset-1/content?context_type=card&context_id=card-2&download=true',
    },
  };
  await expect(saveAttachmentOriginal({ view: changed, scope })).resolves.toBe('shared');
  expect(fs.File.downloadFileAsync).toHaveBeenCalledTimes(1);
  expect(Share.share).toHaveBeenCalledTimes(2);
});

test('0바이트 원본을 그대로 공유하고 OS 시트 취소는 cancelled로 돌려준다', async () => {
  const fs = require('expo-file-system') as MockFs;
  fs.state.downloadSize = 0;
  const emptyView = { ...view, byteSize: 0 };
  jest.mocked(Share.share).mockResolvedValue({ action: Share.dismissedAction });

  await expect(saveAttachmentOriginal({ view: emptyView, scope })).resolves.toBe('cancelled');
  expect(Share.share).toHaveBeenCalledTimes(1);
  expect(fs.deleted).toHaveLength(2);
});

test('legacy HEAD의 신뢰할 수 없는 크기(byteSize=null)는 실제 다운로드 크기가 달라도 원본 저장한다', async () => {
  const fs = require('expo-file-system') as MockFs;
  fs.state.downloadSize = 587742;
  const metadata = { ...view, byteSize: null };
  await expect(saveAttachmentOriginal({ view: metadata, scope })).resolves.toBe('shared');
  expect(Share.share).toHaveBeenCalledTimes(1);
});

test('캐시 파일 크기가 신고한 byteSize와 다르면 공유하지 않고 실패한다', async () => {
  const fs = require('expo-file-system') as MockFs;
  fs.state.downloadSize = 2;
  await expect(saveAttachmentOriginal({ view, scope })).rejects.toMatchObject({
    name: 'AttachmentSaveError', code: 'DOWNLOAD_FAILED',
  });
  expect(Share.share).not.toHaveBeenCalled();
});

test.each([401, 403, 503])('HTTP %i 다운로드 실패는 OS 공유를 열지 않는다', async (status) => {
  const fs = require('expo-file-system') as MockFs;
  fs.File.downloadFileAsync.mockRejectedValueOnce(new Error(`download failed (status ${status})`));

  await expect(saveAttachmentOriginal({ view, scope })).rejects.toMatchObject({
    name: 'AttachmentSaveError', code: 'DOWNLOAD_FAILED',
  });
  expect(Share.share).not.toHaveBeenCalled();
  expect(fs.deleted).toHaveLength(0);
  expect(clearAuthForScope).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
});

test('다운로드 도중 auth scope가 바뀌면 공유하지 않고 임시 파일을 만들지 않는다', async () => {
  const fs = require('expo-file-system') as MockFs;
  jest.mocked(isAuthScopeCurrent).mockReturnValueOnce(true).mockReturnValueOnce(false);

  await expect(saveAttachmentOriginal({ view, scope })).resolves.toBe('cancelled');
  expect(Share.share).not.toHaveBeenCalled();
  expect(fs.deleted).toHaveLength(0);
});

test('native 다운로드 도중 취소되면 결과를 공유하지 않고 캐시 파일을 지우지 않는다', async () => {
  const fs = require('expo-file-system') as MockFs;
  const controller = new AbortController();
  fs.File.downloadFileAsync.mockImplementationOnce(async (_url: string, destination: { uri: string }) => {
    controller.abort();
    fs.files.set(destination.uri, { uri: destination.uri, size: 3 });
    return { uri: destination.uri };
  });

  await expect(saveAttachmentOriginal({ view, scope, signal: controller.signal })).resolves.toBe('cancelled');
  expect(Share.share).not.toHaveBeenCalled();
  expect(fs.deleted).toHaveLength(0);
});

test('외부 origin과 unavailable 첨부는 다운로드하거나 공유하지 않는다', async () => {
  const fs = require('expo-file-system') as MockFs;
  const external = { ...view, source: { ...view.source, originalUrl: 'https://other.test/private.txt' } } as AttachmentView;
  const unavailable = { ...view, source: { kind: 'unavailable', availability: 'missing' } } as AttachmentView;

  await expect(saveAttachmentOriginal({ view: external, scope })).rejects.toBeInstanceOf(AttachmentSaveError);
  await expect(saveAttachmentOriginal({ view: unavailable, scope })).rejects.toBeInstanceOf(AttachmentSaveError);
  expect(fs.File.downloadFileAsync).not.toHaveBeenCalled();
  expect(Share.share).not.toHaveBeenCalled();
});

test('웹은 원본을 blob으로 받아 로컬 다운로드 링크로 저장한다', async () => {
  const oldFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const oldCreateObjectUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const oldRevokeObjectUrl = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const click = jest.fn();
  const anchor = { href: '', download: '', click };
  const createElement = jest.fn(() => anchor);
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    blob: async () => new Blob(['abc'], { type: 'text/plain' }),
  });
  const createObjectURL = jest.fn(() => 'blob:attachment');
  const revokeObjectURL = jest.fn();
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchMock });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement } });
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });

  try {
    await expect(saveAttachmentOriginalWeb({ view, scope })).resolves.toBe('shared');
    expect(fetchMock).toHaveBeenCalledWith(
      `${scope.serverUrl}${view.source.kind === 'ready' ? view.source.originalUrl : ''}`,
      { headers: { Authorization: 'Bearer captured-jwt' } },
    );
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(anchor).toMatchObject({ href: 'blob:attachment', download: '원본 보고서.txt' });
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:attachment');
  } finally {
    for (const [target, key, descriptor] of [
      [globalThis, 'fetch', oldFetch],
      [globalThis, 'document', oldDocument],
      [URL, 'createObjectURL', oldCreateObjectUrl],
      [URL, 'revokeObjectURL', oldRevokeObjectUrl],
    ] as const) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
  }
});

test('대용량 원본은 서명 URL에서 인증 헤더와 캐시 복사 없이 공유 파일로 받는다', async () => {
  const fs = require('expo-file-system') as MockFs;
  const copy = jest.spyOn(File.prototype, 'copy');
  const url = 'https://storage.test/movie?signature=test';
  jest.mocked(globalThis.fetch).mockResolvedValue(new Response(JSON.stringify({ url })));
  fs.state.downloadSize = 129 * 1024 * 1024;
  const movie = { ...view, name: 'movie.mp4', byteSize: fs.state.downloadSize };
  await expect(saveAttachmentOriginal({ view: movie, scope })).resolves.toBe('shared');
  expect(globalThis.fetch).toHaveBeenCalledWith(
    `${scope.serverUrl}/api/attachments/asset-1/download?context_type=card&context_id=card-1`,
    { headers: { Accept: 'application/json', Authorization: 'Bearer captured-jwt' } },
  );
  const uri = jest.mocked(Share.share).mock.calls[0][0].url;
  expect(uri).toMatch(/\/attachment-save\/.+\/movie\.mp4$/);
  expect(fs.File.downloadFileAsync).toHaveBeenCalledTimes(1);
  expect(fs.File.downloadFileAsync).toHaveBeenCalledWith(url, expect.objectContaining({ uri }), { idempotent: true });
  expect(copy).not.toHaveBeenCalled();
  expect(fs.files.size).toBe(0);
});

test.each([401, 403, 503])('서명 요청 HTTP %i 실패는 원본을 받지 않는다', async status => {
  jest.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status }));
  await expect(saveAttachmentOriginal({ view, scope })).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
  expect(clearAuthForScope).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
  expect(File.downloadFileAsync).not.toHaveBeenCalled();
  expect(Share.share).not.toHaveBeenCalled();
});

test.each(['/api/attachments/files?path=a', '/api/sessions/s/workspace/file?path=b'])(
  '%s 원본은 서명 조회 없이 캐시를 쓴다', async originalUrl => {
    const source = { kind: 'ready' as const, attachmentId: '', originalUrl, previewUrl: originalUrl };
    await expect(saveAttachmentOriginal({ view: { ...view, source }, scope })).resolves.toBe('shared');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(File.downloadFileAsync).toHaveBeenCalledWith(
      scope.serverUrl + originalUrl, expect.objectContaining({ uri: expect.stringContaining('/attachment-cache/') }),
      expect.objectContaining({ headers: { Authorization: 'Bearer captured-jwt' } }),
    );
  },
);
