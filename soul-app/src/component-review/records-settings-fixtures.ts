import type { AdminUsers, StoragePurpose, StorageSettings, StorageSettingsWrite, DashboardUser, DashboardUserWrite, UiEventQuery, UiEventRow } from '../api/recordsSettingsEndpoints';
import { ApiHttpError } from '../api/clientCore';

// 가상 값만 쓴다. `?state=`로 장면을 고른다.
const state = () => new URLSearchParams(window.location.search).get('state');
const never = () => new Promise<never>(() => {});
const later = () => new Promise(resolve => setTimeout(resolve, 2500));
const detail = (status: number, message: string) => new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify({ detail: message }));
const coded = (status: number, code: string, message: string) =>
  new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify({ detail: { error: { code, message } } }));
const failed = new Set<string>();
/** 장면의 첫 읽기만 실패시켜 다시 시도까지 확인한다. */
const failOnce = (scene: string, error: () => Error) => {
  if (state() !== scene || failed.has(scene)) return;
  failed.add(scene);
  throw error();
};
async function read(scene: 'log' | 'users' | 'storage') {
  if (state() === `${scene}-loading`) return never();
  if (state() === `${scene}-slow`) await later();
}

const longToken = 'public-example-segment-without-any-break-'.repeat(3);

function events(from: string, page: 'first' | 'next'): UiEventRow[] {
  const long = state() === 'log-long';
  const row = (id: string, minutes: number, extra: Partial<UiEventRow>): UiEventRow => ({
    eventId: `${page}-${id}`, occurredAt: new Date(Date.parse(from) + minutes * 60_000 + 7_000).toISOString(),
    clientKind: 'browser', installId: 'sample-install-web', type: 'view_open', target: null, entry: null, attrs: {}, ...extra,
  });
  if (page === 'next') return [row('submit', 700, { type: 'compose_submit', entry: 'composer', target: { kind: 'session', id: 'sample-session-0002' } })];
  return [
    row('session', 540, { entry: long ? longToken : 'sidebar', target: { kind: 'session', id: 'sample-session-0001' } }),
    row('search', 551, { type: 'search_submit', entry: 'search', attrs: long ? { query: longToken, results: 3 } : { query_length: 12, results: 3 } }),
    row('card', 563, { type: 'notification_open', clientKind: 'soul-app', installId: 'sample-install-app', target: { kind: 'card', id: 'sample-card-0001' } }),
    row('folder', 570, { entry: 'planner', target: { kind: 'folder', id: 'sample-folder-0001' } }),
    row('raw', 581, { type: 'sample_custom_event' }),
  ];
}

const manyFolders = () => Array.from({ length: 300 }, (_, index) => {
  const number = String(index + 1).padStart(3, '0');
  return { id: `sample-folder-${number}`, name: `공개 예시 폴더 ${number}` };
});
const folders = () => state() === 'users-many-folders' ? manyFolders() : [
  { id: 'sample-folder-design', name: state() === 'users-long' ? longToken : '공개 예시 설계' },
  { id: 'sample-folder-build', name: '공개 예시 구현' },
  { id: 'sample-folder-docs', name: '공개 예시 문서' },
];
let users: DashboardUser[] | null = null;
const userList = (): DashboardUser[] => users ??= [
  { id: 'sample-3001', email: 'sample.admin@example.com', displayName: '공개 예시 관리자', isAdmin: true, roleIds: [] },
  { id:'sample-member', email: state() === 'users-long' ? `${longToken}@example.com` : 'sample.member@example.com',
    displayName: state() === 'users-long' ? longToken : '공개 예시 구성원', isAdmin: false, roleIds: ['sample-folder-design', 'sample-folder-build', 'sample-folder-removed'] },
  { id: 'sample-3362', email: 'sample.guest@example.com', displayName: null, isAdmin: false, roleIds: [] },
];

const stored: Record<StoragePurpose, StorageSettings> = {
  board: { endpoint: 'https://sample-account.r2.example.com', bucket: 'sample-board', accessKeyId: 'sample-access-key-id', secretAccessKeyConfigured: true, version: 3 },
  attachment: { endpoint: '', bucket: '', accessKeyId: '', secretAccessKeyConfigured: false, version: 1 },
};

export const recordsSettingsFixtures = {
  listUiEvents: async ({ from, cursor }: UiEventQuery) => {
    await read('log');
    failOnce('log-error', () => detail(503, 'unavailable'));
    if (state() === 'log-empty') return { events: [], nextCursor: null };
    if (cursor) { failOnce('log-more-error', () => detail(503, 'unavailable')); return { events: events(from, 'next'), nextCursor: null }; }
    return { events: events(from, 'first'), nextCursor: 'sample-cursor' };
  },
  listUiEventInstalls: async () => ({ installs: [
    { installId: 'sample-install-web', clientKind: 'browser', eventCount: 12 },
    { installId: 'sample-install-app', clientKind: 'soul-app', eventCount: 5 },
  ] }),
  getAdminUsers: async (): Promise<AdminUsers> => {
    await read('users');
    failOnce('users-error', () => detail(403, 'Admin access required'));
    return { users: state() === 'users-empty' ? [] : userList(), roles: folders() };
  },
  assignUserRoles: async (id:string, roleIds:string[]) => { users=userList().map(u=>u.id===id?{...u,roleIds}:u); return {success:true}; },
  createAdminUser: async (input: DashboardUser) => {
    if (state() === 'users-save-error') throw detail(400, 'User already exists');
    users = [...userList(), input];
    return { user: input };
  },
  updateAdminUser: async (email: string, input: DashboardUserWrite) => {
    if (state() === 'users-save-error') throw detail(400, 'At least one admin user is required');
    users = userList().map(item => item.email === email ? { ...item, ...input } : item);
    return { user: { email, ...input } };
  },
  deleteAdminUser: async (email: string) => {
    if (state() === 'users-delete-error') throw detail(400, 'At least one admin user is required');
    users = userList().filter(item => item.email !== email);
    return { success: true };
  },
  getStorageSettings: async (purpose: StoragePurpose): Promise<StorageSettings> => {
    await read('storage');
    if (purpose === 'board') failOnce('storage-error', () => coded(503, 'R2_SETTINGS_UNAVAILABLE', 'Storage settings are unavailable.'));
    if (state() === 'storage-long') return { ...stored[purpose], endpoint: `https://${longToken}.example.com`, bucket: longToken, accessKeyId: longToken };
    return stored[purpose];
  },
  updateStorageSettings: async (purpose: StoragePurpose, input: StorageSettingsWrite) => {
    if (state() === 'storage-conflict') throw coded(409, 'R2_SETTINGS_CONFLICT', 'Storage settings changed.');
    if (state() === 'storage-invalid') throw coded(422, 'R2_SETTINGS_INVALID', 'Invalid storage settings.');
    const { expectedVersion, secretAccessKey, ...value } = input;
    stored[purpose] = { ...value, version: expectedVersion + 1,
      secretAccessKeyConfigured: secretAccessKey === undefined ? stored[purpose].secretAccessKeyConfigured : secretAccessKey !== '' };
    return stored[purpose];
  },
  checkStorageSettings: async (purpose: StoragePurpose) => {
    if (state() === 'storage-check-error') throw coded(503, 'R2_SETTINGS_UNAVAILABLE', 'Storage settings are unavailable.');
    const status = state() === 'storage-check-failed' ? 'access_failed' : purpose === 'board' ? 'ok' : 'not_configured';
    return { status, message: '' };
  },
};
