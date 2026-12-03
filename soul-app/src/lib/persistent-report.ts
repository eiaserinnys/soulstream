import type { PersistentReportEntry } from '../../../packages/wire-schema/src/persistent_report';
import type { MessageContextItem } from '../api/types';

export type ReportReplyDraft = { key: string; option: string; text: string };
export type ReportSendContext = {
  contextItems?: MessageContextItem[];
  reportBase?: PersistentReportEntry[];
  reportReply?: ReportReplyDraft;
};

export function isReportReply(text: string, reply: ReportReplyDraft | null | undefined): reply is ReportReplyDraft {
  return !!reply && text.trim() === reply.text;
}

export function pendingReportReply(contextItems: MessageContextItem[] | undefined): { key: string; option: string } | undefined {
  return contextItems?.find(item => item.key === 'persistent_report_reply')?.content as { key: string; option: string } | undefined;
}
