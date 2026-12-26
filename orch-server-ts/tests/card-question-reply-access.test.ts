import { describe, expect, it, vi } from "vitest";
import type { FastifyRequest } from "fastify";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { applyCardQuestionReply } from "../src/session/card_question_reply.js";

const request = { log: {} } as unknown as FastifyRequest;
const detail = (folderId: string, createdBy?: string) => ({
  card: { id: "card-1", folder_id: folderId, created_by_user_id: createdBy }, reports: [], questions: [], comments: [], sessions: [], notes: [], nowHistory: [],
});
const cardOptions = (folderId: string, createdBy?: string) => {
  const answer = vi.fn(async () => ({
    operation: { target_kind: "card", target_id: "card-1" },
    snapshot: { folder: { id: folderId }, card: { id: "card-1" } },
    idempotent: false,
  }));
  const service = { getCard: async () => detail(folderId, createdBy), projectCards: async (cards: unknown[]) => cards, answerQuestion: answer };
  return {
    answer,
    options: {
      cardServiceProvider: async () => service,
      provider: { listFolders: async () => [{ id: folderId }] },
    } as never,
  };
};

describe("board answers reach the card only through the same access checks", () => {
  it("denies a resend ACK when the caller cannot read the card folder", async () => {
    const { options, answer } = cardOptions("secret-folder");
    const requireSessionAccess = vi.fn(async () => undefined);
    await expect(applyCardQuestionReply({ action: "card-acked", cardId: "card-1" }, {
      sessionId: "pas", request, requireSessionAccess, cardOptions: options,
      resolveAccess: async () => ({ restricted: true, folders: [] }),
      resolveActor: async () => ({ actorKind: "user", actorUserId: "other@example.com", actorSessionId: null }),
    })).rejects.toMatchObject({ statusCode: 403 });
    expect(answer).not.toHaveBeenCalled();
  });
  it("denies a resend with a different answer instead of returning the stored-answer conflict", async () => {
    const { options } = cardOptions("secret-folder");
    await expect(applyCardQuestionReply({ action: "reject", cardId: "card-1", code: "CARD_QUESTION_CLOSED", status: 409, message: "이미 닫힌 질문입니다" }, {
      sessionId: "pas", request, requireSessionAccess: async () => undefined, cardOptions: options,
      resolveAccess: async () => ({ restricted: true, folders: [] }),
      resolveActor: async () => ({ actorKind: "user", actorUserId: "other@example.com", actorSessionId: null }),
    })).rejects.toMatchObject({ statusCode: 403 });
  });
  it("runs the session check before touching the card", async () => {
    const { options } = cardOptions("report-folder");
    const order: string[] = [];
    await expect(applyCardQuestionReply({ action: "card-acked", cardId: "card-1" }, {
      sessionId: "pas", request,
      requireSessionAccess: async () => { order.push("session"); throw Object.assign(new Error("denied"), { statusCode: 403 }); },
      cardOptions: options,
      resolveAccess: async () => { order.push("card"); return { restricted: false }; },
      resolveActor: async () => ({ actorKind: "user", actorUserId: "director@example.com", actorSessionId: null }),
    })).rejects.toMatchObject({ statusCode: 403 });
    expect(order).toEqual(["session"]);
  });
  it.each([
    { level: "use", reportFolderId: "report-folder", allowed: false },
    { level: "edit", reportFolderId: "report-folder", allowed: true },
    { level: "use", reportFolderId: "card-folder", allowed: false },
    { level: "edit", reportFolderId: "card-folder", allowed: true },
    { level: "use", reportFolderId: "card-folder", author: true, allowed: true },
  ] as const)("checks report answer with $level from $reportFolderId (allowed: $allowed)", async testCase => {
    const { level, reportFolderId, allowed } = testCase;
    const { options, answer } = cardOptions("card-folder", "author" in testCase ? "editor" : undefined);
    const policy = evaluateFolders("editor", [
      { id: "report-folder", kind: "normal" as const, home_user_id: null, parent_folder_id: null },
      { id: "card-folder", kind: "normal" as const, home_user_id: null, parent_folder_id: null },
    ], [
      { role_id: "editor-role", resource_id: "report-folder", level: "edit" },
      { role_id: "editor-role", resource_id: "card-folder", level },
    ]);
    const requireSessionAccess = vi.fn(async () => ({ folderId: reportFolderId }));
    const reply = applyCardQuestionReply({ action: "card", cardId: "card-1", questionId: "q-1", option: "진행" }, {
      sessionId: "pas", request, requireSessionAccess, cardOptions: options,
      resolveAccess: () => ({ restricted: true, policy }),
      resolveActor: () => ({ actorKind: "user", actorUserId: "editor@example.test", actorSessionId: null }),
    });
    if (!allowed) {
      await expect(reply).rejects.toMatchObject({ statusCode: 403, code: "FOLDER_ACCESS_DENIED" });
      expect(answer).not.toHaveBeenCalled();
    } else {
      await expect(reply).resolves.toBeUndefined();
      expect(answer).toHaveBeenCalledOnce();
    }
    expect(requireSessionAccess).toHaveBeenCalledWith({ request, sessionId: "pas" });
  });
  it("saves the answer for unrestricted access", async () => {
    const { options, answer } = cardOptions("report-folder");
    await applyCardQuestionReply({ action: "card", cardId: "card-1", questionId: "q-1", option: "진행" }, {
      sessionId: "pas", request, requireSessionAccess: async () => undefined, cardOptions: options,
      resolveAccess: async () => ({ restricted: false }),
      resolveActor: async () => ({ actorKind: "user", actorUserId: "director@example.com", actorSessionId: null }),
    });
    expect(answer).toHaveBeenCalledTimes(1);
  });
});

