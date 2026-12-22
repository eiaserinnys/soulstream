import { asRecord } from '../../../../packages/wire-schema/src/json_record';
import { ApiHttpError } from '../../api/clientCore';

/** Reads the `{ detail: { error: { code, message, issues } } }` shape the admin settings routes answer with. */
export function readAdminFailure(cause: unknown) {
  if (!(cause instanceof ApiHttpError)) {
    return { message: cause instanceof Error ? cause.message : String(cause), serverMessage: true, status: undefined, code: undefined, issues: undefined, referencedBy: undefined, permissionContradictions: false };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(cause.body); } catch { parsed = undefined; }
  const root = asRecord(parsed) ?? {};
  const detail = asRecord(root.detail);
  const envelope = asRecord(detail?.error) ?? asRecord(root.error) ?? root;
  const message = [envelope.message, root.detail, detail?.message, root.error, root.message]
    .find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  return {
    message: message ?? cause.message,
    serverMessage: Boolean(message),
    status: cause.status,
    code: typeof envelope.code === 'string' ? envelope.code : undefined,
    issues: Array.isArray(envelope.issues) ? envelope.issues as unknown[] : undefined,
    referencedBy: Array.isArray(envelope.referenced_by) ? envelope.referenced_by.map(String) : undefined,
    permissionContradictions: cause.status === 409 && Array.isArray(root.contradictions) && root.contradictions.length > 0,
  };
}
