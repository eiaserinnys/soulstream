import { MCP_SEARCH_TIMEOUT_MS } from "../search/team_deadline.js";
import { randomUUID } from "node:crypto";
import type { CardAttachment } from "@soulstream/wire-schema/card-attachments";
import { STATUS_CODES } from "node:http";
import { CARD_ALWAYS_INCLUDED_SECTIONS, START_CARD_WORK_EXECUTION_REQUIRED, callWithReferenceTranslation, errorResultFromError, jsonResult, readOrchErrorEnvelopeText, type CallToolResult, type cardTools } from "@soulstream/mcp-contract";
import { allowed, readCardRouteBody, mutateCardRouteBody, cardRouteErrorResponse } from "../cards/card_route_body.js";
import type { DispatchWorkInput } from "../cards/card_work_dispatch_service.js";
import type { CardMcpGetInput, CardMcpListInput, CardMcpSearchInput } from "../cards/card_mcp_read.js";
import { MoveAccessLossError } from "../board/move_access_loss.js";
import { normalizeBoardAccess } from "../board/board_access.js";
import { filterFolders } from "../folders/folder_route_access.js";
import { serializeCardRow } from "../folders/folder_contracts.js";
import type { CardOperation } from "../cards/card_operations.js";
import type { FolderActorParams } from "../cards/control_plane/card_types.js";
import { cardMaintenanceHandlers, resolveDispatchReferences } from "./card_maintenance_handlers.js";
import type { McpCallContext, McpHostOptions } from "./types.js";

type Args = Record<string, unknown>;
type Options = McpHostOptions["cards"];
type Handler = (options: Pick<McpHostOptions, "cards">, args: Args, context: McpCallContext) => Promise<CallToolResult>;

