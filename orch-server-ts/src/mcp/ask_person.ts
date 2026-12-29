import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import { isAskRun } from "../session/steering_delivery_invoker.js";
import { AnswerRefusal, personalAnswerCopy, preparePersonalQuestion } from "../cards/personal_answer.js";
import type { McpToolHandler } from "./types.js";

export const askPerson: McpToolHandler = async (options, args, context) => {
  const run = context.callerSessionId;
  const sql = options.askSql;
  if (
    !sql ||
    !run ||
    context.principal !== "internal" ||
    context.systemCaller ||
    context.ownedAgent ||
    Object.keys(args).length ||
    !(await isAskRun(sql, run))
  )
    return errorResult("Only the original assistant answering a colleague can ask its person.");
  let copy = personalAnswerCopy();
  try {
    const request = await preparePersonalQuestion(sql, run);
    copy = request.copy;
    const service = await options.cards.cardServiceProvider?.();
    if (!service) throw new Error("Card service unavailable");
    await service.createPersonalQuestion(request);
    return jsonResult({ accepted: true });
  } catch (error) {
    if (error instanceof AnswerRefusal) {
      options.audit?.recordRefusal?.(error.entry);
      return errorResult(error.message);
    }
    options.cluster?.logger?.warn(
      { run, name: error instanceof Error ? error.name : "unknown" },
      "Personal question failed",
    );
    return errorResult(copy.failed);
  }
};

export const draftAnswer: McpToolHandler = async (options, args, context) => {
  const session = context.callerSessionId;
  const denied = personalAnswerCopy().denied;
  if (!session || context.principal !== "internal" || context.systemCaller || context.ownedAgent ||
      context.oauthPerson || context.externalCaller || typeof args.card_id !== "string" ||
      typeof args.text !== "string" || !args.text.trim()) return errorResult(denied);
  try {
    const service = await options.cards.cardServiceProvider?.();
    const result = await service?.draftAnswer(args.card_id, session, args.text);
    return result?.message ? jsonResult({ message: result.message }) : errorResult(result?.error ?? denied);
  } catch (error) {
    if (error instanceof AnswerRefusal) {
      options.audit?.recordRefusal?.(error.entry);
      return errorResult(error.message);
    }
    options.cluster?.logger?.warn({ session, name: error instanceof Error ? error.name : "unknown" }, "Draft failed");
    return errorResult(denied);
  }
};
