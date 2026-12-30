import { isDirectPerson } from "../librarian/questions.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { CardVersionConflict } from "./control_plane/card_models.js";
import { inlineUploadId } from "../attachments/upload_identity.js";
import type {
  CardCommentAttachmentUploadInput,
  CardCommentAttachmentUploadResult,
  FolderRouteOptions,
} from "../folders/folder_routes.js";
import { folderPolicy, isBoardFolderAllowed, normalizeBoardAccess, type BoardAccess } from "../board/board_access.js";
import { filterFolders } from "../folders/folder_route_access.js";
import { serializeCardRow } from "../folders/folder_contracts.js";
import { describeFolderOperationError } from "../folders/folder_workspace_routes.js";
import { parseCardQuery } from "./completed_card_query.js";
import { projectCardSummaryRow } from "./card_summary_projection.js";
import { queryValue } from "../http/route_validation.js";
import { CardOperationError, executeCardOperation, serializeCardDetail, type CardOperation } from "./card_operations.js";
import type { CardControlPlaneService } from "./card_control_plane_service.js";
import type { CardAccessMeta } from "./control_plane/card_repository_read.js";
import type { FolderActorParams } from "./control_plane/card_types.js";

export type CardRouteBodyOptions = Pick<FolderRouteOptions, "cardServiceProvider" | "provider"> & {
  auditRefusal?: (operation: CardOperation, cardId: string | undefined, check: string) => void;
};
type ResolveAccess = () => BoardAccess | Promise<BoardAccess>;
type FolderAccess = Awaited<ReturnType<typeof loadFolderAccess>>;
type CardTarget = CardAccessMeta & { primarySession: () => Promise<{ session_id?: unknown; node_id?: unknown } | null> };
type BoundCommentAttachmentUpload = (
  input: CardCommentAttachmentUploadInput,
) => Promise<CardCommentAttachmentUploadResult>;

export const inlineAttachmentSchema = z
  .object({
    name: z.string().min(1),
    mime: z.string(),
    data_base64: z.string().min(1),
  })
  .strict();

export const sendCardMessageSchema = z
  .object({
    sessionId: z.string().min(1).nullable().optional(),
    text: z.string().optional().default(""),
    idempotencyKey: z.string().min(1).optional(),
    attachments: z.array(inlineAttachmentSchema).max(10).optional(),
  })
  .strict();

export class CardNotFoundError extends Error {
  readonly statusCode = 404;
  readonly body = { detail: { error: { code: "CARD_NOT_FOUND" } } };
}

export function readClientMutationId(input: unknown, header: unknown): { input: unknown; clientMutationId?: string } {
  const { clientMutationId, client_mutation_id, ...fields } = isRecord(input) ? input : {};
  const found = [header, clientMutationId, client_mutation_id]
    .find((value): value is string => typeof value === "string" && value.length > 0);
  return { input: isRecord(input) ? fields : input, ...(found === undefined ? {} : { clientMutationId: found }) };
}

export async function listCardRouteBody(options: CardRouteBodyOptions, input: unknown, resolveAccess: ResolveAccess) {
  const service = await options.cardServiceProvider!();
  const query = parseCardQuery(input);
  const serialize: typeof serializeCardRow = queryValue(input, "view") === "summary"
    ? row => projectCardSummaryRow(serializeCardRow(row)) : serializeCardRow;
  const [access, folders] = await Promise.all([resolveAccess(), options.provider.listFolders()]);
  const normalized = normalizeBoardAccess(access);
  const allowedFolderIds = normalized.restricted ? filterFolders(normalized, folders).map(folder => folder.id) : null;
  if (query.folderId !== undefined && !isBoardFolderAllowed(normalized, folders, query.folderId)) throw folderAccessDeniedError();
  if (query.status === "done") {
    const page = await service.listCompletedCards({ ...query, allowedFolderIds });
    return { cards: page.cards.map(serialize), nextCursor: page.nextCursor };
  }
  if (query.paged) {
    const page = await service.listPagedCards({ folderId: query.folderId, status: query.statuses ? undefined : query.status, statuses: query.statuses,
      includeClosed: query.includeClosed, allowedFolderIds, q: query.q, limit: query.limit, after: query.pagedAfter });
    return { cards: page.cards.map(serialize), nextCursor: page.nextCursor };
  }
  const cards = await service.listCards({ ...query, allowedFolderIds, order: "status_changed" });
  return { cards: (await service.projectCards(cards,allowedFolderIds)).map(serialize) };
}