describe("board answers pass their chosen answer mode to the card route", () => {
  it("sends a choice answer with its option and appended text", async () => {
    const { options, answer } = cardOptions("report-folder");
    await applyCardQuestionReply({ action: "card", cardId: "card-1", questionId: "q-1", option: "진행", text: "덧붙임" }, {
      sessionId: "pas", request, requireSessionAccess: async () => undefined, cardOptions: options,
      resolveAccess: async () => ({ restricted: false }),
      resolveActor: async () => ({ actorKind: "user", actorUserId: "director@example.com", actorSessionId: null }),
    });
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({
      cardId: "card-1", questionId: "q-1", idempotencyKey: "report-answer:q-1", mode: "choice", option: "진행", answer: "덧붙임",
    }));
  });
  it("sends a text answer without an option", async () => {
    const { options, answer } = cardOptions("report-folder");
    await applyCardQuestionReply({ action: "card", cardId: "card-1", questionId: "q-1", mode: "text", text: "직접 쓴 답" }, {
      sessionId: "pas", request, requireSessionAccess: async () => undefined, cardOptions: options,
      resolveAccess: async () => ({ restricted: false }),
      resolveActor: async () => ({ actorKind: "user", actorUserId: "director@example.com", actorSessionId: null }),
    });
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({
      cardId: "card-1", questionId: "q-1", idempotencyKey: "report-answer:q-1", mode: "text", answer: "직접 쓴 답",
    }));
    expect((answer.mock.calls[0] as unknown[])[0]).not.toHaveProperty("option");
  });
  it("returns a cardless reject after the session check without reading a card", async () => {
    const getCard = vi.fn(async () => { throw new Error("card lookup must not run"); });
    const options = {
      cardServiceProvider: async () => ({ getCard, answerQuestion: vi.fn() }),
      provider: { listFolders: async () => [{ id: "report-folder" }] },
    } as never;
    const requireSessionAccess = vi.fn(async () => undefined);
    const failure = await applyCardQuestionReply({ action: "reject", cardId: null, code: "CARD_QUESTION_ANSWER_INVALID", status: 422, message: "답 내용이 필요합니다" }, {
      sessionId: "pas", request, requireSessionAccess, cardOptions: options,
      resolveAccess: async () => ({ restricted: false }),
      resolveActor: async () => ({ actorKind: "user", actorUserId: "director@example.com", actorSessionId: null }),
    });
    expect(requireSessionAccess).toHaveBeenCalledTimes(1);
    expect(getCard).not.toHaveBeenCalled();
    expect(failure).toEqual({ status: 422, body: { detail: { error: { code: "CARD_QUESTION_ANSWER_INVALID", message: "답 내용이 필요합니다" } } } });
  });
});