export const cardHandlers = {
  ...cardMaintenanceHandlers,
  create_card: (o, a, c) => run(async () => {
    if (a.run === true && a.queue === true) throw new Error("run과 queue는 함께 쓸 수 없습니다");
    if (a.run === true && a.depends_on !== undefined) throw Object.assign(new Error("run과 depends_on은 함께 쓸 수 없습니다"), { statusCode: 422 });
    matchingHeader(a, c);
    const actor = agent(a, c, true);
    const assignee = !Object.hasOwn(a, "assignee") ? {} : { assignee: !a.assignee ? null : {
      kind: (a.assignee as Args).kind, agentId: (a.assignee as Args).agent_id,
      sessionId: (a.assignee as Args).session_id, userId: (a.assignee as Args).user_id,
    } };
    const created = await mutation(o.cards, "create_card", undefined, { folderId: a.folder_id, title: a.title, request: a.request, brief: a.brief, reviewSessionId: a.review_session_id,
      attachments: a.attachments, ...assignee, nodeId: a.node_id, modelPreset: a.model_preset, queue: a.queue, dependsOn: a.depends_on, closeWhen: a.close_when,
      idempotencyKey: a.idempotency_key ?? randomUUID() }, actor);
    if (a.run !== true) return compactMutation(created);
    const card = created.card as { id: string; status: string } | null;
    if (created.idempotent === true && card && card.status !== "todo" && card.status !== "queued") return compactMutation(created);
    const cardId = String(card?.id ?? (created.operation as Args).targetId);
    try {
      const execution = await runCard(o.cards, cardId, actor, c.signal);
      return compactExecution(execution, created.idempotent === true);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw Object.assign(new Error(`카드 ${cardId}는 드래프트로 만들어졌지만 실행하지 못했습니다: ${reason}. 설정을 확인한 뒤 run_card로 실행하세요.`),
        { statusCode: (error as { statusCode?: number })?.statusCode ?? 422, code: (error as { code?: string })?.code ?? "CARD_EXECUTION_ERROR" });
    }
  }),
  run_card: (o, a, c) => run(async () => {
    matchingHeader(a, c);
    return compactExecution(await runCard(o.cards, String(a.card_id), agent(a, c, true), c.signal));
  }),
  list_cards: (o, a) => run(() => request(async () => {
    const service = await o.cards.cardServiceProvider!();
    const input = listReadInput(a);
    if (input.query === undefined) {
      return service.mcpRead.listCards(input, await mcpAllowedFolderIds(o.cards));
    }
    const deadlineAt = Date.now() + MCP_SEARCH_TIMEOUT_MS;
    const allowedFolderIds = await service.mcpRead.allowedSearchFolders(await o.cards.resolveAccess!(), deadlineAt);
    return service.mcpRead.listCards(input, allowedFolderIds, { deadlineAt, matchMode: "indexed" });
  })),
  search_cards: (o, a) => run(() => request(async () => {
    const service = await o.cards.cardServiceProvider!();
    const deadlineAt = Date.now() + MCP_SEARCH_TIMEOUT_MS;
    const allowedFolderIds = await service.mcpRead.allowedSearchFolders(await o.cards.resolveAccess!(), deadlineAt);
    return service.mcpRead.searchCards(searchReadInput(a), allowedFolderIds, { deadlineAt, matchMode: "indexed" });
  })),
  get_card: (o, a, c) => run(() => request(async () => {
    const service = await o.cards.cardServiceProvider!();
    const allowedFolderIds = await mcpAllowedFolderIds(o.cards);
    let cardId = String(a.card_id);
    if (/^[1-9][0-9]{0,8}$/.test(cardId)) {
      const [resolved] = await service.resolveReferences([`#${cardId}`], folderId => allowedFolderIds === null || allowedFolderIds.includes(folderId));
      if (!resolved || "error" in resolved) throw Object.assign(new Error("Card not found"), { statusCode: 404, code: "CARD_NOT_FOUND" });
      cardId = resolved.id;
    } else if (/^[a-fA-F0-9]{8}$/.test(cardId)) {
      throw Object.assign(new Error("card_id는 전체 UUID나 카드 번호(#785)를 받습니다. 모르면 search_cards로 찾으세요."), { statusCode: 400 });
    }
    const { include, withEvidence } = splitItemsEvidence(a.include);
    const result = await service.mcpRead.getCard(cardId, getReadInput({ ...a, include }), allowedFolderIds, {actorKind:c.principal==="external"?"llm":"agent",actorSessionId:c.principal==="external"?null:c.callerSessionId??(typeof a.caller_session_id==="string"?a.caller_session_id:null)});
    return withEvidence ? result : summarizeItemsEvidence(result);
  })),
  update_card_brief: (o, a, c) => append(o.cards, "update_card_brief", a, c, { brief: a.brief, expectedVersion: a.expected_version }, true),
  add_card_report: (o, a, c) => append(o.cards, "add_card_report", a, c, { title: a.title, format: a.format, body: a.body }),
  add_card_comment: (o, a, c) => run(async () => {
    if (a.mode === "reply") matchingHeader(a, c);
    return compactComment(await appendMutation(o.cards, "add_card_comment", a, agent(a, c), { body: a.text, mode:a.mode,itemId:a.item_id,questionId:a.question_id }));
  }),
  dispatch_work: (o, a, c) => {
    requireInternal(c);
    matchingHeader(a, c);
    const hasCard = typeof a.card_id === "string";
    const hasTitle = typeof a.title === "string";
    if (hasCard && a.close_when !== undefined) return run(async () => { throw Object.assign(new Error("close_when은 새 카드 생성에만 지정할 수 있습니다."), {statusCode:400}); });
    if (a.replace_assignee === true && !hasCard) return run(async () => { throw Object.assign(new Error("replace_assignee=true에는 card_id가 필요합니다."), {statusCode:400}); });
    if (a.replace_assignee === true && a.folder_id !== undefined) return run(async () => { throw Object.assign(new Error("담당 교체에는 folder_id를 지정할 수 없습니다."), {statusCode:400}); });
    if (hasCard === hasTitle) return run(async () => { throw new Error("card_id 또는 title 중 하나만 지정해야 합니다."); });
    return callWithReferenceTranslation(a, refs => resolveDispatchReferences(o.cards, refs), translated =>
      run(async () => {
        if (!c.callerSessionId?.trim()) throw Object.assign(new Error("인증된 호출 세션이 필요합니다."), { statusCode: 403 });
        if (!o.cards.workDispatchServiceProvider) throw Object.assign(new Error("Work dispatch unavailable"), { statusCode: 503 });
        const actor = { actorKind: "agent" as const, actorSessionId: c.callerSessionId };
        const authorizeFolder = async (folderId: string, suppliedActor: import("../cards/card_work_dispatch_service.js").DispatchWorkActor) => {
          if (suppliedActor.actorKind !== "agent" || suppliedActor.actorSessionId !== c.callerSessionId)
            throw Object.assign(new Error("Authenticated dispatch actor mismatch"), { statusCode: 403 });
          await allowed(o.cards, o.cards.resolveAccess, folderId, "edit");
        };
        if (hasCard && a.replace_assignee !== true && ["folder_id", "agent_id", "model_preset", "node_id"].some(key => translated[key] !== undefined))
          throw new Error("folder_id, agent_id, model_preset, node_id는 새 카드 생성에만 지정할 수 있습니다.");
        const service = await o.cards.workDispatchServiceProvider(authorizeFolder);
        const attachments = Array.isArray(translated.attachments) ? { attachments: translated.attachments as CardAttachment[] } : {};
        const input: DispatchWorkInput = hasCard
          ? { kind: a.replace_assignee === true ? "replace" : "followup", cardId: String(translated.card_id), request: String(translated.request),
              ...(typeof translated.brief === "string" ? { brief: translated.brief } : {}),
              ...(a.replace_assignee === true && typeof translated.agent_id === "string" ? { agentId: translated.agent_id } : {}),
              ...(a.replace_assignee === true && typeof translated.model_preset === "string" ? { modelPreset: translated.model_preset } : {}),
              ...(a.replace_assignee === true && typeof translated.node_id === "string" ? { nodeId: translated.node_id } : {}),
              ...attachments,
              idempotencyKey: String(translated.idempotency_key) }
          : { kind: "create", title: String(translated.title), request: String(translated.request),
              ...(typeof translated.brief === "string" ? { brief: translated.brief } : {}),
              ...(typeof translated.folder_id === "string" ? { folderId: translated.folder_id } : {}),
              ...(typeof translated.agent_id === "string" ? { agentId: translated.agent_id } : {}),
              ...(typeof translated.model_preset === "string" ? { modelPreset: translated.model_preset } : {}),
              ...(typeof translated.node_id === "string" ? { nodeId: translated.node_id } : {}),
              ...(translated.close_when === "review" || translated.close_when === "machine" ? { closeWhen: translated.close_when } : {}),
              ...attachments,
              idempotencyKey: String(translated.idempotency_key) };
        const receipt = await service.accept(input, actor);
        void service.kick(receipt);
        return {
          accepted: true,
          idempotent: receipt.idempotent,
          card: receipt.card,
          ...(receipt.work.kind === "execution" ? { request_id: receipt.work.requestId } : { delivery_id: receipt.work.deliveryId }),
        };
      }));
  },
  set_card_status: (o, a, c) => run(async () => {
    matchingHeader(a, c);
    return compactMutation(await mutation(o.cards, "set_card_status", String(a.card_id), {
      status: a.status, expectedVersion: a.expected_version, idempotencyKey: a.idempotency_key, reason: a.reason,
      wakeAt: a.wake_at, waitingFor: a.waiting_for, verificationCondition: a.verification_condition, report: a.report, outcome: a.outcome,
    }, agent(a, c, true)));
  }),
  transfer_card_assignee: (o, a, c) => run(async () => {
    if (c.principal === "external") throw new Error("card mutation requires an agent session");
    if (!c.callerSessionId) throw new Error("authenticated request session header is required for card assignee handoff");
    matchingHeader(a, c);
    const actor = agent(a, c, true);
    if (actor.actorKind !== "agent" || actor.actorSessionId !== c.callerSessionId)
      throw new Error("card assignee handoff requires the authenticated agent session");
    return compactMutation(await mutation(o.cards, "update_card", String(a.card_id), {
      assignee: { kind: "session", sessionId: a.target_session_id },
      expectedVersion: a.expected_version, idempotencyKey: a.idempotency_key, reason: a.reason,
    }, actor));
  }),
  start_card_work: (o, a, c) => run(async () => {
    if (c.principal === "external") throw new Error("card mutation requires an agent session");
    matchingHeader(a, c);
    const actor = agent(a, c, true);
    if (!c.execution) throw new Error(START_CARD_WORK_EXECUTION_REQUIRED);
    return compactMutation(await mutation(o.cards, "start_card_work", String(a.card_id), {
      expectedVersion: a.expected_version, idempotencyKey: a.idempotency_key, reason: a.reason, execution: c.execution,
    }, actor));
  }),
  request_card_review: (o, a, c) => append(o.cards, "request_card_review", a, c, { ask:a.ask, reviewer:a.reviewer, report:a.report, outcome:a.outcome, expectedVersion:a.expected_version }),
  ask_card_question: (o, a, c) => append(o.cards, "ask_card_question", a, c, {
    text: a.text,
    ...(a.title !== undefined ? { title: a.title } : {}),
    ...(a.kind !== undefined ? { kind: a.kind } : {}),
    ...(a.options !== undefined ? { options: a.options } : {}),
    ...(a.attachments !== undefined ? { attachments: a.attachments } : {}),
    ...(a.question_id !== undefined ? { questionId: a.question_id } : {}),
  }, false, result => ({ ...compactMutation(result), guidance: a.question_id !== undefined
    ? "질문을 고쳤다. 이 턴을 끝내고 답을 기다린다. 고친 질문은 새 알림을 보내지 않는다."
    : "질문이 등록되었다. 이 턴을 끝내고 답을 기다린다." })),
  withdraw_card_question: (o,a,c) => internalAppend(o.cards,"withdraw_card_question",a,c,{questionId:a.question_id,reason:a.reason}),
  move_card: (o, a, c) => append(o.cards, "move_card", a, c, {
    folderId: a.folder_id, ...(a.after_card_id !== undefined ? { afterCardId: a.after_card_id } : {}),
    confirmAccessLoss: a.confirm_access_loss,
  }, true, result => ({ ...compactMutation(result), folderId: result.folderId })),
  set_card_items: (o,a,c) => internalAppend(o.cards,"set_card_items",a,c,{items:a.items},
    result => ({ ...compactMutation(result), items: compactItems(result) })),
  add_card_item: (o,a,c) => internalAppend(o.cards,"add_card_item",a,c,{title:a.title,fromCommentId:a.from_comment_id,check:a.check},
    result => ({ ...compactMutation(result), ...compactItemResult(result) })),
  report_card_item: (o,a,c) => internalAppend(o.cards,"report_card_item",a,c,{itemId:a.item_id,state:a.state,result:a.result,evidence:a.evidence,caveat:a.caveat,reopenReason:a.reopen_reason,check:a.check,verdict:a.verdict,noNewEvidenceReason:a.no_new_evidence_reason,expectedVersion:a.expected_version},
    result => ({ ...compactMutation(result), ...compactItemResult(result, a.item_id) })),
  update_card_now: (o,a,c) => internalAppend(o.cards,"update_card_now",a,c,{now:a.now,turn:a.turn,ask:a.ask,expectedVersion:a.expected_version}),
  set_card_links: (o,a,c) => internalAppend(o.cards,"set_card_links",a,c,{links:a.links}),
  set_card_depends_on: (o,a,c) => internalAppend(o.cards,"set_card_depends_on",a,c,{dependsOn:a.depends_on}),
  add_card_note: (o,a,c) => internalAppend(o.cards,"add_card_note",a,c,{text:a.text,expectedVersion:a.expected_version},compactNote),
  list_card_notes: (o,a,c) => run(async () => {
    requireInternal(c);
    matchingHeader(a,c);
    const actor=agent(a,c,true);
    const cardId=String(a.card_id);
    await read(o.cards,cardId);
    const service=await o.cards.cardServiceProvider!();
    const page=await service.listCardNotes({cardId,...actor,limit:a.limit as number|undefined,before:a.before as string|undefined});
    return {notes:page.notes.map(serializeCardRow),nextCursor:page.nextCursor};
  }),
} satisfies Record<keyof typeof cardTools, Handler>;

