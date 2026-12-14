import type { ApiRequestContext } from './clientCore';

export interface UiEventRow {
  eventId: string;
  occurredAt: string;
  clientKind: string;
  installId: string;
  type: string;
  target: { kind: string; id: string } | null;
  entry: string | null;
  attrs: Record<string, unknown>;
}
export interface UiEventInstall { installId: string; clientKind: string; eventCount: number }
export interface UiEventQuery { from: string; to: string; installId?: string; cursor?: string }

export interface DashboardUser {
  email: string;
  displayName: string | null;
  isAdmin: boolean;
  id: string;
  roleIds: string[];
}
export interface AdminUsers { users: DashboardUser[]; roles: { id: string; name: string }[] }
export type DashboardUserWrite = Pick<DashboardUser, 'displayName' | 'isAdmin'>;

export type StoragePurpose = 'board' | 'attachment';
export interface StorageSettings {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKeyConfigured: boolean;
  version: number;
}
export type StorageSettingsWrite = Pick<StorageSettings, 'endpoint' | 'bucket' | 'accessKeyId'> & {
  expectedVersion: number;
  /** 빈 문자열이면 저장된 비밀 키를 지우고, 없으면 그대로 둔다. */
  secretAccessKey?: string;
};

const PAGE_SIZE = 100;

export function createRecordsSettingsEndpoints({ base, authFetch, readJson, buildQuery }: ApiRequestContext) {
  const read = <T>(path: string, op: string, init?: RequestInit): Promise<T> =>
    authFetch(`${base}${path}`, init).then((response) => readJson<T>(response, op));
  const write = <T>(method: string, path: string, op: string, input: object): Promise<T> =>
    read<T>(path, op, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const users = '/api/admin/users';
  const user = (email: string) => `${users}/${encodeURIComponent(email)}`;
  const storage = (purpose: StoragePurpose) => `/api/admin/settings/${purpose}-r2`;
  return {
    listUiEvents: ({ from, to, installId, cursor }: UiEventQuery) =>
      read<{ events: UiEventRow[]; nextCursor: string | null }>(
        `/api/ui-events?${buildQuery({ from, to, limit: PAGE_SIZE, installId, cursor })}`, 'listUiEvents'),
    listUiEventInstalls: ({ from, to }: Pick<UiEventQuery, 'from' | 'to'>) =>
      read<{ installs: UiEventInstall[] }>(`/api/ui-events/installs?${buildQuery({ from, to })}`, 'listUiEventInstalls'),
    getAdminUsers: () => read<AdminUsers>(users, 'getAdminUsers'),
    assignUserRoles: (principalId: string, roleIds: string[]) =>
      write<{ success: boolean }>('PUT', '/api/admin/role-assignments', 'assignUserRoles', { principalKind:'user', principalId, roleIds }),
    createAdminUser: (input: DashboardUserWrite & {email: string}) => write<{ user: DashboardUser }>('POST', users, 'createAdminUser', input),
    updateAdminUser: (email: string, input: DashboardUserWrite) => write<{ user: DashboardUser }>('PATCH', user(email), 'updateAdminUser', input),
    deleteAdminUser: (email: string) => read<{ success: boolean }>(user(email), 'deleteAdminUser', { method: 'DELETE' }),
    getStorageSettings: (purpose: StoragePurpose) => read<StorageSettings>(storage(purpose), 'getStorageSettings'),
    updateStorageSettings: (purpose: StoragePurpose, input: StorageSettingsWrite) =>
      write<StorageSettings>('PUT', storage(purpose), 'updateStorageSettings', input),
    checkStorageSettings: (purpose: StoragePurpose) =>
      read<{ status: string; message?: string }>(`${storage(purpose)}/check`, 'checkStorageSettings', { method: 'POST' }),
  };
}
