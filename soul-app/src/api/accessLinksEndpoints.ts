import type { ApiRequestContext } from './clientCore';

export type AccessLinkGrant = 'send' | 'read_own' | 'read_history' | 'control';
export interface AccessLinkDto {
  id: string;
  label: string;
  target_session_id: string;
  permissions: AccessLinkGrant[];
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}
export interface AccessLinkCreate {
  target_session_id: string;
  label: string;
  permissions: AccessLinkGrant[];
  expires_in_seconds: number;
}
/** 만든 응답에만 URL이 있고, 이 값은 다시 읽을 수 없다. */
export type AccessLinkIssued = Pick<AccessLinkDto, 'id' | 'label' | 'target_session_id' | 'permissions' | 'expires_at'> & { url: string };

export function createAccessLinksEndpoints({ base, authFetch, readJson, requireOk }: ApiRequestContext) {
  const root = `${base}/api/access-links`;
  return {
    listAccessLinks: (): Promise<AccessLinkDto[]> => authFetch(root).then(res => readJson(res, 'listAccessLinks')),
    createAccessLink: (input: AccessLinkCreate): Promise<AccessLinkIssued> => authFetch(root, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    }).then(res => readJson(res, 'createAccessLink')),
    revokeAccessLink: (id: string): Promise<void> => authFetch(`${root}/${encodeURIComponent(id)}`, { method: 'DELETE' })
      .then(res => requireOk(res, 'revokeAccessLink')),
  };
}
