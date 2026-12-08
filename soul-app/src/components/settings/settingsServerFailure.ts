import { isRecord } from '../../../../packages/wire-schema/src/json_record';
import { ApiHttpError } from '../../api/clientCore';

export function settingsServerFailure(error: unknown): { message?: string; issues: string[] } {
  if (!(error instanceof ApiHttpError)) return { issues: [] };
  let payload: unknown;
  try { payload = JSON.parse(error.body); } catch { return { issues: [] }; }
  const detail = isRecord(payload) ? payload.detail : undefined;
  const envelope = isRecord(detail) && isRecord(detail.error) ? detail.error : undefined;
  const message = envelope?.message ?? detail;
  const issues = Array.isArray(envelope?.issues) ? envelope.issues : [];
  return {
    message: typeof message === 'string' && message.trim() ? message : undefined,
    issues: error.status === 422 ? issueLines(issues) : [],
  };
}

function issueLines(issues: readonly unknown[]): string[] {
  return issues.flatMap((issue) => {
    if (!isRecord(issue) || typeof issue.message !== 'string') return [];
    const path = Array.isArray(issue.path) ? issue.path.join('.') : '';
    return [path ? `${path}: ${issue.message}` : issue.message];
  });
}