export async function readCardRouteBody(options: CardRouteBodyOptions, cardId: string, resolveAccess: ResolveAccess, reports = false, actor?:FolderActorParams) {
  const folderAccess = await loadFolderAccess(options, resolveAccess);
  const service = await options.cardServiceProvider!();
  const allowed = allowedFolderIdsOf(folderAccess);
  const authorize = (folderId: string) => {
    assertCardFolder(folderAccess,folderId);
    return !reports && isDirectPerson(actor) && isBoardFolderAllowed(folderAccess.access,folderAccess.folders,folderId,"edit");
  };
  if (service.getCardForRoute) {
    const result = await service.getCardForRoute(cardId,allowed,reports ? undefined : actor,authorize);
    if (!result) throw new CardNotFoundError();
    return projectCardRouteBody(result.detail,reports,result.detachAgents,result.transitions);
  }
  const detail = await service.getCard(cardId,allowed);
  if (!detail) throw new CardNotFoundError();
  const detachAgents = authorize(detail.card.folder_id) ? await service.detachSummary?.(detail.card) ?? null : null;
  const transitions = !reports && actor && service.allowedTransitions ? await service.allowedTransitions(detail.card,actor) : undefined;
  return projectCardRouteBody(detail, reports, detachAgents, transitions);
}

export function projectCardRouteBody(
  detail: Parameters<typeof serializeCardDetail>[0], reports: boolean,
  detachAgents: Awaited<ReturnType<CardControlPlaneService["detachSummary"]>> | null,
  allowedTransitions?: Awaited<ReturnType<CardControlPlaneService["allowedTransitions"]>>,
) {
  if (reports) return { reports: detail.reports.map(serializeCardRow) };
  return { ...serializeCardDetail(detail), detachAgents,
    detachedSessions: detail.detachedSessions?.map(serializeCardRow) ?? [],
    ...(allowedTransitions === undefined ? {} : { allowedTransitions }) };
}

export async function mutateCardRouteBody(...args: Parameters<typeof applyCardRouteMutation>) {
  const [options, operation, cardId] = args;
  try {
    return await applyCardRouteMutation(...args);
  } catch (error) {
    const refusal = error as { statusCode?: number; code?: string; auditRecorded?: boolean } | null;
    if (refusal?.statusCode === 403 && options.auditRefusal) {
      options.auditRefusal(operation, cardId, refusal.code ?? "card_mutation_access");
      refusal.auditRecorded = true;
    }
    throw error;
  }
}

