import type { AttachmentScope } from "@soulstream/wire-schema/attachments";

import {
  AttachmentReadError,
  type AttachmentReadRepository,
} from "./attachment_read_service.js";

export type WorkerAttachmentReadInput = {
  readonly sessionId: string;
  readonly nodeId: string;
  readonly attachmentId: string;
  readonly mode: "input" | "resolve";
  readonly deliveryId?: string;
};

export type WorkerAttachmentSession = {
  readonly nodeId: string;
  readonly cardId: string | null;
  readonly assigneeCardIds: readonly string[];
};

export type WorkerAttachmentDelivery = {
  readonly targetSessionId: string | null;
  readonly attachmentIds: readonly string[];
};

export type CreateWorkerAttachmentAccessOptions = {
  readonly repository: AttachmentReadRepository;
  readonly isProducedByCard: (cardId: string, attachmentId: string) => Promise<boolean>;
  readonly findSession: (id: string) => Promise<WorkerAttachmentSession | null>;
  readonly findDelivery: (id: string) => Promise<WorkerAttachmentDelivery | null>;
};

export function createWorkerAttachmentAccess(options: CreateWorkerAttachmentAccessOptions): {
  readonly require: (input: WorkerAttachmentReadInput) => Promise<AttachmentScope>;
} {
  return {
    async require(input) {
      const session = await options.findSession(input.sessionId);
      if (session === null) {
        throw new AttachmentReadError("SESSION_NOT_FOUND", "Session not found", 404);
      }
      if (session.nodeId !== input.nodeId) {
        throw new AttachmentReadError(
          "ATTACHMENT_NODE_MISMATCH",
          "Attachment access denied",
          403,
        );
      }
      if (input.mode === "resolve" && input.deliveryId !== undefined) {
        throw invalidContextError();
      }

      const sessionScope: AttachmentScope = { type: "session", id: input.sessionId };
      const sessionEvidence = await options.repository.getSqlScopeEvidence(
        sessionScope,
        input.attachmentId,
      );
      if (sessionEvidence?.hasStoredRef === true) return sessionScope;

      if (input.mode === "input" && input.deliveryId !== undefined) {
        const delivery = await options.findDelivery(input.deliveryId);
        if (delivery !== null && delivery.targetSessionId !== input.sessionId) {
          throw accessDeniedError();
        }
        if (delivery?.attachmentIds.includes(input.attachmentId)) return sessionScope;
      }

      const cardIds = new Set([
        ...(session.cardId === null ? [] : [session.cardId]),
        ...session.assigneeCardIds,
      ]);
      for (const id of cardIds) {
        const scope: AttachmentScope = { type: "card", id };
        const evidence = await options.repository.getSqlScopeEvidence(scope, input.attachmentId);
        if (evidence?.hasStoredRef === true) return scope;
      }

      for (const id of cardIds) {
        if (await options.isProducedByCard(id, input.attachmentId)) return { type: "card", id };
      }

      throw new AttachmentReadError(
        "ATTACHMENT_REF_REQUIRED",
        "Attachment access denied. 같은 카드의 담당이나 소속 세션이 해당 카드 범위 또는 범위 없이 등록한 첨부는 연결 전에도 읽을 수 있습니다. 그 밖에는 담당이 이 세션이 속하거나 담당하는 카드에 첨부를 연결하거나, 첨부가 이 세션이 받은 메시지나 이 세션의 출력(attach_session_output)에 실리면 읽을 수 있습니다.",
        403,
      );
    },
  };
}

function invalidContextError(): AttachmentReadError {
  return new AttachmentReadError(
    "ATTACHMENT_INVALID_CONTEXT",
    "Invalid attachment context",
    422,
  );
}

function accessDeniedError(): AttachmentReadError {
  return new AttachmentReadError(
    "ATTACHMENT_ACCESS_DENIED",
    "Attachment access denied. 이 전달은 다른 세션 앞으로 온 것이므로, 첨부가 이 세션이 받은 메시지에 실리거나 이 세션이 속하거나 담당하는 카드에 연결돼야 읽을 수 있습니다.",
    403,
  );
}
