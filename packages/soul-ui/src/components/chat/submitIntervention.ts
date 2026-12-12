import { appendAttachmentPathNotes } from "@soulstream/wire-schema/attachment-path-notes";
import { dictionaries, type Language } from "@soulstream/i18n";
import { readServerError } from "../../lib/server-http-error";
import { extractErrorDetail } from "./submitErrors";
import type { InterveneResponse } from "../../shared/api-types";
import type { ReportContextItem } from '../../shared/persistent-report';

export interface SubmitInterventionContext {
  /** 세션 식별자 (activeSessionKey). */
  sessionKey: string;
  /** 사용자가 입력한 메시지 (이미 trim 된 상태). */
  text: string;
  /** 서버에 업로드된 첨부 파일 경로. 없으면 생략한다. */
  attachmentPaths?: string[];
  /** fetch AbortController 의 signal. 이전 요청 취소 지원. */
  signal?: AbortSignal;
  language?: Language;
  contextItems?: ReportContextItem[];
  deliveryId?: string;
}

export interface SubmitInterventionResult {
  ok: true;
  delivered: boolean | null;
  reason: string | null;
  consumeWhen: "next_turn" | null;
}

export class SubmitInterventionHttpError extends Error {
  constructor(readonly detail: string | null, readonly status: number, language: Language = "en", readonly code?: string) {
    super(detail ?? dictionaries[language].ui.chat.unknownError);
    this.name = "SubmitInterventionHttpError";
  }
}

export async function submitIntervention(
  ctx: SubmitInterventionContext,
): Promise<SubmitInterventionResult> {
  const { sessionKey, text, attachmentPaths, signal } = ctx;
  const messageText = appendAttachmentPathNotes(text, attachmentPaths);

  // R-2 fix(2026-05-10): `credentials: "include"`를 명시한다. 동 리포의 다른
  // dashboard fetch(예: useMessageHistoryBuffer.ts:129,187)는 모두 명시하고 있으며,
  // cross-subdomain 배포 시 cookie(JWT) 미전송으로 caller_info 신원이 사라지는
  // G-1 회로(atom bfdf8f2f)를 §9 대칭성으로 닫는다.
  const response = await fetch(
    `/api/sessions/${encodeURIComponent(sessionKey)}/intervene`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        text: messageText,
        user: "dashboard",
        ...(ctx.deliveryId ? { delivery_id: ctx.deliveryId, ack_mode: "durable" } : {}),
        ...(ctx.contextItems?.length ? { context_items: ctx.contextItems } : {}),
        ...(attachmentPaths && attachmentPaths.length > 0
          ? { attachmentPaths }
          : {}),
      }),
      signal,
    },
  );

  if (!response.ok) {
    const body = await response
      .json()
      .catch(() => undefined);
    const detail = extractErrorDetail(body);
    throw new SubmitInterventionHttpError(
      detail?.trim() ? detail : null,
      response.status,
      ctx.language,
      readServerError(body).code,
    );
  }

  const verdict = await response.json() as InterveneResponse;

  return {
    ok: true,
    delivered: typeof verdict.delivered === "boolean" ? verdict.delivered : null,
    reason: typeof verdict.reason === "string" ? verdict.reason : null,
    consumeWhen: verdict.consumeWhen === "next_turn" ? "next_turn" : null,
  };
}