async function applyCardRouteMutation(options: CardRouteBodyOptions, operation: CardOperation,
  cardId: string | undefined, input: unknown, resolveAccess: ResolveAccess,
  resolveActor: () => FolderActorParams | Promise<FolderActorParams>, questionId?: string, itemIdPath?: string | number,
  uploadCommentAttachment?: BoundCommentAttachmentUpload, userFields = false, verifiedAnswer?: "question-session" | "report") {
  const service = await options.cardServiceProvider!();
  const body = z.record(z.string(), z.unknown()).parse(input);
  let loading: Promise<FolderAccess> | undefined;
  const folderAccess = () => loading ??= loadFolderAccess(options, resolveAccess);
  const assertBodyFolder = async () => {
    const folderId = z.string().min(1).parse(body.folderId);
    assertCardFolder(await folderAccess(), folderId,operation==="create_card" && !body.assignee ? "use":"edit");
  };
  let replyActor: FolderActorParams | undefined;
  let target: CardTarget | null = null;
  if (operation === "create_card") await assertBodyFolder();
  else {
    target = await readCardTarget(service, cardId!);
    if (!target) throw new CardNotFoundError();
    const scope = await folderAccess();
    const policy = folderPolicy(scope.access);
    const reportAnswer = verifiedAnswer === "report";
    const own = (operation === "answer_card_question" && verifiedAnswer === "question-session") ||
      (!!target.created_by_user_id && target.created_by_user_id === policy?.userId);
    if (scope.access.restricted && !own && policy && (operation==="answer_card_question" || operation==="add_card_comment")
        && await service.allowsLibrarianReply?.(target.id, target.folder_id, operation === "answer_card_question" ? policy.userId : null, operation==="answer_card_question" ? questionId ?? (typeof body.questionId==="string"?body.questionId:undefined) : undefined))
      replyActor = await resolveActor();
    const personReply = isDirectPerson(replyActor);
    if (operation==="answer_card_question" && scope.access.restricted && !own && !reportAnswer && !personReply) throw folderAccessDeniedError();
    if (reportAnswer && scope.access.restricted && !own && !policy) throw folderAccessDeniedError();
    const control = ["set_card_status","answer_card_question","add_card_comment","start_card_work"].includes(operation);
    assertCardFolder(scope,target.folder_id,operation==="move_card" || body.archived===true ? "manage" : (own && control) || personReply ? "use":"edit");
  }
  if (operation === "move_card") await assertBodyFolder();
  // Reuse the actor when the Librarian reply exception already required authentication.
  const resolvedActor = replyActor ?? await resolveActor();
  const actor = operation === "answer_card_question" && verifiedAnswer
    ? { ...resolvedActor, requireSteeringAttribution: true }
    : resolvedActor;
  if (operation === "start_card_work" && actor.actorKind !== "agent")
    throw Object.assign(new Error("Trusted assignee session required"), { statusCode: 403 });
  let operationBody = operation === "answer_card_question" || operation === "withdraw_card_question" ? { ...body, ...(questionId === undefined ? {} : { questionId }) }
    : operation === "confirm_card_item" ? { ...body, itemId: Number(itemIdPath) } : body;
  if (operation === "add_card_comment" && target !== null)
    operationBody = await commentOperationBody(operationBody, target, cardId!, uploadCommentAttachment);
  const scope = await folderAccess();
  const authorizeReviewSession = (owner:string, folder:string|null) => {
    if (scope.access.restricted && (owner !== folderPolicy(scope.access)?.userId ||
        !isBoardFolderAllowed(scope.access, scope.folders, folder, "use"))) throw folderAccessDeniedError();
  };
  const result = await executeCardOperation(service, operation, operationBody, cardId, actor, userFields, allowedFolderIdsOf(scope), authorizeReviewSession);
  return { status: operation === "create_card" || operation === "add_card_report" || operation === "add_card_comment" || operation === "ask_card_question" ? 201 : 200, body: result };
}

async function readCardTarget(service: CardControlPlaneService, cardId: string): Promise<CardTarget | null> {
  if (typeof service.getCardAccessMeta === "function") {
    const meta = await service.getCardAccessMeta(cardId);
    return meta && { ...meta, primarySession: () => service.getCardPrimarySession(cardId) };
  }
  const detail = await service.getCard(cardId);
  return detail && { ...detail.card, primarySession: async () => detail.sessions[0] ?? null };
}

