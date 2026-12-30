import { CARD_STATUSES } from "@soulstream/wire-schema";
import { isPostgresStatementTimeout } from "../cogito/cogito_routes.js";
import { isDirectPerson } from "../librarian/questions.js";
import {folderPolicy} from "../board/board_access.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { MESSAGE_BODY_LIMIT } from "../conversation/conversation_messages.js";
import { allowed, cardAllowedFolderIds, cardMutationErrorResponse, CardNotFoundError, cardRouteErrorResponse, listCardRouteBody, mutateCardRouteBody, readCardRouteBody, readClientMutationId, sendCardMessageSchema } from "./card_route_body.js";
import { serializeCardRow } from "../folders/folder_contracts.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type {
  CardCommentAttachmentUploadInput,
  CardCommentAttachmentUploadResult,
  FolderRouteOptions,
} from "../folders/folder_routes.js";
import { dashboardFolderActor } from "../folders/folder_workspace_routes.js";
import { CardOperationError, type CardOperation } from "./card_operations.js";
import { verifyServiceBearerAuthorization } from "../auth/service_bearer.js";

const mutations:readonly ["POST" | "PATCH" | "PUT",string,CardOperation][]=[
  ["POST","/api/cards","create_card"],["PATCH","/api/cards/:id","update_card"],
  ["POST","/api/cards/:id/start-work","start_card_work"],
  ["POST","/api/cards/:id/status","set_card_status"],["POST","/api/cards/:id/move","move_card"],
  ["POST","/api/cards/:id/queue-position","reorder_card_queue"],["POST","/api/cards/:id/reports","add_card_report"],
  ["POST","/api/cards/:id/comments","add_card_comment"],
  ["POST","/api/cards/:id/items/:itemId/confirm","confirm_card_item"],
  ["POST","/api/cards/:id/questions","ask_card_question"],
  ["POST","/api/cards/:id/questions/:qid/withdraw","withdraw_card_question"],
  ["POST","/api/cards/:id/questions/:qid/answer","answer_card_question"],
  ["PUT","/api/cards/:id/links","set_card_links"],
];
export const cardRouteAuthRequirements:Record<string,boolean>=Object.fromEntries([
  ...mutations.map(([method,path])=>[`${method} ${path}`,true]),
  ["POST /api/cards/:id/detach-agents",true],
  ["POST /api/cards/:id/execute",true],["GET /api/cards/:id/execution",true],["POST /api/cards/:id/execution-settings",true],
  ["GET /api/cards/search",true],["GET /api/cards",true],["GET /api/cards/:id",true],["GET /api/cards/:id/reports",true],
  ["GET /api/cards/:id/now-history",true],["GET /api/cards/:id/messages",true],["POST /api/cards/:id/messages",true],["GET /api/cards/:id/progress",true],
]);
export function registerCardRoutes(app: FastifyInstance, options: FolderRouteOptions) {
  app.post<{Params:{id:string}}>("/api/cards/:id/detach-agents",async(request,reply)=>{
    try {
      const actor=await cardActor(request,options).catch(()=>undefined);
      if (!actor || !isDirectPerson(actor)) return reply.code(403).send({detail:{error:{code:"HUMAN_ONLY",message:"Only a person can detach agents"}}});
      const service=await options.cardServiceProvider!();
      const card=await service.getCardAccessMeta(request.params.id);
      if (!card) throw new CardNotFoundError();
      await allowed(options,()=>options.accessProvider.resolveAccess(request),card.folder_id,"edit");
      const allowedIds=await cardAllowedFolderIds(options,()=>options.accessProvider.resolveAccess(request));
      const result=await service.detachAgents(request.params.id,card.folder_id,actor,allowedIds);
      return {...result,card:serializeCardRow(result.card)};
    } catch(error) {
      const response=cardRouteErrorResponse(error);
      return reply.code(response.status).send(response.body);
    }
  });
  const mutation=z.object({expectedVersion:z.number().int().positive(),idempotencyKey:z.string().min(1)}).strict();
  const confirmBody=z.object({confirmed:z.boolean(),idempotencyKey:z.string().min(1).optional()}).strict();
  const confirmItemId=z.string().regex(/^[1-9][0-9]*$/).transform(Number).refine(Number.isSafeInteger);
  const settings=mutation.extend({folderId:z.string().min(1),confirmAccessLoss:z.boolean().optional(),nodeId:z.string().nullable(),agentId:z.string().nullable(),modelPreset:z.string().nullable()});
  for(const operation of ['execute','execution','execution-settings'] as const){
    app.route<{Params:{id:string};Querystring:{requestId?:string}}>({method:operation==='execution'?'GET':'POST',url:`/api/cards/:id/${operation}`,handler:async(request,reply)=>{
      try{
        const service=await options.cardServiceProvider!();
        const detail=await service.getCard(request.params.id);
        if(!detail)throw Object.assign(new Error("Card not found"),{statusCode:404});
        const access=await options.accessProvider.resolveAccess(request);
        const own=folderPolicy(access)?.userId===detail.card.created_by_user_id;
        await allowed(options,()=>access,detail.card.folder_id,operation==="execution"?"view":operation==="execute" && own?"use":"edit");
        const {input,clientMutationId}=readClientMutationId(request.body,request.headers["x-client-mutation-id"]);
        const actor=await cardActor(request,options,clientMutationId);
        if(actor.actorKind!=='user')throw Object.assign(new Error("사용자 실행 경로입니다."),{statusCode:403});
        if(operation==='execution-settings'){
          const body=settings.parse(input);
          if (body.folderId!==detail.card.folder_id) await allowed(options,()=>access,detail.card.folder_id,"manage");
          await allowed(options,()=>access,body.folderId,"edit");
          await service.saveExecutionSettings({...body,...actor,cardId:request.params.id});
          return echoClientMutationId({card:serializeCardRow((await service.getCard(request.params.id,await cardAllowedFolderIds(options,()=>options.accessProvider.resolveAccess(request))))!.card)},clientMutationId);
        }
        if(!options.cardExecutionServiceProvider)throw Object.assign(new Error("Card execution unavailable"),{statusCode:503});
        const executor=await options.cardExecutionServiceProvider();
        const result=operation==='execute'?await executor.execute({...mutation.partial({expectedVersion:true}).parse(input),...actor,cardId:request.params.id})
          :await executor.observe(request.params.id,z.string().min(1).parse(request.query.requestId),actor);
        const allowedIds=await cardAllowedFolderIds(options,()=>options.accessProvider.resolveAccess(request));
        const card=allowedIds===null?result.card:(await service.projectCards([result.card],allowedIds))[0]!;
        return reply.code(result.execution.state==='pending'?202:200).send(echoClientMutationId({...result,card:serializeCardRow(card)},clientMutationId));
      }catch(error){const failure=await cardMutationErrorResponse(options,()=>options.accessProvider.resolveAccess(request),error);return reply.code(failure.status).send(failure.body);}
    }});
  }
  const searchQuery = z.object({
    q: z.string().min(1).max(200).transform((value) => value.trim()).pipe(z.string().min(1)),
    folderId: z.string().min(1).optional(),
    status: z.string().transform((value) => value.split(",")).pipe(z.array(z.enum(CARD_STATUSES))).optional(),
    includeClosed: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
    includeArchived: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
    limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(50)).optional(),
  }).strict();
  app.get("/api/cards/search", async (request, reply) => {
    const parsed = searchQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ detail: "Invalid card search filters" });
    const filters = parsed.data;
    const deadlineAt = Date.now() + 14900;
    const controller = new AbortController();
    const abort = () => controller.abort();
    reply.raw.once("close", abort);
    try {
      const access = await options.accessProvider.resolveAccess(request);
      const service = await options.cardServiceProvider!();
      const allowedIds = await service.mcpRead.allowedSearchFolders(access, deadlineAt);
      if (filters.folderId && (filters.folderId === "claude" || filters.folderId === "llm"
        || (allowedIds !== null && !allowedIds.includes(filters.folderId)))) {
        return reply.code(403).send({ detail: { error: { code: "FOLDER_ACCESS_DENIED", message: "Folder access denied" } } });
      }
      const search = await service.mcpRead.searchCards({
        query: filters.q, folder_id: filters.folderId, limit: filters.limit,
      }, allowedIds, {
        matchMode: "indexed", archiveScope: "card_and_folder", allowPureNumberArchiveBypass: true,
        includeArchived: filters.includeArchived, includeClosed: filters.includeClosed, statuses: filters.status,
        deadlineAt, signal: controller.signal,
      });
      return {
        ...search,
        results: search.results.map(({
          id, number, folderId, folderName, title, status, archived, now,
          assigneeKind, assigneeAgentId, assigneeSessionId, updatedAt, matchSource, exactNumberPin, snippet,
        }) => ({
          id, number, folderId, folderName, title, status, archived, now,
          assigneeKind, assigneeAgentId, assigneeSessionId, updatedAt, matchSource, exactNumberPin, snippet,
        })),
      };
    } catch (error) {
      if (isPostgresStatementTimeout(error)) return reply.code(504).send({ detail: "Search timed out" });
      const failure = cardRouteErrorResponse(error);
      return reply.code(failure.status).send(failure.body);
    } finally {
      reply.raw.off("close", abort);
    }
  });
  app.get<{ Querystring: { folderId?: string; status?: string } }>("/api/cards", async (request, reply) => {
    try {
      const body = await listCardRouteBody(options, request.query, () => options.accessProvider.resolveAccess(request));
      await options.assigneeAgentEnricher?.enrichCards(body.cards);
      return body;
    }
    catch (error) { const failure = cardRouteErrorResponse(error); return reply.code(failure.status).send(failure.body); }
  });
  for (const reports of [false, true]) {
    app.get<{ Params: { id: string } }>(`/api/cards/:id${reports ? "/reports" : ""}`, async (request, reply) => {
      try {
        const body = await readCardRouteBody(options, request.params.id, () => options.accessProvider.resolveAccess(request), reports, request.headers["x-soulstream-agent-session-id"] ? await authenticatedCardActor(request,options) : await dashboardFolderActor(request,options).catch(()=>undefined));
        if (!reports) await options.assigneeAgentEnricher?.enrichDetail(body as Record<string, unknown>);
        return body;
      }
      catch (error) { const failure = cardRouteErrorResponse(error); return reply.code(failure.status).send(failure.body); }
    });
  }
  app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string } }>("/api/cards/:id/now-history", async (request, reply) => {
    try {
      const service = await options.cardServiceProvider!();
      const meta = await service.getCardAccessMeta(request.params.id);
      if (!meta) throw new CardNotFoundError();
      await allowed(options, () => options.accessProvider.resolveAccess(request), meta.folder_id);
      const cursor = request.query.cursor;
      const limit = request.query.limit === undefined ? 50 : Number(request.query.limit);
      if (!cursor || !Number.isInteger(limit) || limit < 1 || limit > 100)
        throw Object.assign(new Error("Invalid card history cursor or limit"), { statusCode: 400 });
      return await service.getCardNowHistoryPage(request.params.id, cursor, limit);
    } catch (error) { const failure = cardRouteErrorResponse(error); return reply.code(failure.status).send(failure.body); }
  });
  app.get<{ Params: { id: string } }>("/api/cards/:id/progress", async (request, reply) => {
    try {
      const service = await options.cardServiceProvider!();
      const meta = await service.getCardAccessMeta(request.params.id);
      if (!meta) throw new CardNotFoundError();
      await allowed(options, () => options.accessProvider.resolveAccess(request), meta.folder_id);
      return await service.getCardProgress(request.params.id);
    } catch (error) { const failure = cardRouteErrorResponse(error); return reply.code(failure.status).send(failure.body); }
  });
  app.get<{ Params: { id: string }; Querystring: { sessionId?: string; limit?: string } }>("/api/cards/:id/messages", async (request, reply) => {
    try {
      const service = await options.cardServiceProvider!();
      const detail = await service.getCard(request.params.id);
      if (!detail) throw new CardNotFoundError();
      await allowed(options, () => options.accessProvider.resolveAccess(request), detail.card.folder_id);
      const messages = await service.getCardSessionMessages(request.params.id,
        { sessionId: request.query.sessionId ?? null, limit: request.query.limit ?? null });
      if (!messages) throw new CardNotFoundError();
      return messages;
    } catch (error) { const failure = cardRouteErrorResponse(error); return reply.code(failure.status).send(failure.body); }
  });
  app.post<{ Params: { id: string } }>("/api/cards/:id/messages", { bodyLimit: MESSAGE_BODY_LIMIT }, async (request, reply) => {
    try {
      const body = sendCardMessageSchema.parse(request.body ?? {});
      const text = body.text.trim();
      const attachments = body.attachments ?? [];
      if (!text && attachments.length === 0) throw new CardOperationError("메시지 내용을 입력하십시오.", 422, "message_empty");
      const service = await options.cardServiceProvider!();
      const detail = await service.getCard(request.params.id);
      if (!detail) throw new CardNotFoundError();
      await allowed(options, () => options.accessProvider.resolveAccess(request), detail.card.folder_id);
      const actor = await cardActor(request, options);
      if (actor.actorKind !== "user") return reply.code(403).send({ error: "Forbidden", message: "Only user actors can send card session messages" });
      const requested = body.sessionId?.trim() ?? "";
      const firstSessionId = typeof detail.sessions[0]?.session_id === "string" ? detail.sessions[0].session_id : "";
      const targetSessionId = requested || detail.card.assignee_session_id || firstSessionId || null;
      const linked = Boolean(targetSessionId && (detail.card.assignee_session_id === targetSessionId
        || detail.sessions.some(session => session.session_id === targetSessionId)));
      if (!targetSessionId || !linked) throw new CardOperationError("메시지를 보낼 카드 연결 세션이 없습니다.", 422, "message_session_missing");
      if (!options.sendCardSessionMessage) throw new CardOperationError("카드 세션 메시지 전송이 구성되지 않았습니다.", 503, "message_delivery_unavailable");
      const result = await options.sendCardSessionMessage(request, targetSessionId,
        { text, ...(body.idempotencyKey ? { delivery_id: body.idempotencyKey } : {}),
          ...(attachments.length ? { attachments } : {}) });
      return result.status >= 200 && result.status < 300
        ? reply.code(result.status).send({ ok: true, sessionId: targetSessionId, delivery: result.body })
        : reply.code(result.status).send(result.body);
    } catch (error) { const failure = cardRouteErrorResponse(error); return reply.code(failure.status).send(failure.body); }
  });
  for (const [method, url, operation] of mutations) {
    app.route<{ Params: { id?: string; qid?: string; itemId?: string } }>({ method, url,
      ...(operation === "add_card_comment" ? { bodyLimit: MESSAGE_BODY_LIMIT } : {}), handler: async (request, reply) => {
      try {
        const confirm=operation === "confirm_card_item";
        const {input,clientMutationId}=readClientMutationId(request.body,request.headers["x-client-mutation-id"]);
        const parsedConfirm=confirm ? confirmBody.parse(input) : undefined;
        const body=confirm ? { ...parsedConfirm!,idempotencyKey:parsedConfirm!.idempotencyKey ?? randomUUID() } : input;
        const itemId=confirm ? confirmItemId.parse(request.params.itemId) : undefined;
        const uploadCommentAttachment: ((input: CardCommentAttachmentUploadInput) => Promise<CardCommentAttachmentUploadResult>) | undefined =
          options.uploadCardCommentAttachment === undefined
            ? undefined : input => options.uploadCardCommentAttachment!(request, input);
        const answer = operation === "answer_card_question" && request.params.id && request.params.qid
          ? await options.questionAccess?.(request, request.params.id, request.params.qid) : null;
        const result = await mutateCardRouteBody(options, operation, request.params.id,
          body, () => answer?.access ?? options.accessProvider.resolveAccess(request),
          () => answer?.email ? { actorKind: "user", actorUserId: answer.email, actorSessionId: answer.callerId ?? null,
              ...(request.oauthClient && { oauthClient: request.oauthClient }) }
            : cardActor(request, options, clientMutationId), request.params.qid, itemId,
          uploadCommentAttachment, true, answer ? "question-session" : undefined);
        return reply.code(result.status).send(echoClientMutationId(result.body, clientMutationId));
      } catch (error) {
        const failure = await cardMutationErrorResponse(options, () => options.accessProvider.resolveAccess(request), error);
        return reply.code(failure.status).send(failure.body);
      }
    } });
  }
}

function echoClientMutationId<T extends object>(body: T, clientMutationId: string | undefined) {
  return clientMutationId === undefined ? body : { ...body, clientMutationId };
}

async function cardActor(request: FastifyRequest, options: FolderRouteOptions, clientMutationId?: string) {
  const actor = await authenticatedCardActor(request, options);
  return clientMutationId === undefined ? actor : { ...actor, clientMutationId };
}

async function authenticatedCardActor(request: FastifyRequest, options: FolderRouteOptions) {
  const sessionId = request.headers["x-soulstream-agent-session-id"];
  if (typeof sessionId === "string" && sessionId) {
    const verification = verifyServiceBearerAuthorization(request.headers.authorization, {
      configuredToken: options.authBearerToken ?? "",
      environment: options.environment,
      nodeCredentials: options.nodeCredentials,
    });
    if (!verification.ok) throw Object.assign(new Error("Trusted service authorization required"), { statusCode: verification.statusCode });
    return { actorKind: "agent" as const, actorSessionId: sessionId };
  }
  return await dashboardFolderActor(request, options);
}