function matchingHeader(args: Args, context: McpCallContext) {
  if (context.principal !== "external" && context.callerSessionId && args.caller_session_id && String(args.caller_session_id).trim() !== context.callerSessionId)
    throw new Error("caller_session_id must match the authenticated request session header");
}
function agent(args: Args, context: McpCallContext, headerFirst = false) {
  if (context.principal === "external") return {
    actorKind: "llm" as const, actorSessionId: null, auditChannel: "mcp" as const, ownedAgent: context.ownedAgent,
    actorUserId: context.oauthPerson?.email, oauthClient: context.oauthPerson,
  };
  const explicit = typeof args.caller_session_id === "string" ? args.caller_session_id.trim() : "";
  const actorSessionId = headerFirst ? context.callerSessionId ?? (explicit || undefined) : explicit || context.callerSessionId;
  if (!actorSessionId) throw new Error("카드 변경에는 caller_session_id가 필요합니다. 현재 세션의 soulstream_session.agent_session_id 값을 넘기세요.");
  return { actorKind: "agent" as const, actorSessionId };
}
type MutationProjector = (result: Args) => Args;
function listReadInput(args: Args): CardMcpListInput {
  const input: CardMcpListInput = {};
  if (typeof args.folder_id === "string") input.folder_id = args.folder_id;
  if (typeof args.status === "string") input.status = args.status as NonNullable<CardMcpListInput["status"]>;
  if (typeof args.limit === "number") input.limit = args.limit;
  if (typeof args.cursor === "string") input.cursor = args.cursor;
  if (typeof args.all === "boolean") input.all = args.all;
  if (typeof args.query === "string") input.query = args.query;
  return input;
}
function searchReadInput(args: Args): CardMcpSearchInput {
  const input: CardMcpSearchInput = { query: String(args.query) };
  if (typeof args.folder_id === "string") input.folder_id = args.folder_id;
  if (typeof args.status === "string") input.status = args.status as NonNullable<CardMcpSearchInput["status"]>;
  if (typeof args.limit === "number") input.limit = args.limit;
  return input;
}
function splitItemsEvidence(include: unknown): { include: unknown; withEvidence: boolean } {
  if (!Array.isArray(include)) return { include, withEvidence: false };
  const handledHere: readonly unknown[] = ["items_evidence", ...CARD_ALWAYS_INCLUDED_SECTIONS];
  return { include: include.filter(kind => !handledHere.includes(kind)), withEvidence: include.includes("items_evidence") };
}
/** 기본 get_card 응답의 항목 증거는 type, label, attachment_id만 남긴다. */
function summarizeItemsEvidence<T extends Args>(result: T): T {
  const card = result.card as Args | undefined;
  if (!Array.isArray(card?.items)) return result;
  const items = (card.items as Args[]).map(item => !Array.isArray(item.evidence) ? item : { ...item,
    evidence: (item.evidence as Args[]).map(({ type, label, attachment_id }) =>
      attachment_id === undefined ? { type, label } : { type, label, attachment_id }) });
  return { ...result, card: { ...card, items } };
}
function getReadInput(args: Args): CardMcpGetInput {
  const input: CardMcpGetInput = {};
  if (Array.isArray(args.include)) input.include = args.include as NonNullable<CardMcpGetInput["include"]>;
  if (typeof args.limit === "number") input.limit = args.limit;
  if (typeof args.text_limit === "number") input.text_limit = args.text_limit;
  if (args.cursors !== null && typeof args.cursors === "object" && !Array.isArray(args.cursors))
    input.cursors = args.cursors as NonNullable<CardMcpGetInput["cursors"]>;
  if (typeof args.since === "string") input.since = args.since;
  return input;
}
async function mcpAllowedFolderIds(options: Options): Promise<readonly string[] | null> {
  const [access, folders] = await Promise.all([options.resolveAccess!(), options.provider.listFolders()]);
  const normalized = normalizeBoardAccess(access);
  return normalized.restricted ? filterFolders(normalized, folders).map(folder => folder.id) : null;
}
async function append(options: Options, operation: CardOperation, args: Args, context: McpCallContext, body: Args,
  cas = false, project: MutationProjector = compactMutation) {
  return run(async () => project(await appendMutation(options, operation, args, agent(args, context), body, cas)));
}
async function internalAppend(options:Options,operation:CardOperation,args:Args,context:McpCallContext,body:Args,
  project: MutationProjector = compactMutation) {
  return run(async()=>{
    requireInternal(context);
    matchingHeader(args,context);
    return project(await appendMutation(options,operation,args,agent(args,context,true),body));
  });
}
function requireInternal(context:McpCallContext) {
  if(context.principal==="external") throw Object.assign(new Error("card mutation requires an agent session"),{statusCode:403});
}
async function appendMutation(options: Options, operation: CardOperation, args: Args, actor: ReturnType<typeof agent>, body: Args, cas = false) {
  const expected = cas && body.expectedVersion === undefined ? { expectedVersion: ((await read(options, String(args.card_id))) as { card: { version: number } }).card.version } : {};
  return mutation(options, operation, String(args.card_id), { ...body, ...expected, idempotencyKey: randomUUID() }, actor);
}
async function mutation(options: Options, operation: CardOperation, cardId: string | undefined, body: Args, actor: ReturnType<typeof agent>) {
  return request(async () => (await mutateCardRouteBody(options, operation, cardId,
    JSON.parse(JSON.stringify(body)), options.resolveAccess, () => actor)).body);
}
async function read(options: Options, cardId: string) {
  return request(() => readCardRouteBody(options, cardId, options.resolveAccess));
}
async function runCard(options: Options, cardId: string, actor: FolderActorParams, signal?: AbortSignal) {
  const before = await read(options, cardId) as { card: { version: number } };
  let result = await request(async () => {
    if (!options.cardExecutionServiceProvider) throw Object.assign(new Error("Card execution unavailable"), { statusCode: 503 });
    const executor = await options.cardExecutionServiceProvider();
    return executor.execute({ ...actor, cardId, expectedVersion: before.card.version, idempotencyKey: randomUUID() });
  }) as { card: Record<string, unknown>; execution: { requestId: string; sessionId: string; state: string } };
  const intervalMs = options.runConfirm?.intervalMs ?? 1000;
  const deadline = Date.now() + (options.runConfirm?.timeoutMs ?? 30000);
  while (result.execution.state === "pending" && !signal?.aborted) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await wait(Math.min(intervalMs, remainingMs), signal);
    if (signal?.aborted || Date.now() >= deadline) break;
    result = await request(async () => {
      const executor = await options.cardExecutionServiceProvider!();
      return executor.observe(cardId, result.execution.requestId, actor);
    }) as typeof result;
  }
  const allowedFolderIds = await mcpAllowedFolderIds(options);
  const card = allowedFolderIds === null ? result.card :
    (await (await options.cardServiceProvider!()).projectCards([result.card as never],allowedFolderIds))[0]!;
  return { card: serializeCardRow(card), execution: result.execution,
    ...(result.execution.state === "pending" ? { guidance: "실행 시작 확인이 아직이다. 잠시 뒤 같은 카드로 run_card를 다시 부르면 결과를 확인한다." } : {}) };
}
function compactCard(card: Args) {
  return { id: card.id, number: card.number, version: card.version, status: card.status,
    ...(card.reviewSessionId ? { reviewSessionId: card.reviewSessionId } : {}),
    ...(card.dependsOn !== undefined ? { dependsOn: card.dependsOn } : {}) };
}
function compactMutation(result: Args) {
  const card = result.card as Args | null;
  return {
    card: card ? compactCard(card) : { id: (result.operation as Args).targetId },
    ...(result.idempotent === true ? { idempotent: true } : {}),
  };
}
function compactExecution(result: Args, idempotent = false) {
  return {
    card: compactCard(result.card as Args),
    execution: result.execution,
    ...(idempotent ? { idempotent: true } : {}),
    ...(result.guidance !== undefined ? { guidance: result.guidance } : {}),
  };
}
function compactItem(item: Args) {
  return { id: item.id, title: item.title, state: item.state };
}
function compactItems(result: Args) {
  const card = result.card as Args | null;
  return Array.isArray(card?.items) ? (card.items as Args[]).map(compactItem) : [];
}
function compactItemResult(result: Args, itemId?: unknown) {
  const items = compactItems(result);
  const item = itemId === undefined
    ? items.reduce<Args | undefined>((latest, candidate) => !latest || Number(candidate.id) > Number(latest.id) ? candidate : latest, undefined)
    : items.find(candidate => candidate.id === itemId);
  return item ? { item } : {};
}
function compactNote(note: Args) {
  return { id: note.id, createdAt: note.createdAt };
}
function compactComment(comment: Args) {
  return {
    id: comment.id, kind: comment.kind, authorKind: comment.authorKind, createdAt: comment.createdAt,
    ...(comment.itemId != null ? { itemId: comment.itemId } : {}),
  };
}
function wait(milliseconds: number, signal?: AbortSignal) {
  return new Promise<void>(resolve => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", finish); resolve(); };
    timer = setTimeout(finish, milliseconds);
    signal?.addEventListener("abort", finish, { once: true });
  });
}
async function request(fn: () => Promise<unknown>): Promise<Record<string, unknown>> {
  try { return JSON.parse(JSON.stringify(await fn())) as Record<string, unknown>; }
  catch (error) {
    if(error instanceof MoveAccessLossError || (error as {code?:string})?.code==="CARD_RULE_DENIED")throw error;
    const response = cardRouteErrorResponse(error);
    const failure = readOrchErrorEnvelopeText({ status: response.status, statusText: STATUS_CODES[response.status] ?? "" }, JSON.stringify(response.body));
    throw Object.assign(new Error(failure.message), { statusCode: response.status, code: failure.code });
  }
}
async function run(fn: () => Promise<unknown>) {
  try { return jsonResult(await fn()); }
  catch (error) {
    if((error as {code?:string})?.code==="CARD_RULE_DENIED")return {...jsonResult(error),isError:true};
    return errorResultFromError(error);
  }
}