// 커멘트에 실린 인라인 첨부를 업로드해 본문 마크다운 링크로 합친다. 링크는 카드 첨부
// 파이프라인이 해석하는 legacy 파일 URL이므로 resolveCardLegacySourceRefsTx가
// attachment_refs를 남기고 projectCardAttachmentRows가 카드 내용 URL로 투영한다.
async function commentOperationBody(
  body: Record<string, unknown>,
  target: CardTarget,
  cardId: string,
  upload: BoundCommentAttachmentUpload | undefined,
): Promise<Record<string, unknown>> {
  const { attachments: rawAttachments, ...rest } = body;
  const attachments = rawAttachments === undefined ? [] : z.array(inlineAttachmentSchema).max(10).parse(rawAttachments);
  const text = typeof rest.body === "string" ? rest.body.trim() : "";
  if (attachments.length === 0) {
    if (text === "") throw new CardOperationError("커멘트 내용을 입력하십시오.", 422, "comment_empty");
    return rest;
  }
  if (upload === undefined) throw new CardOperationError("카드 커멘트 첨부 업로드가 구성되지 않았습니다.", 503, "comment_upload_unavailable");
  const linked = target.assignee_session_id == null || target.node_id == null ? await target.primarySession() : null;
  const sessionId = target.assignee_session_id
    ?? (typeof linked?.session_id === "string" ? linked.session_id : null);
  const nodeId = target.node_id
    ?? (typeof linked?.node_id === "string" ? linked.node_id : null);
  const key = typeof rest.idempotencyKey === "string" && rest.idempotencyKey.trim() !== ""
    ? rest.idempotencyKey.trim() : randomUUID();
  const links: string[] = [];
  for (const [index, file] of attachments.entries()) {
    const uploadId = inlineUploadId(`${key}:comment:${index}:${file.name}`);
    const uploaded = await upload({ cardId, folderId: target.folder_id, nodeId, sessionId, file, uploadId });
    const safeName = (uploaded.name || `attachment-${index + 1}`).replace(/[[\]\r\n]/g, "_");
    links.push(uploaded.mime.toLowerCase().startsWith("image/")
      ? `![${safeName}](${uploaded.url})`
      : `[${safeName}](${uploaded.url})`);
  }
  return { ...rest, body: [text, ...links].filter(Boolean).join("\n\n") };
}

export function cardRouteErrorResponse(error: unknown) {
  if (error instanceof CardNotFoundError) return { status: error.statusCode, body: error.body };
  if((error as {code?:string})?.code==="CARD_RULE_DENIED")return {status:409,body:{detail:{error:{...error as Error,message:(error as Error).message}}}};
  const { status, ...detail } = describeFolderOperationError(error);
  return { status, body: { detail: { error: detail }, ...(detail.currentCard === undefined ? {} : { currentCard: detail.currentCard }) } };
}

export async function cardMutationErrorResponse(options: CardRouteBodyOptions, resolveAccess: ResolveAccess, error: unknown) {
  if (error instanceof CardVersionConflict && error.targetKind === "card") {
    const service = await options.cardServiceProvider!();
    error.currentCard = await service.getCardSummary(error.targetId, await cardAllowedFolderIds(options, resolveAccess)) ?? undefined;
  }
  return cardRouteErrorResponse(error);
}

export async function cardAllowedFolderIds(options: CardRouteBodyOptions, resolveAccess: ResolveAccess): Promise<readonly string[] | null> {
  return allowedFolderIdsOf(await loadFolderAccess(options, resolveAccess));
}
async function loadFolderAccess(options: CardRouteBodyOptions, resolveAccess: ResolveAccess) {
  const [access, folders] = await Promise.all([resolveAccess(), options.provider.listFolders()]);
  return { access: normalizeBoardAccess(access), folders };
}
function allowedFolderIdsOf({ access, folders }: FolderAccess): readonly string[] | null {
  return access.restricted ? filterFolders(access, folders).map(folder => folder.id) : null;
}
const folderAccessDeniedError = () => Object.assign(new Error("Folder access denied"), { statusCode: 403, code: "FOLDER_ACCESS_DENIED" });
export async function allowed(options: CardRouteBodyOptions, resolveAccess: ResolveAccess, folderId: string,action:"view"|"use"|"edit"|"manage"="view") {
  assertCardFolder(await loadFolderAccess(options, resolveAccess), folderId,action);
}
function assertCardFolder({ access, folders }: FolderAccess, folderId: string,action:"view"|"use"|"edit"|"manage"="view") {
  if (!isBoardFolderAllowed(access, folders, folderId,action)) throw folderAccessDeniedError();
  if (folderId === "claude" || folderId === "llm")
    throw Object.assign(new Error("System folders cannot own cards"), { statusCode: 403 });
}
