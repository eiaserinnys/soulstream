import { z } from "zod";
import { CARD_STATUSES } from "@soulstream/wire-schema";
import { CARD_COLOR_KEYS } from "@soulstream/wire-schema/card-colors";
import { cardCheckSchema, cardCloseWhenSchema, cardVerdictSchema, cardEvidenceSchema, cardQuestionAttachmentsSchema, cardQuestionInputIssues, cardQuestionKindSchema, cardQuestionOptionsInputSchema, cardQuestionTitleSchema, cardVerificationConditionSchema, cardVerificationWakeAtSchema, cardVerificationWaitingForSchema } from "@soulstream/mcp-contract";
import type { CardControlPlaneService } from "./card_control_plane_service.js";
import type { FolderActorParams } from "./control_plane/card_types.js";
import type { CardQuestionAnswerInput } from "./card_question_rules.js";
import { serializeCardMutation, serializeCardRow } from "../folders/folder_contracts.js";
import { invalidCard } from "./card_assignee.js";
import { hasHighUnicodeEscape, UNICODE_ESCAPE_MESSAGE } from "./card_agent_text.js";
import { PERSISTENT_CREATE_CARD_MESSAGE, PERSISTENT_START_WORK_MESSAGE } from "./card_persistent_session.js";
const id=z.string().min(1);
const attachments=z.array(z.object({nodeId:id,path:id,name:id,mimeType:id}).strict()).default([]);
const assignee=z.object({ kind:z.enum(["agent","human","session"]).nullable(),agentId:id.nullable().optional(),sessionId:id.nullable().optional(),userId:id.nullable().optional() });
const mutation=z.object({ expectedVersion:z.number().int().positive(),idempotencyKey:id,reason:z.string().nullable().optional() });
const transition=mutation.partial({ expectedVersion:true });
const append=z.object({ idempotencyKey:id });
const checkedAppend=append.extend({ expectedVersion:z.number().int().positive().optional() });
const itemId=z.number().int().positive();
const evidence=z.array(cardEvidenceSchema);
/** 공백뿐인 값은 거절하되 옛 꼴의 빈 값 거절 문구는 그대로 둔다. */
const nonBlank=(message:string)=>z.string().min(1).superRefine((value,ctx)=>{
  if(value.length>0&&value.trim().length===0)ctx.addIssue({code:"custom",message});
});
const choiceAnswer=append.extend({ questionId:id,mode:z.literal("choice"),option:nonBlank("선택지를 입력하세요"),answer:nonBlank("답 내용이 필요합니다").optional() });
const textAnswer=append.extend({ questionId:id,mode:z.literal("text"),answer:nonBlank("답 내용이 필요합니다") });
const updateCardFields={ title:id.optional(),brief:z.string().optional(),archived:z.boolean().optional(),assignee:assignee.nullable().optional(),nodeId:id.nullable().optional(),modelPreset:id.nullable().optional(),color:z.enum(CARD_COLOR_KEYS).optional() };
/** snoozedUntil은 사용자(웹, 앱) 전용이라 HTTP 경로의 update_card만 받는다. 에이전트용 MCP 입력에는 드러내지 않는다. */
function updateCardSchema(userFields=false) {
  const fields=userFields ? { ...updateCardFields,snoozedUntil:z.string().nullable().optional() } : updateCardFields;
  return transition.extend(fields).refine(v=>Object.keys(v).some(k=>!["expectedVersion","idempotencyKey","reason"].includes(k)),"Patch requires a field");
}
const updateCardUserSchema=updateCardSchema(true);
export const SNOOZE_MAX_DAYS=30;
const ISO_8601=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
/** 미루는 시각은 지금보다 뒤이고 30일 안이어야 한다. null은 해제다. 어긋나면 400. */
export function parseSnoozedUntil(value:unknown,now:Date=new Date()):string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !ISO_8601.test(value) || Number.isNaN(Date.parse(value)))
    throw boundaryError("snoozedUntil은 ISO 8601 시각 문자열이거나 null이어야 합니다");
  const at=Date.parse(value);
  if (at <= now.getTime()) throw boundaryError("snoozedUntil은 지금보다 뒤여야 합니다");
  if (at > now.getTime()+SNOOZE_MAX_DAYS*24*60*60*1000) throw boundaryError(`snoozedUntil은 ${SNOOZE_MAX_DAYS}일 안이어야 합니다`);
  return new Date(at).toISOString();
}
const outcome = z.string().refine(value => [...value].length <= 24, "결과는 24자까지입니다");
export const cardOperationSchemas={
  create_card:z.object({ folderId:id,title:id,request:z.string(),brief:z.string().optional(),closeWhen:cardCloseWhenSchema.default("review"),attachments,queue:z.boolean().optional(),dependsOn:z.array(id).max(10).optional(),assignee:assignee.nullable().optional(),nodeId:id.nullable().optional(),modelPreset:id.nullable().optional(),idempotencyKey:id }),
  update_card:updateCardSchema(),
  start_card_work:mutation.extend({execution:z.object({registrationId:id,executionCommandId:id}).strict()}),
  set_card_status:transition.extend({ status:z.enum(CARD_STATUSES),blockedKind:z.enum(["limit","question","no_report"]).nullable().optional(),blockedDetail:z.string().nullable().optional(),
    wakeAt:cardVerificationWakeAtSchema.optional(),waitingFor:cardVerificationWaitingForSchema.optional(),verificationCondition:cardVerificationConditionSchema.optional(),report:z.string().optional(),outcome:outcome.optional() })
    .superRefine((value,ctx)=>{
      if (value.outcome !== undefined && value.status !== "done" && value.status !== "cancelled") ctx.addIssue({code:"custom",path:["outcome"],message:"결과는 완료나 취소에서만 받습니다"});
      if (value.report !== undefined && value.status !== "done") ctx.addIssue({ code:"custom",path:["report"],message:"결과 보고는 완료(done)로 옮길 때만 받습니다" });
      if (value.status === "awaiting_verification") {
        if (value.wakeAt === undefined) ctx.addIssue({ code:"custom",path:["wakeAt"],message:"검증 대기에는 wakeAt이 필요합니다" });
        if (value.waitingFor === undefined) ctx.addIssue({ code:"custom",path:["waitingFor"],message:"검증 대기에는 waitingFor가 필요합니다" });
        return;
      }
      if (value.wakeAt !== undefined) ctx.addIssue({ code:"custom",path:["wakeAt"],message:"검증 대기가 아니면 wakeAt을 주지 않습니다" });
      if (value.waitingFor !== undefined) ctx.addIssue({ code:"custom",path:["waitingFor"],message:"검증 대기가 아니면 waitingFor를 주지 않습니다" });
  }),
  move_card:transition.extend({ folderId:id,afterCardId:id.nullable().optional() }),
  reorder_card_queue:mutation.extend({ afterCardId:id.nullable().optional() }),
  add_card_report:append.extend({ title:id,format:z.enum(["markdown","html"]),body:z.string() }),
  update_card_brief:mutation.extend({ brief:z.string() }),
  add_card_comment:append.extend({ body:z.string(),kind:z.enum(["comment","spoken"]).optional(),mode:z.literal("reply").optional(),itemId:itemId.optional(),questionId:id.optional() })
    .strict().superRefine((value,ctx)=>{
      if (value.questionId === undefined) return;
      if (value.itemId !== undefined) ctx.addIssue({code:"custom",path:["itemId"],message:"질문 글타래에는 항목을 함께 줄 수 없습니다"});
      if (value.kind === "spoken") ctx.addIssue({code:"custom",path:["kind"],message:"질문 글타래에는 spoken을 쓸 수 없습니다"});
    }),
  ask_card_question:append.extend({ text:id,title:cardQuestionTitleSchema.optional(),kind:cardQuestionKindSchema.optional(),
    options:cardQuestionOptionsInputSchema.optional(),attachments:cardQuestionAttachmentsSchema.optional(),questionId:id.optional() })
    .strict().superRefine((value,ctx)=>{ for (const issue of cardQuestionInputIssues(value)) ctx.addIssue({code:"custom",path:issue.path,message:issue.message}); }),
  withdraw_card_question:append.extend({ questionId:id,reason:id }),
  answer_card_question:append.extend({ questionId:id,answer:nonBlank("답 내용이 필요합니다") }),
  set_card_items:checkedAppend.extend({ items:z.array(z.object({title:id,check:cardCheckSchema.optional()}).strict()) }),
  add_card_item:append.extend({ title:id,fromCommentId:id,check:cardCheckSchema.optional() }),
  report_card_item:checkedAppend.extend({ itemId,state:z.enum(["doing","done","dropped"]),result:z.string().optional(),evidence:evidence.optional(),caveat:z.string().optional(),reopenReason:z.string().optional(),check:cardCheckSchema.optional(),verdict:cardVerdictSchema.optional(),noNewEvidenceReason:z.string().optional() }),
  confirm_card_item:append.extend({ itemId,confirmed:z.boolean() }),
  update_card_now:checkedAppend.extend({ now:z.string(),turn:z.enum(["agent","user","outside"]),ask:z.string().optional() }),
  set_card_links:append.extend({ links:z.array(z.object({to_card_id:id,on_status:z.enum(["review","done","cancelled","blocked"]),on_outcome:outcome.nullable().optional()})).max(10) }),
  set_card_depends_on:append.extend({ dependsOn:z.array(id).max(10) }),
  add_card_note:checkedAppend.extend({ text:z.string() }),
  request_card_review:checkedAppend.extend({ outcome:outcome.optional(), ask:z.string().optional(), reviewer:z.enum(["user","supervisor"]).optional(),report:z.string().refine(value=>value.trim().length>0 && [...value.trim()].length<=2000).optional() }),
} as const;
export type CardOperation=keyof typeof cardOperationSchemas;
/** 답 operation은 mode가 있으면 그 꼴의 엄격 schema로, 없으면 옛 꼴 그대로 읽는다. */
export function parseCardQuestionAnswer(body:unknown): CardQuestionAnswerInput & { idempotencyKey:string } {
  const mode=typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string,unknown>).mode : undefined;
  if (mode === "choice") return choiceAnswer.strict().parse(body);
  if (mode === "text") return textAnswer.strict().parse(body);
  return cardOperationSchemas.answer_card_question.strict().parse(body);
}
/** 상태 변경·검증 대기를 잘못된 진입점으로 보낸 요청은 계약상 400이다. 기존 엄격 schema 위반의 422는 그대로 둔다. */
function assertVerificationWaitBoundary(operation:CardOperation,input:unknown) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return;
  const body=input as Record<string,unknown>;
  const has=(key:string)=>Object.prototype.hasOwnProperty.call(body,key);
  if (operation === "update_card" && ["status","wakeAt","waitingFor","wake_at","waiting_for"].some(has))
    throw boundaryError("상태 변경과 검증 대기는 POST /api/cards/:id/status로 보냅니다");
  if (operation !== "set_card_status") return;
  const hasWake=has("wakeAt"),hasWaiting=has("waitingFor");
  if (body.status === "awaiting_verification" && (!hasWake || !hasWaiting))
    throw boundaryError("검증 대기에는 wakeAt과 waitingFor가 필요합니다");
  if (body.status !== "awaiting_verification" && (hasWake || hasWaiting || has("verificationCondition")))
    throw boundaryError("검증 대기가 아니면 wakeAt과 waitingFor를 주지 않습니다");
}
function assertReadStateVersion(operation:CardOperation,input:unknown,actor:FolderActorParams) {
  const dependsOnReadState=operation === "reorder_card_queue" || (operation === "set_card_items" && actor.actorKind !== "agent");
  if (dependsOnReadState && (input as { expectedVersion?:unknown } | null)?.expectedVersion === undefined)
    throw boundaryError("expectedVersion이 필요합니다");
}
function boundaryError(message:string) { return Object.assign(new Error(message),{ statusCode:400,code:"INVALID_CARD_REQUEST" }); }
function textValues(value:unknown):string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textValues);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(textValues);
  return [];
}
async function runsAsPersistentSession(service:CardControlPlaneService,actor:FolderActorParams) {
  return actor.actorKind === "agent" && !!actor.actorSessionId && typeof service.isPersistentSession === "function"
    && await service.isPersistentSession(actor.actorSessionId);
}
/** userFields는 웹 HTTP 경로만 켠다. MCP 경로는 켜지 않아 사용자 전용 칸을 받지 않는다. */
export async function executeCardOperation(service:CardControlPlaneService,operation:CardOperation,body:unknown,cardId:string | undefined,actor:FolderActorParams,userFields=false,allowedFolderIds:readonly string[] | null = null) {
  assertVerificationWaitBoundary(operation,body);
  assertReadStateVersion(operation,body,actor);
  const userPatch=userFields && operation === "update_card";
  if (userPatch && typeof body === "object" && body !== null && Object.hasOwn(body,"snoozedUntil"))
    body={ ...body,snoozedUntil:parseSnoozedUntil((body as Record<string,unknown>).snoozedUntil) };
  const schema = operation === "request_card_review" && actor.actorKind === "agent"
    ? cardOperationSchemas.request_card_review.extend({ report:cardOperationSchemas.request_card_review.shape.report.unwrap() })
    : operation === "update_card_now" ? cardOperationSchemas.update_card_now.extend({system:z.unknown().optional()})
      : userPatch ? updateCardUserSchema : cardOperationSchemas[operation];
  const parsed=operation === "answer_card_question" ? parseCardQuestionAnswer(body) : schema.strict().parse(body);
  if (actor.actorKind === "agent" && textValues(parsed).some(hasHighUnicodeEscape)) throw invalidCard(UNICODE_ESCAPE_MESSAGE);
  if (operation === "add_card_comment") {
    const common={ ...actor,cardId:id.parse(cardId) };
    const comment=await service.addComment({ ...common,...cardOperationSchemas.add_card_comment.parse(parsed) });
    return serializeCardRow(comment);
  }
  if (operation === "add_card_note") {
    const common={ ...actor,cardId:id.parse(cardId) };
    const note=await service.addCardNote({ ...common,...cardOperationSchemas.add_card_note.parse(parsed) });
    return serializeCardRow(note);
  }
  const result=await (async () => {
    if (operation === "create_card") {
      const input=cardOperationSchemas.create_card.parse(parsed);
      if (await runsAsPersistentSession(service,actor) && (input.assignee == null || input.modelPreset == null))
        throw invalidCard(PERSISTENT_CREATE_CARD_MESSAGE);
      return service.createCard({ ...actor,...input,allowedFolderIds });
    }
    const common={ ...actor,cardId:id.parse(cardId) };
    switch(operation) {
      case "update_card":return service.patchCard({ ...common,...(userPatch ? updateCardUserSchema : cardOperationSchemas.update_card).parse(parsed) });
      case "start_card_work": {
        if (await runsAsPersistentSession(service,actor)) throw invalidCard(PERSISTENT_START_WORK_MESSAGE);
        return service.startCardWork({ ...common,...cardOperationSchemas.start_card_work.parse(parsed) });
      }
      case "set_card_status":return service.setCardStatus({ ...common,...cardOperationSchemas.set_card_status.parse(parsed) });
      case "move_card":return service.moveCard({ ...common,...cardOperationSchemas.move_card.parse(parsed) });
      case "reorder_card_queue":return service.reorderQueue({ ...common,...cardOperationSchemas.reorder_card_queue.parse(parsed) });
      case "add_card_report":return service.addReport({ ...common,...cardOperationSchemas.add_card_report.parse(parsed) });
      case "update_card_brief":return service.updateCardBrief({ ...common,...cardOperationSchemas.update_card_brief.parse(parsed) });
      case "ask_card_question":return service.askQuestion({ ...common,...cardOperationSchemas.ask_card_question.parse(parsed) });
      case "withdraw_card_question":return service.withdrawQuestion({ ...common,...cardOperationSchemas.withdraw_card_question.parse(parsed) });
      case "answer_card_question":return service.answerQuestion({ ...common,...parseCardQuestionAnswer(parsed) });
      case "set_card_items": {
        const input=cardOperationSchemas.set_card_items.parse(parsed);
        return service.setCardItems({ ...common,...input,items:input.items.map(item=>item.check === undefined ? item.title : item) });
      }
      case "add_card_item":return service.addCardItem({ ...common,...cardOperationSchemas.add_card_item.parse(parsed) });
      case "report_card_item":return service.reportCardItem({ ...common,...cardOperationSchemas.report_card_item.parse(parsed) });
      case "confirm_card_item":return service.confirmCardItem({ ...common,...cardOperationSchemas.confirm_card_item.parse(parsed) });
      case "update_card_now":return service.updateCardNow({ ...common,...cardOperationSchemas.update_card_now.parse(parsed) });
      case "set_card_links":return service.setCardLinks({ ...common,...cardOperationSchemas.set_card_links.parse(parsed),allowedFolderIds });
      case "set_card_depends_on":return service.setCardDependencies({ ...common,...cardOperationSchemas.set_card_depends_on.parse(parsed),allowedFolderIds });
      case "request_card_review":return service.requestCardReview({ ...common,...cardOperationSchemas.request_card_review.parse(parsed) });
    }
  })();
  if (result.snapshot.card && allowedFolderIds !== null)
    result.snapshot.card = (await service.projectCards([result.snapshot.card],allowedFolderIds))[0]!;
  return serializeCardMutation(result);
}
export type CardDetail = NonNullable<Awaited<ReturnType<CardControlPlaneService["getCard"]>>>;
export class CardOperationError extends Error {
  readonly code = "INVALID_CARD_REQUEST";
  constructor(message: string, readonly statusCode: number, readonly reason?: string) {
    super(message);
    this.name = "CardOperationError";
  }
}
export function serializeCardDetail(detail:CardDetail) {
  return { card:serializeCardRow(detail.card),reports:detail.reports.map(serializeCardRow),questions:detail.questions.map(serializeCardRow),
    comments:detail.comments.map(serializeCardRow),sessions:detail.sessions.map(serializeCardRow),descendantSessions:detail.descendantSessions.map(serializeCardRow),notes:detail.notes.map(serializeCardRow),nowHistory:detail.nowHistory,nowHistoryTotal:detail.nowHistoryTotal,nowHistoryCursor:detail.nowHistoryCursor,statusHistory:detail.statusHistory };
}
