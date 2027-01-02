import { File } from 'expo-file-system';
import {
  ATTACHMENT_CACHE_MAX_BYTES,
  attachmentCacheDownload,
  attachmentCacheFile,
  attachmentDiskCacheKey,
  attachmentDownloadStatus,
  clearAttachmentDiskCache,
  pruneAttachmentCache,
  readAttachmentCacheText,
  writeAttachmentCacheText,
} from '../attachment-disk-cache';

const SERVER = 'https://soul.test';

beforeEach(() => {
  clearAttachmentDiskCache();
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('디스크 캐시 키는 첨부 맥락 질의와 다운로드 질의를 무시하고 경로와 variant를 구분한다', () => {
  const base = attachmentDiskCacheKey(`${SERVER}/api/attachments/asset%2F1/content?context_type=card&context_id=c1`);
  expect(base).toBe(attachmentDiskCacheKey(`${SERVER}/api/attachments/asset%2F1/content?context_type=session&context_id=s2&download=true`));
  expect(attachmentDiskCacheKey(`${SERVER}/api/attachments/asset%2F1/content?variant=thumb`))
    .not.toBe(attachmentDiskCacheKey(`${SERVER}/api/attachments/asset%2F1/content?variant=large`));
  expect(attachmentDiskCacheKey(`${SERVER}/api/attachments/other/content`)).not.toBe(base);

  const legacy = attachmentDiskCacheKey(`${SERVER}/api/attachments/files?nodeId=n1&path=%2Fincoming%2Fa.png&context_type=card&context_id=c1`);
  expect(legacy).toBe(attachmentDiskCacheKey(`${SERVER}/api/attachments/files?nodeId=n1&path=%2Fincoming%2Fa.png&download=true`));
  expect(legacy).not.toBe(attachmentDiskCacheKey(`${SERVER}/api/attachments/files?nodeId=n2&path=%2Fincoming%2Fa.png`));

  const workspace = attachmentDiskCacheKey(`${SERVER}/api/sessions/session-1/workspace/file?path=%2Fnotes.md`);
  expect(workspace).toBe(attachmentDiskCacheKey(`${SERVER}/api/sessions/session-1/workspace/file?path=%2Fnotes.md&download=true`));
  expect(workspace).not.toBe(attachmentDiskCacheKey(`${SERVER}/api/sessions/session-2/workspace/file?path=%2Fnotes.md`));
});

test('디스크 캐시는 attachment-cache 폴더와 128MiB 상한을 쓴다', () => {
  expect(ATTACHMENT_CACHE_MAX_BYTES).toBe(128 * 1024 * 1024);
  const file = attachmentCacheFile('asset/1', 'pdf');
  expect(file.uri).toContain('/attachment-cache/');
  expect(file.uri).toMatch(/\.pdf$/);
});

test('상한을 넘으면 가장 오래 전에 접근한 파일부터 지운다', async () => {
  writeAttachmentCacheText('a', 'text', 'a'.repeat(6));
  writeAttachmentCacheText('b', 'text', 'b'.repeat(6));
  writeAttachmentCacheText('c', 'text', 'c'.repeat(6));
  await expect(readAttachmentCacheText('a', 'text')).resolves.toBe('a'.repeat(6));

  pruneAttachmentCache(12);

  await expect(readAttachmentCacheText('b', 'text')).resolves.toBeNull();
  await expect(readAttachmentCacheText('a', 'text')).resolves.toBe('a'.repeat(6));
  await expect(readAttachmentCacheText('c', 'text')).resolves.toBe('c'.repeat(6));
});

test('같은 키의 다운로드는 디스크 캐시를 재사용해 다시 받지 않는다', async () => {
  const download = jest.spyOn(File, 'downloadFileAsync');
  const args = {
    uri: `${SERVER}/api/attachments/asset-1/content?context_type=card&context_id=c1`,
    cacheKey: attachmentDiskCacheKey(`${SERVER}/api/attachments/asset-1/content?context_type=card&context_id=c1`),
    extension: 'pdf',
  };
  const first = await attachmentCacheDownload(args);
  const second = await attachmentCacheDownload({
    ...args,
    uri: `${SERVER}/api/attachments/asset-1/content?context_type=card&context_id=c2`,
    cacheKey: attachmentDiskCacheKey(`${SERVER}/api/attachments/asset-1/content?context_type=card&context_id=c2`),
  });
  expect(second).toBe(first);
  expect(download).toHaveBeenCalledTimes(1);
});

test('다운로드 오류에서 HTTP 상태를 읽는다', () => {
  expect(attachmentDownloadStatus(new Error('download failed (status 404)'))).toBe(404);
  expect(attachmentDownloadStatus({ status: 401 })).toBe(401);
  expect(attachmentDownloadStatus(new Error('network down'))).toBeUndefined();
});

test('상한보다 큰 보존 대상은 남기고 다른 캐시만 지운다', async () => {
  writeAttachmentCacheText('old', 'text', 'a');
  writeAttachmentCacheText('new', 'text', 'large');
  pruneAttachmentCache(2, attachmentCacheFile('new', 'text').uri);
  await expect(readAttachmentCacheText('old', 'text')).resolves.toBeNull();
  await expect(readAttachmentCacheText('new', 'text')).resolves.toBe('large');
});

test('128MiB를 넘는 다운로드도 반환한 파일을 읽을 수 있다', async () => {
  writeAttachmentCacheText('old', 'text', 'a');
  jest.spyOn(File.prototype, 'size', 'get').mockImplementation(function (this: File) {
    return this.uri.endsWith('.mp4') ? ATTACHMENT_CACHE_MAX_BYTES + 1 : 1;
  });
  const uri = await attachmentCacheDownload({ uri: SERVER + '/movie', extension: 'mp4' });
  expect(new File(uri).exists).toBe(true);
  await expect(readAttachmentCacheText('old', 'text')).resolves.toBeNull();
});
