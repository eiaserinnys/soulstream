import {answerTeam,reserveTeam,type Team,type TeamDeps} from "../librarian/team.js";
import {answerOffer,reserveOffer,type Offer} from "../librarian/offer.js";
import { detachAgents, detachSummary, type StopAgent } from "./detach_agents.js";
import { requireAttached } from "./detached_session.js";
import { answerSuggestion, suggestionQuestion, type SuggestionAtom } from "../librarian/suggestion_answer.js";
import { isDirectPerson, linkQuestion, linkSuggestion, writeAtomRefs, reserveQuestion, type Question as LibrarianQuestion, type Suggestion } from "../librarian/questions.js";
import { AnswerRefusal, storeAssistantDraft, personalAnswer, type PersonalDecision, type PersonalQuestion, type PersonalRequest } from "./personal_answer.js";
import { recordChange, recordRefusal } from "../audit/audit_writer.js";
import { confirmMoveAccessLoss } from "../board/move_access_loss.js";
import {recordReopen,lockTransitionCard,entered,projectTransitions,readPolicy,type Presets} from "./card_policy.js";
import { CARD_EXECUTION_START_TIMEOUT_MS, readCardExecutionRegistration, type CardExecutionRequest } from "./card_execution_service.js";
import { readCardReminderFacts } from "./card_status_reminder_repository.js";
import { hasLiveWork, isRunningStatus } from "./card_status_reminder.js";
import {readFolderPolicy} from "../board/folder_policy.js";
import { cardNowHistoryPage } from "./card_now_history.js";
import { readRemainingCardDecision } from './card_remaining_evidence_reader.js';
import type { CardCommand } from './state/card_decision_facts.js';
import { cardServerEvidenceReader } from './card_server_evidence_reader.js';
import type { ServerCardCommand } from './state/card_server_command.js';
import { filterCardDecision, decideCardTransition } from './state/card_decision.js';
import { decodeCardDecision, type DecodedCardWrite } from './state/card_decision_decoder.js';
import { CARD_FAILURES, formatCardDecisionFailure } from './state/card_decision_errors.js';
import { humanCardEvidence } from './state/card_human_evidence.js';
import { assertCardCommandEntrance } from './state/card_command_entrance.js';
import type { CardBindingValues } from './state/card_write_intent.js';
import { patchCardContentTx, patchDecidedCardTx, type CardContentWrite } from "./control_plane/card_patch.js";
import { isConnectedMessaging } from "../settings/messaging_policy.js";
import type { SqlClient as DeliverySqlClient } from "../control_plane/control_plane_types.js";
import { SessionDeliveryLookupRepository } from "../control_plane/repositories/session_delivery_lookup_repository.js";
import { PersistentReportService, type PublishPersistentReports } from "../session/persistent_report_service.js";
import { isEligibleBoardSessionForFolder, readCardBoardSessions } from "../session/card_board_connections.js";
import { effectiveSessionPerson } from "../session/effective_session_person.js";
import type { AppendReportTimeline } from "../session/report_timeline_publisher.js";
import type { CardAttachment } from "@soulstream/wire-schema/card-attachments";
import type { CardNowSystem } from "@soulstream/wire-schema/card-now";
import type { CardColor } from "@soulstream/wire-schema/card-colors";
import type { AttachmentRef } from "@soulstream/wire-schema/attachments";
import { attachmentRefIds, attachmentRefsOf, collectCardAttachmentRefs, collectCardItemAttachmentRefs, validateCardSourceRefsTx } from "./card_attachment_refs.js";
import { requireCardAttachmentReuse, requireCardAttachmentTx } from "./card_attachment_policy.js";
import { isRasterPreviewMimeType } from "../attachments/attachment_read_http.js";
import { normalizeAttachmentLegacyPath, attachmentScopeFromRegistrationScope } from "../attachments/attachment_read_service.js";
import { createCardAttachmentPreparer, type CardAttachmentReusableAsset, type CardAttachmentSourceStoreDeps } from "../attachments/card_attachment_source_import.js";
import { mergeCardSourceAttachmentRefs, resolveCardLegacySourceRefsTx, type CardLegacyLocation } from "./card_attachment_legacy_refs.js";
import { applyCardMoveTx } from "./control_plane/card_move.js";
import { findDirectInputCardId, readAssignedCardContext } from "./assigned_card_context.js";
import { readSupervisedCardContext } from "./supervised_card_context.js";
import {
  parseCardReference,
  cardQuestionInputIssues,
  cardQuestionTitleSchema,
  type CardReferenceLookupResult,
  type CardCheck,
  type CardCloseWhen,
  type CardVerdict,
  type FolderStatus,
  type SupervisedCardSnapshot,
  type CardVerificationCondition,
} from "@soulstream/mcp-contract";
import { cardQuestionOptionLabels, type CardQuestionAttachmentInput, type CardQuestionKind, type CardQuestionOption } from "@soulstream/wire-schema/card-questions";
import { resolveCardQuestionAnswer, type CardQuestionAnswerInput } from "./card_question_rules.js";
import { numberedSessions, findCardsByNumber, readCardChildOrdinals, readSessionReferences } from "./card_reference_repository.js";
import type { CardWorkExecution } from "./card_work_lifecycle.js";
import { CardMcpReadService } from "./card_mcp_read.js";
import { readCardSessionMessages, type CardSessionMessagesQuery } from "./card_session_messages.js";
import { readCardProgress } from "./card_progress_repository.js";
import { randomUUID } from "node:crypto";
import { cardPositionTx } from "./card_position.js";
import { CardRepository } from "./control_plane/card_repository.js";
import { readCardLinks, replaceCardLinks, type CardLinkInput, type CardLinkQueueTarget } from "./card_links.js";
import { registerCardCreatedNoticeTx, registerCardNoticesTx, type RegisteredCardNotice } from "./card_notice_registration.js";
import { CardMaintenanceService, type BulkSetCardStatusInput, type CardMaintenanceChange, type MergeCardsInput, type MergeCardsResult, type UpdateUnstartedFields, type UpdateUnstartedResult, type AuthorizeFolder } from "./card_maintenance_service.js";
import { dependentCards, readCardDependencies, replaceCardDependencies } from "./card_dependencies.js";
import type {
  CardRow,
  CardMutationResult,
  FolderOperationRow,
  SqlClient,
  RepositorySql,
  FolderActorParams,
  FolderDbPort,
  FolderBroadcasterPort,
} from "./control_plane/card_types.js";
import type { CardStatus } from "@soulstream/wire-schema";
import { CardMutationCore, type FolderMutateParams } from "./control_plane/card_mutation_core.js";
import { CardVersionConflict, assigneeToFields, runCardMutation, type CardActorParams, type CardAssigneeInput } from "./control_plane/card_models.js";
import { projectCardSummaryRow } from "./card_summary_projection.js";
import { serializeCardRow } from "../folders/folder_contracts.js";
import {
  addCardItem as addItemRule,
  codePointLength,
  confirmCardItem as confirmItemRule,
  assignmentChangedCardNow,
  makeCardNow,
  openCardItemFix,
  questionCardNow,
  reportCardItem as reportItemRule,
  assertShortCardText,
  checkCardReviewAsk,
  reviewCardNowFromCheckedAsk,
  setCardItems as setItemsRule,
  type CardItemEvidence,
  type CardItemState,
  type CardNowTurn,
  type ReportCardItemInput,
} from "./card_item_rules.js";
import { normalizeCardQuestionText, normalizeCardVisibleText } from "./card_visible_text.js";
import { assertFollowupReported } from "./card_followup_gate.js";
import { hasQuestionThreadUserInputAfterLastReplyTx, hasUserInputAfterLastReplyTx, readCardItemSourceTx, readLastUserInstructionTx } from "./control_plane/card_item_store.js";
import { parseVerificationWakeAt, verificationWaitNow } from "./card_verification_wait.js";
import { claimableCardSessions, assertSingleCardAssignee, translateAssigneeConflict, invalidCard } from "./card_assignee.js";

import type { CreateLinkedCardInput } from "../automation/actions/create_linked_card.js";
import type { AutomationContext, Sql as AutomationSql } from "../automation/types.js";
import { resolveSessionTurnAutomationContext } from "../automation/turn_context.js";
import { emitCardStatusAutomationTx, readAutomationContext, type WorkFailure } from "../automation/work_failure.js";
export class StaleCardExecutionAttemptError extends Error {
  readonly statusCode = 409;
  constructor(){super("Stale execution attempt");}
}
export type CardMutationParams = CardActorParams & { ruleDepth?:1; cardId: string; expectedVersion?: number; idempotencyKey?: string | null; reason?: string | null; workFailure?: WorkFailure | null };
class CardNowUnchanged extends Error {
  constructor(readonly folderId:string) { super(); }
}
export type CardMutationChange = {result:CardMutationResult;previousStatus?:CardStatus;previousTurn?:CardNowTurn;previousAssigneeSessionId?:string | null;committedCard?:CardRow;deliveries?:readonly RegisteredCardNotice[]};
type CreateCardParams = CardActorParams & {
  reviewSessionId?: string;
  authorizeReviewSession?: (owner:string,folder:string|null)=>void;
  folderId: string; title: string; request: string; attachments?: CardAttachment[]; queue?: boolean; assignee?: CardAssigneeInput | null;
  nodeId?: string | null; modelPreset?: string | null; idempotencyKey?: string | null; brief?: string;
  dependsOn?: string[];
  closeWhen?: CardCloseWhen;
  allowedFolderIds?: readonly string[] | null;
  createdByUserId?: string | null;
  automationContext?: AutomationContext | null;
};
type AddCommentParams = CardMutationParams & { body:string; kind?:"comment" | "spoken"; mode?:"spoken" | "reply"; itemId?:number; questionId?:string; alreadyDelivered?:boolean };
/** Path attachments already turned into R2 assets before the card transaction ran. */
export type PreparedCardAttachments = { refs: AttachmentRef[]; skip: CardLegacyLocation[] };
type CardCommentRow = NonNullable<Awaited<ReturnType<CardRepository["getComment"]>>>;
export type CardReportSyncParams = {
  previousStatus: CardStatus | null | undefined;
  committedCard: CardRow | undefined;
  questionChanged: boolean;
  cardChanged?: boolean;
  previousCard?: Pick<CardRow,"now"|"title"|"archived"|"number">;
};
const shortTitle = (title: string) => [...title].slice(0, 60).join("");
export class CardControlPlaneService {
  private readonly repo: CardRepository;
  private readonly core: CardMutationCore;
  private readonly reports?: PersistentReportService;
  private readonly maintenance: CardMaintenanceService;
  readonly mcpRead: CardMcpReadService;
  constructor(private readonly repoSql: SqlClient, db: FolderDbPort, private readonly broadcaster?: FolderBroadcasterPort,
    private readonly onMutation?: (change:CardMutationChange)=>void,
    onReportsChanged?: PublishPersistentReports,
    private readonly warn: (message: string) => void = console.warn,
    corsAllowedOrigins: readonly string[] = [],
    private readonly onQuestionAsked?: (input:{cardId:string;questionId:string;actorUserId?:string})=>void | Promise<void>,
    appendTimeline?: AppendReportTimeline,
    private readonly attachmentPreparation?: CardAttachmentSourceStoreDeps,
    private readonly control?: { stopAgent?:StopAgent; suggestionAtom?: SuggestionAtom; teamDeps?: () => TeamDeps; checkAnswerTurn?: (session:string,receiver:string)=>Promise<void>; validateReviewer?:import("./card_policy.js").ValidateReviewer; presets?:Presets; systemTimezone?: () => string; requireProfile?: (actor: FolderActorParams, agentId: string, tx: RepositorySql) => Promise<void> }) {
    this.repo=new CardRepository(repoSql, corsAllowedOrigins);
    this.core=new CardMutationCore(db,this.repo,broadcaster);
    this.reports=onReportsChanged ? new PersistentReportService(repoSql,onReportsChanged,appendTimeline) : undefined;
    this.mcpRead=new CardMcpReadService(repoSql, corsAllowedOrigins,control?.presets);
    this.maintenance=new CardMaintenanceService({
      sql:repoSql,repo:this.repo,core:this.core,
      patchDecisionTx:(sql,card,writes,actor,eventId)=>this.patchDecisionWrites(sql,card,writes,actor,eventId),
      policyDecision:(sql,card,command,params,base)=>this.policyDecision(sql,card,command,params,base),
      enteredTx:(sql,card,from,params)=>this.enteredTx(sql,card,from,params),
      statusTx:(sql,card,eventId,params,payload)=>this.applyStatusTx(sql,card,eventId,params,payload),
      afterCommit:(changes,dependencyCards)=>this.afterCommitMaintenance(changes,dependencyCards),
    });
  }
  allowedTransitions(card:CardRow,actor:FolderActorParams) { return projectTransitions(this.repoSql,card,actor,this.control?.presets); }
  getAssignedCardContext(sessionId: string, visible?: readonly string[]) { return readAssignedCardContext(this.repoSql, sessionId, visible); }
  getDirectInputCardId(sessionId: string) { return findDirectInputCardId(this.repoSql,sessionId); }
  getSupervisedCardContext(params: { sessionId: string; folderIds: string[] | null; cardLimit: number; questionLimit: number }): Promise<SupervisedCardSnapshot> {
    return readSupervisedCardContext(this.repoSql, params);
  }
  getCardChildOrdinals(cardId: string) { return readCardChildOrdinals(this.repoSql, cardId); }
  getSessionReferences(sessionIds: string[]) { return readSessionReferences(this.repoSql, sessionIds); }
  /** Resolves `#412` and `#412.s2` to full IDs. A card the caller may not see answers like a number nobody was given. */
  async resolveReferences(refs: string[], allowFolder: (folderId: string) => boolean = () => true): Promise<CardReferenceLookupResult[]> {
    const parsed = refs.map(ref => ({ ref, reference: parseCardReference(ref) }));
    const numbers = new Set(parsed.flatMap(({ reference }) => reference ? [reference.cardNumber] : []));
    const cards = new Map((await findCardsByNumber(this.repoSql, [...numbers])).map(card => [card.number, card]));
    const visible = parsed.map(({ reference }) => {
      if (!reference || (reference.kind !== "session" && reference.kind !== "card")) return;
      const card = cards.get(reference.cardNumber);
      return card && allowFolder(card.folder_id) ? card : undefined;
    });
    const ids = visible.flatMap((card, i) => card && parsed[i]?.reference?.kind === "session" ? [card.id] : []);
    const rows = await numberedSessions(this.repoSql, [...new Set(ids)]);
    const sessions = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = sessions.get(row.card_id) ?? [];
      group[row.ordinal - 1] = row;
      sessions.set(row.card_id, group);
    }
    return parsed.map(({ ref, reference }, i): CardReferenceLookupResult => {
      if (!reference || (reference.kind !== "card" && reference.kind !== "session"))
        return { ref, error: `카드 번호(#412)와 카드에 붙은 세션 번호(#412.s2)만 풀 수 있습니다: ${ref}` };
      const card = visible[i];
      if (!card) return { ref, error: `#${reference.cardNumber} 번호의 카드가 없습니다.` };
      if (reference.kind === "card") return { ref, kind: "card", id: card.id, title: shortTitle(card.title) };
      const group = sessions.get(card.id) ?? [];
      const session = group[reference.ordinal! - 1], total = group.length;
      return session
        ? { ref, kind: "session", id: session.session_id, title: session.display_name ? shortTitle(session.display_name) : "이름 없음" }
        : { ref, error: `카드 #${card.number}에 붙은 세션은 ${total}개입니다. ${ref}는 없습니다.` };
    });
  }
  getFolder(folderId: string, includeCompleted = true, allowedFolderIds: readonly string[] | null = null) { return this.repo.getSnapshot(folderId, includeCompleted, allowedFolderIds); }
  getFolderRow(folderId: string) { return this.repo.getFolder(folderId); }
  listFolders(params: Parameters<CardRepository["listFolders"]>[0]) { return this.repo.listFolders(params); }
  listOperations(folderId: string,limit?: number,offset?: number) { return this.repo.listOperations(folderId,limit,offset); }
  listCards(params: Parameters<CardRepository["listCards"]>[0]={}) { return this.repo.listCards(params); }
  listCompletedCards(params: Parameters<CardRepository["listCompletedCards"]>[0]) { return this.repo.listCompletedCards(params); }
  listPagedCards(params: Parameters<CardRepository["listPagedCards"]>[0]) { return this.repo.listPagedCards(params); }
  projectCards(cards: readonly CardRow[], allowedFolderIds: readonly string[] | null = null) { return this.repo.projectCards(cards, allowedFolderIds); }
  async detachAgents(id:string,folderId:string,actor:FolderActorParams,allowedFolderIds:readonly string[] | null=null) {
    const result=await detachAgents(this.repoSql,id,folderId,actor,this.closeOpenQuestionsTx.bind(this),this.control?.stopAgent);
    const {previousStatus,questionChanged,...summary}=result;
    const committedCard=(await this.repo.getCard(id)) ?? undefined;
    await this.broadcaster?.emitCardUpdated?.(id,folderId);
    await this.syncReportsAfterCommit(id,{previousStatus,committedCard,questionChanged,cardChanged:true});
    return {...summary,card:(await this.getCard(id,allowedFolderIds))!.card};
  }
  async detachedSessions(card:CardRow) {
    const detachedSessions=await this.repoSql<Record<string,unknown>[]>
      `SELECT s.session_id,s.card_id,s.display_name,s.node_id,s.agent_id,s.status,s.created_at,s.caller_session_id,s.updated_at
        FROM sessions s JOIN card_detached_sessions d ON d.session_id=s.session_id WHERE d.card_id=${card.id}
        ORDER BY d.detached_at,s.session_id`;
    return detachedSessions;
  }
  detachSummary(card:CardRow) { return detachSummary(this.repoSql,card); }
  async getCard(cardId: string, allowedFolderIds: readonly string[] | null = null) {
    const card=await this.repo.getCard(cardId);
    if (!card) return null;
    const [reports,questions,comments,sessions,descendantSessions,notes,nowHistory,statusHistory]=await Promise.all([
      this.repo.listReports(cardId),this.repo.listQuestions(cardId),this.repo.listComments(cardId),this.repo.listSessions(cardId),
      this.repo.listDescendantSessions(cardId),
      this.repo.listAllCardNotes(cardId),this.repo.listCardNowHistory(cardId),
      this.repo.listCardStatusHistory(cardId),
    ]);
    return { detachedSessions:await this.detachedSessions(card),card:Object.assign((await this.repo.projectCards([card],allowedFolderIds))[0]!,{
      links:await readCardLinks(this.repoSql,cardId,allowedFolderIds) }),reports,questions,comments,sessions,descendantSessions,notes,nowHistory:nowHistory.items,statusHistory,nowHistoryTotal:nowHistory.total,nowHistoryCursor:nowHistory.cursor };
  }
  getCardNowHistoryPage(cardId: string, cursor: string, limit: number) { return cardNowHistoryPage(this.repoSql,cardId,cursor,limit); }
  getCardAccessMeta(cardId: string) { return this.repo.getCardAccessMeta(cardId); }
  async getCardSummary(cardId: string, allowedFolderIds: readonly string[] | null = null) {
    const card=await this.repo.getCard(cardId);
    if (!card || (allowedFolderIds !== null && !allowedFolderIds.includes(card.folder_id))) return null;
    return projectCardSummaryRow(serializeCardRow((await this.repo.projectCards([card],allowedFolderIds))[0]!));
  }
  getCardPrimarySession(cardId: string) { return this.repo.getCardPrimarySession(cardId); }
  async getCardSessionMessages(cardId: string, query?: CardSessionMessagesQuery) {
    const detail=await this.getCard(cardId);
    return detail ? await readCardSessionMessages(this.repoSql, detail, query) : null;
  }
  getCardProgress(cardId: string) { return readCardProgress(this.repoSql, cardId); }
  listReports(cardId: string) { return this.repo.listReports(cardId); }
  async listCardNotes(params:CardMutationParams & {limit?:number;before?:string}) {
    const card=await this.repo.getCard(params.cardId);
    if (!card) throw Object.assign(new Error("Card not found"),{statusCode:404});
    const limit=params.limit ?? 20;
    if (!Number.isInteger(limit) || limit<1 || limit>100) throw invalid("limit은 1에서 100 사이여야 합니다");
    return this.repo.listCardNotes(params.cardId,limit,params.before);
  }
  setFolderStatus(params: FolderActorParams & { folderId: string; expectedVersion: number; status: FolderStatus; reason?: string | null; idempotencyKey?: string | null }) {
    return this.core.setFolderStatus(params);
  }
  async allowsLibrarianReply(cardId:string,folderId:string,homeOwnerId:string|null,questionId?:string) {
    const [row]=await this.repoSql`SELECT 1 FROM cards c JOIN folders f ON f.id=c.folder_id
      WHERE c.id=${cardId} AND f.id=${folderId} AND (f.kind='knowledge' OR (f.kind='home' AND f.home_user_id=${homeOwnerId}))
        AND ((c.external_refs @> '[{"system":"atom","kind":"team"}]' AND EXISTS(
          SELECT 1 FROM card_questions q JOIN folder_operations a ON a.target_kind='card' AND a.target_id=q.card_id AND a.actor_kind='system'
          AND a.operation_type='ask_card_question' AND a.idempotency_key='ask-preview:'||q.id AND a.payload_json->>'text'=q.text
          JOIN folder_operations op ON op.target_kind='card' AND op.target_id=q.card_id AND op.operation_type='create_card' AND op.actor_kind='system'
          WHERE op.payload_json->'team'->>'folder'=f.id AND op.payload_json->'team'->>'privateId' IS NOT NULL
          AND q.card_id=c.id AND q.id=${questionId??null} AND q.revision=1 AND q.revised_at IS NULL AND q.session_id IS NULL))
          OR c.external_refs @> '[{"system":"atom","kind":"question"}]' OR c.external_refs @> '[{"system":"atom","kind":"suggestion"}]')`;
    return !!row;
  }
  createSuggestion(folderId:string,email:string,title:string,request:string,brief:string,suggestion:Suggestion,idempotencyKey?:string) {
    return this.createWithQuestion({actorKind:"system",actorUserId:email,actorSessionId:null,folderId,omitAuditTitle:true,title,request,brief,idempotencyKey},suggestion);
  }
  createLibrarianQuestion(folderId:string, question:LibrarianQuestion) {
    return this.createWithQuestion({actorKind:"system",actorSessionId:null,folderId,omitAuditTitle:true,
      title:question.first.title,request:question.first.text},question);
  }
  async settleLibrarianQuestion(cardId:string,note:string) {
    // A reopened card has a new version. Replaying its original settlement
    // would report success without changing the reopened card.
    const [row]=await this.repoSql<{version:number}[]>`SELECT version FROM cards WHERE id=${cardId}
      AND external_refs @> '[{"system":"atom","kind":"question"}]'
      AND ((NOT archived AND status NOT IN ('done','cancelled')) OR EXISTS (
        SELECT 1 FROM card_questions WHERE card_id=${cardId} AND session_id IS NULL
          AND answer IS NULL AND withdrawn_at IS NULL))`;
    if (!row) return;
    const actor={actorKind:"system" as const,actorSessionId:null,cardId,
      omitAuditTitle:true,idempotencyKey:"librarian-settle:"+cardId+":"+row.version};
    const close=await this.prepareStatus({...actor,status:"done"});
    await this.mutateCard(actor,"set_card_status",close.payload,async(sql,card,eventId,payload)=>{
      await sql`UPDATE card_questions SET withdrawn_at=NOW(),withdrawal_reason=${note}
        WHERE card_id=${cardId} AND answer IS NULL AND withdrawn_at IS NULL AND session_id IS NULL
        AND id IN (SELECT payload_json->>'question_id' FROM folder_operations
          WHERE target_kind='card' AND target_id=${cardId} AND operation_type='ask_card_question' AND actor_kind='system')`;
      if (!card.archived && card.status!=="done" && card.status!=="cancelled")
        await close.apply(sql,card,eventId,payload);
      await sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body)
        VALUES(${randomUUID()},${cardId},'agent','note',${note})`;
      await recordChange(sql,{action:"librarian.settled",channel:"system",itemKind:"card",itemId:cardId});
      return true;
    });
  }
  async draftAnswer(cardId:string,session:string,text:string) {
    const saved=await this.repoSql.begin(async sql=>{
      const result=await storeAssistantDraft(sql,cardId,session,text);
      if(result?.draft) await this.insertFirstQuestion(sql,cardId,result.draft,true);
      return result;
    });
    if(saved?.folderId) await this.emitCardFrom({actorKind:"system",actorSessionId:null},cardId,saved.folderId)
      .catch(()=>this.warn("Could not broadcast answer draft for "+cardId));
    return {message:saved?.message,error:saved?.error};
  }
  async deliverTeamAnswer(sql:RepositorySql,card:CardRow,body:string){
    const actor={actorKind:"system" as const,actorSessionId:null,omitAuditTitle:true};
    const review=await this.prepareStatus({...actor,cardId:card.id,status:"review"});
    await this.core.mutateTx(sql,{folderId:card.folder_id,targetKind:"card",targetId:card.id,actor,
      operationType:"set_card_status",idempotencyKey:"team-answer:"+card.id,payload:review.payload,
      apply:async(tx,eventId)=>{
        await review.apply(tx,card,eventId,review.payload);
        await tx`INSERT INTO card_comments(id,card_id,author_kind,kind,body) VALUES(${randomUUID()},${card.id},'agent','note',${body})`;
      }});
  }
  createTeam(request:string,question:Team){
    const b=question.team;
    return this.createWithQuestion({actorKind:"system",actorSessionId:null,folderId:b.folder,title:question.first.title,request,omitAuditTitle:true,
      ...(b.privateId?{idempotencyKey:"team:"+b.privateId+":"+(b.editor?"editor":"knowledge")}:{assignee:{kind:"human" as const,userId:b.user}})},question);
  }
  createOffer(folderId:string,request:string,brief:string,question:Offer){
    return this.createWithQuestion({actorKind:"system",actorSessionId:null,folderId,title:question.first.title,request,brief,omitAuditTitle:true,assignee:{kind:"human",userId:question.offer.user}},question);
  }
  createPersonalQuestion(request:PersonalRequest) {
    return this.createWithQuestion({actorKind:"system",actorSessionId:null,folderId:request.folderId,
      title:request.copy.title,request:request.request,assignee:{kind:"human",userId:request.link.receiver},
      idempotencyKey:"ask-answer:"+request.link.run},request);
  }
  createCard(params: CreateCardParams) {
    return this.createWithQuestion(params);
  }
  private async createWithQuestion(params: CreateCardParams, question?:PersonalRequest | LibrarianQuestion | Suggestion | Offer | Team) {
    params = await this.prepareCreateCardParams(this.repoSql, params);
    const id=randomUUID();
    const prepared=await this.prepareCardAttachments(id,params);
    const a=assigneeToFields(params.assignee);
    const result=await runCardMutation(id,params,()=>this.core.mutate(this.createCardMutation(params,id,prepared,question)))
      .catch(error=>translateAssigneeConflict(this.repoSql,error,a.assignee_session_id));
    if (!result.idempotent) {
      this.onMutation?.({result});
      // 생성도 상태 전이다. 생성 시점 줄을 남겨 PAS 대화 중간 현황에 카드가 바로 나오게 한다.
      const committedCard=(await this.repoSql<CardRow[]>`SELECT * FROM cards WHERE id=${id}`)[0];
      await this.syncReportsAfterCommit(id,{previousStatus:null,committedCard,questionChanged:false,cardChanged:true});
    }
    return result;
  }
  /**
   * Path attachments become R2 assets before the card transaction. An agent's
   * prepared assets enter attachment_refs directly (a create-time card has no
   * assignee session for the link policy to accept); a user's preparation only
   * leaves aliases for resolveCardLegacySourceRefsTx to link as before.
   */
  async prepareCardAttachments(cardId:string,params:FolderActorParams & {attachments?:CardAttachment[]}):Promise<PreparedCardAttachments | null> {
    const deps=this.attachmentPreparation;
    const attachments=params.attachments ?? [];
    if (deps===undefined || attachments.length===0) return null;
    const email=normalizeActorEmail(params.actorUserId ?? "");
    const owner=params.actorKind==="agent" && params.actorSessionId
      ? {kind:"agent_session" as const,key:params.actorSessionId}
      : params.actorKind==="user" && email.length>0 ? {kind:"user_email" as const,key:email} : null;
    if (owner===null) return null;
    const prepare=createCardAttachmentPreparer({...deps,findAsset:attachmentId=>this.findReusableAttachmentAsset(attachmentId),
      authorizeReuse:(sessionId,attachmentId)=>owner.kind==="agent_session"
        ? requireCardAttachmentReuse(this.repoSql,sessionId,attachmentId) : Promise.resolve()});
    const refs:AttachmentRef[]=[];
    const skip:CardLegacyLocation[]=[];
    for (const attachment of attachments) {
      const prepared=await prepare({cardId,owner,sourceNodeId:attachment.nodeId,sourceSessionId:params.actorSessionId ?? "",
        path:attachment.path,name:attachment.name,mimeType:attachment.mimeType});
      skip.push({nodeId:attachment.nodeId,path:normalizeAttachmentLegacyPath(attachment.path)});
      if (params.actorKind==="agent" && !refs.some(ref=>ref.attachment_id===prepared.attachmentId))
        refs.push({attachment_id:prepared.attachmentId});
    }
    return params.actorKind==="agent" ? {refs,skip} : {refs:[],skip:[]};
  }
  private async findReusableAttachmentAsset(attachmentId:string):Promise<CardAttachmentReusableAsset | null> {
    const rows=await this.repoSql<{id:string;upload_status:string;registration_scope:unknown;source_session_id:string | null}[]>`
      SELECT id,upload_status,registration_scope,source_session_id FROM file_assets
      WHERE id=${attachmentId} AND storage_purpose='attachment' AND garbage_collected_at IS NULL LIMIT 1`;
    const row=rows[0];
    if (row===undefined || (row.upload_status!=="pending" && row.upload_status!=="committed")) return null;
    const scope=attachmentScopeFromRegistrationScope(row.registration_scope);
    return {attachmentId:row.id,uploadStatus:row.upload_status,
      registrationSessionId:scope?.type==="session" ? scope.id : row.source_session_id};
  }
  async createCardTx(
    sql: RepositorySql,
    params: CreateCardParams & {cardId:string},
    preparedAttachments: PreparedCardAttachments | null = null,
  ): Promise<{operation:FolderOperationRow;eventId:number | null;card:CardRow}> {
    const prepared=await this.prepareCreateCardParams(sql,params);
    const result=await this.core.mutateTx(sql,this.createCardMutation(prepared,params.cardId,preparedAttachments));
    const card=(await sql<CardRow[]>`SELECT * FROM cards WHERE id=${params.cardId}`)[0];
    if (!card) throw new Error("Card was not stored");
    return {...result,card};
  }
  async createAutomationLinkedCard(sql: RepositorySql, params: CreateLinkedCardInput): Promise<{ cardId: string }> {
    const [source] = await sql<CardRow[]>`SELECT * FROM cards WHERE id=${params.sourceCardId} FOR SHARE`;
    if (!source) throw new Error("자동화 연결 카드의 원본 카드를 찾을 수 없습니다");
    const idempotencyKey = `automation-run:${params.runId}:0`;
    const [existing] = await sql<{ target_id: string }[]>`SELECT target_id FROM folder_operations
      WHERE folder_id=${source.folder_id} AND target_kind='card' AND operation_type='create_card'
        AND idempotency_key=${idempotencyKey} LIMIT 1`;
    if (existing) return { cardId: existing.target_id };
    const sourceOwner = typeof source.created_by_user_id === "string" ? source.created_by_user_id : null;
    const cardId = randomUUID();
    await this.createCardTx(sql, {
      actorKind: "system",
      actorSessionId: null,
      folderId: source.folder_id,
      title: params.title,
      request: params.request,
      assignee: { kind: "agent", agentId: params.assigneeAgentId },
      idempotencyKey,
      cardId,
      createdByUserId: sourceOwner,
      automationContext: params.automationContext,
    });
    for (const status of [...new Set(params.returnOn)]) {
      await sql`INSERT INTO card_links(id,from_card_id,to_card_id,on_status,on_outcome,link_type,created_by_session_id)
        VALUES(${randomUUID()},${cardId},${source.id},${status},NULL,${params.linkType},NULL)`;
    }
    return { cardId };
  }
  private async prepareCreateCardParams(sql:RepositorySql,params:CreateCardParams):Promise<CreateCardParams> {
    if (params.actorKind !== "agent" || !params.actorSessionId) return params;
    if (params.assignee !== undefined && params.assignee?.kind !== "agent") return params;
    const creator=(await sql<{agent_id:string;node_id:string;model_preset:string | null}[]>`SELECT agent_id,node_id,model_preset FROM sessions WHERE session_id=${params.actorSessionId}`)[0];
    const assignee=params.assignee ?? (creator?.agent_id ? {kind:"agent" as const,agentId:creator.agent_id} : null);
    if (!assignee) throw invalidCard("Creating session must have an agent_id");
    return {...params,assignee,nodeId:params.nodeId ?? creator?.node_id,modelPreset:params.modelPreset ?? creator?.model_preset};
  }
  private async validateAssignee(sql:RepositorySql,folderId:string,userId:string|null|undefined) {
    if(!userId) return;
    const [user]=await sql<{id:string;is_admin:boolean}[]>`SELECT id,is_admin FROM users WHERE id::text=${userId} AND NOT disabled`;
    if (!user || (!user.is_admin && !(await readFolderPolicy(sql,user.id)).allows(folderId,"use")))
      throw invalidCard("The assignee needs at least use access to this folder.");
  }
  private async resolveReviewSession(sql:RepositorySql, params:CreateCardParams) {
    const creator = (params.actorKind ?? "agent") === "agent" ? params.actorSessionId : null;
    let candidate = params.reviewSessionId;
    if (!candidate && creator) {
      const [parent] = await sql<{review_session_id:string|null}[]>`SELECT review_session_id FROM cards
        WHERE assignee_session_id=${creator} AND NOT archived`;
      candidate = parent?.review_session_id ?? undefined;
    }
    if (candidate) {
      if (await isEligibleBoardSessionForFolder(sql,candidate,params.folderId,
        params.reviewSessionId ? params.authorizeReviewSession : undefined)) return candidate;
      if (params.reviewSessionId) throw invalidCard("Review requires a persistent session with edit access to the folder.");
    }
    return creator && await isEligibleBoardSessionForFolder(sql,creator,params.folderId) ? creator : null;
  }
  private createCardMutation(params:CreateCardParams,id:string,prepared:PreparedCardAttachments | null,question?:PersonalRequest | LibrarianQuestion | Suggestion | Offer | Team):FolderMutateParams {
    const team=question && "team" in question ? question.team : undefined;
    const personal=question && "link" in question ? question : undefined;
    const librarian=question && "ids" in question ? question : undefined;
    const assignee=assigneeToFields(params.assignee);
    let firstQuestionId:string | undefined;
    return { folderId:params.folderId,targetKind:"card",targetId:id,operationType:"create_card",actor:params,
      afterCommit:async()=>{
        if (firstQuestionId) await this.notifyQuestionAsked(id,firstQuestionId);
      },
      idempotencyKey:params.idempotencyKey,payload:{ ...(team && {team}), ...(question && "offer" in question && {offer:question.offer}), ...(question && "sender" in question && question.place && {place:question.place}), ...(personal && {personalAnswer:personal.link}),...(params.reviewSessionId ? {reviewSessionId:params.reviewSessionId} : {}),title:params.title,request:params.request,brief:params.brief ?? "",...(params.closeWhen === "machine" ? {closeWhen:params.closeWhen} : {}),attachments:params.attachments ?? [],queue:params.queue ?? false,assignee:params.assignee ?? null,nodeId:params.nodeId ?? null,modelPreset:params.modelPreset ?? null,...(params.dependsOn === undefined ? {} : {dependsOn:params.dependsOn}) },
      apply:async (sql,eventId) => {
        if (librarian) await reserveQuestion(sql,librarian.ids);
        await this.lockFolder(sql,params.folderId);
        if(team) await reserveTeam(sql,team);
        if(question && "offer" in question) await reserveOffer(sql,question.offer,id);
        await this.validateAssignee(sql,params.folderId,assignee.assignee_user_id);
        const reviewSessionId=await this.resolveReviewSession(sql,params);
        const position=await cardPositionTx(sql,params.folderId,null);
        const {writes}=await this.humanDecision(sql,null,{...params,type:'CREATE'},params,eventId,[],{},
          {values:{'command.assignment':assignee}});
        const initial=Object.fromEntries(writes.flatMap(write=>Object.entries(write.fields)));
        const queuePosition=initial.queue_position_key;
        if (params.queue && assignee.assignee_agent_id) {
          await this.control?.requireProfile?.(params, assignee.assignee_agent_id, sql);
        }
        if (assignee.assignee_session_id) await assertSingleCardAssignee(sql,assignee.assignee_session_id,id);
        // Quoted question input is literal. Never resolve a pasted path as a card attachment.
        const sourceBody=question ? "" : params.request;
        await validateCardSourceRefsTx(sql,{cardId:id,actorKind:params.actorKind ?? "agent",actorSessionId:params.actorSessionId,body:sourceBody,existingRefs:[]});
        const legacyRefs=await resolveCardLegacySourceRefsTx(sql,{cardId:id,assigneeSessionId:assignee.assignee_session_id,actor:params,body:sourceBody,format:"markdown",attachments:params.attachments ?? [],
          ...(prepared===null ? {} : {skipLocations:prepared.skip})});
        const refs=mergeCardSourceAttachmentRefs(
          [...collectCardAttachmentRefs({request:sourceBody,attachments:params.attachments ?? [],items:[],previousRefs:[],previousItems:[]}),
            ...(prepared?.refs ?? [])],
          legacyRefs);
        let cardAutomationContext = params.automationContext ?? null;
        if (params.automationContext === undefined && params.actorSessionId) {
          const resolved = await resolveSessionTurnAutomationContext(
            sql as unknown as AutomationSql, params.actorSessionId);
          cardAutomationContext = resolved ? { ...resolved, hop: resolved.hop + 1 } : null;
        }
        const automationContextColumn=cardAutomationContext ? sql`,automation_context` : sql``;
        const automationContextValue=cardAutomationContext ? sql`,${sql.json(cardAutomationContext)}` : sql``;
        const [card]=await sql<Pick<CardRow, "id" | "number" | "title">[]>`INSERT INTO cards(id,folder_id,position_key,queue_position_key,title,request,brief,attachments,attachment_refs,status,
          assignee_kind,assignee_agent_id,assignee_session_id,assignee_user_id,node_id,model_preset,
          created_session_id,created_event_id,updated_session_id,updated_event_id,close_when,review_session_id,created_by_user_id${automationContextColumn})
          VALUES(${id},${params.folderId},${position},${queuePosition},${params.title},${params.request},${params.brief ?? ""},${sql.json(params.attachments ?? [])},${sql.json(refs)},${initial.status},
          ${initial.assignee_kind},${initial.assignee_agent_id},${initial.assignee_session_id},${initial.assignee_user_id},${params.nodeId ?? null},${params.modelPreset ?? null},
          ${params.actorSessionId},${eventId},${params.actorSessionId},${eventId},${params.closeWhen ?? "review"},
          ${reviewSessionId},COALESCE(${params.createdByUserId ?? null}::uuid,${(team && !team.privateId ? team.user : null) ?? personal?.link.receiver ?? (question && "offer" in question ? question.offer.user : null)}::uuid,
            (SELECT ${effectiveSessionPerson(sql)} FROM sessions s
              WHERE s.session_id=${params.actorSessionId} AND NULLIF(btrim(${params.actorUserId ?? null}), '') IS NULL),
            creation_owner(${params.actorUserId ?? null},${params.actorSessionId})
          )${automationContextValue}) RETURNING id,number,title`;
        if (params.dependsOn !== undefined) await replaceCardDependencies(sql,id,params.dependsOn,params.allowedFolderIds);
        if(team) await writeAtomRefs(sql,id,[{system:"atom",kind:"team",id:team.privateId??id}]);
        if (librarian) await linkQuestion(sql,id,librarian.ids);
        if (question && "sender" in question) await linkSuggestion(sql,id,question);
        if (question?.first) firstQuestionId=await this.insertFirstQuestion(sql,id,question.first,!personal);
        if (!team && !(question && "offer" in question)) await registerCardCreatedNoticeTx(sql,card!,params.actorSessionId);
      } };
  }
  updateUnstartedCard(params:CardMutationParams & UpdateUnstartedFields & {idempotencyKey:string;allowedFolderIds?:readonly string[] | null}, authorizeFolder:AuthorizeFolder):Promise<UpdateUnstartedResult> {
    return this.maintenance.updateUnstartedCard(params, authorizeFolder);
  }
  mergeCards(params:FolderActorParams & MergeCardsInput, authorizeFolder:AuthorizeFolder):Promise<MergeCardsResult> {
    return this.maintenance.mergeCards(params, authorizeFolder);
  }
  bulkSetCardStatus(params:FolderActorParams & BulkSetCardStatusInput, authorizeFolder:AuthorizeFolder) {
    return this.maintenance.bulkSetCardStatus(params, authorizeFolder);
  }
  async patchCard(params: CardMutationParams & { title?: string; brief?: string; archived?: boolean; assignee?: CardAssigneeInput | null; nodeId?: string | null; modelPreset?: string | null; color?: CardColor; snoozedUntil?: string | null }) {
    const assignee = assigneeToFields(params.assignee);
    const reassignedSessionId = isDirectPerson(params) ? assignee.assignee_session_id : null;
    return this.mutateCard(params,"update_card",{ title:params.title,brief:params.brief,archived:params.archived,
      ...(Object.hasOwn(params,"assignee") ? assigneeToFields(params.assignee) : {}),node_id:params.nodeId,model_preset:params.modelPreset,color:params.color,snoozed_until:params.snoozedUntil },
    async (sql,card,eventId,payload) => {
      if (reassignedSessionId) {
        await sql`WITH detached AS (
          DELETE FROM card_detached_sessions WHERE card_id=${card.id} AND session_id=${reassignedSessionId}
          RETURNING session_id, had_card_membership
        )
        UPDATE sessions s SET card_id=${card.id} FROM detached d
        WHERE s.session_id=d.session_id AND s.card_id IS NULL AND d.had_card_membership`;
      } else {
        await requireAttached(sql,card.id,assignee.assignee_session_id);
      }
      await this.validateAssignee(sql,card.folder_id,assignee.assignee_user_id);
      const {writes}=await this.humanDecision(sql,card,{...params,type:'PATCH_CARD_CONTROL'},params,eventId,[],{}, {values:{'command.control':payload}});
      await this.patchDecisionWrites(sql,card,writes,params,eventId);
    },true,undefined,reassignedSessionId);
  }
  async updateCardBrief(params: CardMutationParams & { brief:string }) {
    return this.mutateCard(params,"update_card",{ brief:params.brief },async (sql,card,eventId) => {
      assertNotOtherSessionAssignee(card,params);
      await this.patch(sql,card,{ brief:params.brief },params,eventId);
    });
  }
  async saveExecutionSettings(params:CardMutationParams & {folderId:string;confirmAccessLoss?:boolean;nodeId:string|null;agentId:string|null;modelPreset:string|null}) {
    const result=await this.mutateCard(params,"card_execution_settings",{folder_id:params.folderId,node_id:params.nodeId,agent_id:params.agentId,model_preset:params.modelPreset},async(sql,card,eventId)=>{
      let auditReason: string | undefined;
      const command={...params,type:'SAVE_EXECUTION_SETTINGS'} as const;
      const decision=await readRemainingCardDecision(sql,card,command,params);
      const {writes}=await this.humanDecision(sql,card,command,params,eventId,[],{},
        {values:{'command.control':{node_id:params.nodeId,model_preset:params.modelPreset,...assigneeToFields(params.agentId?{kind:'agent',agentId:params.agentId}:null)}}},decision);
      for(const write of writes){
        if (write.stage === "move") {
          auditReason = await confirmMoveAccessLoss(sql, [{ folderId: card.folder_id }], String(write.fields.folder_id), params.confirmAccessLoss);
          await applyCardMoveTx(sql,card,String(write.fields.folder_id),null,params,eventId);
        }
        else await this.patchDecisionWrites(sql,card,[write],params,eventId);
      }
      return auditReason;
    });
    if(result.snapshot.folder.id!==params.folderId) await this.emitCardFrom(params,params.cardId,params.folderId,result.snapshot.folder.id);
    return {...result,snapshot:(await this.repo.getMutationSnapshot(params.folderId,"card",params.cardId))!};
  }
  /** Records the requesting side's execution evidence; it is not an assignee session's declaration. */
  async recordExecution(params:CardMutationParams & {attemptId?:string;requestId:string;sessionId:string;execution?:CardWorkExecution}) {
    return this.mutateCard(params,"execute_card",{request_id:params.requestId,session_id:params.sessionId,execution:params.execution},async(sql,card,eventId)=>{
      if(params.attemptId!==undefined){
        const pending=await sql`SELECT id FROM card_execution_requests WHERE id=${params.requestId}
          AND card_id=${card.id} AND session_id=${params.sessionId} AND attempt_id=${params.attemptId} AND state='pending' FOR UPDATE`;
        if(!pending.length){
          await requireAttached(sql,card.id,params.sessionId);
          throw new StaleCardExecutionAttemptError();
        }
      }
      const alreadyRunning = isRunningStatus(card.status) && card.assignee_session_id === params.sessionId;
      const writes = await this.serverDecision(sql,card,{...params,type:'CONFIRM_EXECUTION'},params,eventId);
      // CONFIRM_EXECUTION only writes status when it accepts the start, never for late proof.
      if (params.execution && !alreadyRunning && writes.some(write=>write.fields.status !== undefined)) {
        await this.closeAccessQuestionsTx(sql,card.id,"Session started");
      }
      if(params.attemptId!==undefined && params.execution){
        await sql`UPDATE card_execution_requests SET state='succeeded',execution=${sql.json(params.execution)},
          result_state=COALESCE(result_state,'started'),updated_at=NOW()
          WHERE id=${params.requestId} AND attempt_id=${params.attemptId} AND state='pending'`;
      }
    });
  }
  async expirePendingRequests(now:number,warn:(message:string)=>void) {
    const cutoff=new Date(now - CARD_EXECUTION_START_TIMEOUT_MS);
    const rows=await this.repoSql<CardExecutionRequest[]>`SELECT * FROM card_execution_requests WHERE state='pending' AND updated_at<=${cutoff}`;
    for(const row of rows){
      try{
        const candidate=await this.repoSql.begin(async sql=>{
          const card=(await sql<CardRow[]>`SELECT * FROM cards WHERE id=${row.card_id} FOR UPDATE`)[0];
          if(!card || (card.assignee_kind!=="agent" && card.assignee_kind!=="session"))return;
          const facts=(await readCardReminderFacts(sql,now,undefined,card.id))[0];
          if(facts && !hasLiveWork({...facts,pendingExecution:false}) && (!card.assignee_session_id || card.assignee_session_id===row.session_id))
            return facts;
          await this.expireAttempt(sql,row,cutoff);
        });
        if(candidate)await this.setCardStatus({actorKind:"system",actorSessionId:null,cardId:row.card_id,
          expectedVersion:candidate.cardVersion,status:"blocked",blockedKind:"no_report",
          blockedDetail:"실행 시작이 10분 안에 확인되지 않아 중단되었습니다.",liveness:{root:candidate.rootSessionId,now,row}});
      }catch(error){if(!(error instanceof StaleCardExecutionAttemptError))warn(`expiry ${row.id}: ${String(error)}`);}
    }
  }
  private async expireAttempt(sql:RepositorySql,row:CardExecutionRequest,cutoff:Date){
    const locked=(await sql<CardExecutionRequest[]>`SELECT * FROM card_execution_requests WHERE id=${row.id}
      AND attempt_id=${row.attempt_id} AND state='pending' AND updated_at<=${cutoff} FOR UPDATE`)[0];
    if(!locked || await readCardExecutionRegistration(sql,locked))throw new StaleCardExecutionAttemptError();
    await sql`UPDATE card_execution_requests SET state='failed',error='실행 시작 시간이 초과되었습니다.',updated_at=NOW()
      WHERE id=${row.id} AND attempt_id=${row.attempt_id} AND state='pending'`;
  }
  async setCardStatus(params: CardMutationParams & { liveness?:{now:number;root:string;terminationEventId?:number|null;row?:CardExecutionRequest}; status: CardStatus; blockedKind?: CardRow["blocked_kind"]; blockedDetail?: string | null; wakeAt?: string; waitingFor?: string; verificationCondition?: CardVerificationCondition; report?: string; outcome?: string }) {
    const {payload,apply}=await this.prepareStatus(params);
    return this.mutateCard(params,"set_card_status",payload,apply);
  }
  private async prepareStatus(params:Parameters<CardControlPlaneService["setCardStatus"]>[0]) {
    // 재시도 비교가 시간대 표기 차이로 깨지지 않도록 페이로드에 넣기 전에 정규화한다.
    // 지금보다 뒤인지와 7일 이내인지는 상태를 확정하는 트랜잭션 안에서 따진다.
    const wakeAt = params.wakeAt === undefined ? null : parseVerificationWakeAt(params.wakeAt);
    if (params.wakeAt !== undefined && !wakeAt) throw invalid("wake_at은 오프셋이 있는 ISO 8601 시각이어야 합니다");
    const waitingFor = params.waitingFor === undefined ? null : params.waitingFor.trim();
    const condition = params.verificationCondition;
    if (condition && params.status !== "awaiting_verification") throw invalid("검증 대기 상태에서만 조건을 줄 수 있습니다");
    const reason = params.reason?.trim();
    const blockedDetail = params.blockedDetail === undefined && params.status === "blocked"
      ? reason || null
      : params.blockedDetail;
    const report=reportCommentText(params.report);
    const reportCommentId=report===null?null:await this.reportCommentId(params);
    const payload:Record<string,unknown>={
      status:params.status,blocked_kind:params.blockedKind ?? null,blocked_detail:params.blockedDetail ?? null,
      wake_at:wakeAt?.toISOString() ?? null,waiting_for:waitingFor,outcome:params.outcome,
      ...(condition ? { verification_condition: condition } : {}),
      ...(reportCommentId===null?{}:{report_comment_id:reportCommentId}),
    };
    const apply=async (sql:RepositorySql,card:CardRow,eventId:number|null,payload:Record<string,unknown>) => {
      if (params.status === 'queued' && card.assignee_agent_id) {
        await this.control?.requireProfile?.(params, card.assignee_agent_id, sql);
      }
      if(params.liveness){
        const {now,root,row}=params.liveness;
        if(row)await this.expireAttempt(sql,row,new Date(now - CARD_EXECUTION_START_TIMEOUT_MS));
        const facts=(await readCardReminderFacts(sql,now,undefined,card.id))[0];
        if(!facts || facts.rootSessionId!==root || hasLiveWork(facts)
          || (!row && facts.rootTerminationEventId!==params.liveness.terminationEventId))throw new StaleCardExecutionAttemptError();
      }
      if (params.actorKind==='agent' && params.actorSessionId!==null && params.actorSessionId===card.assignee_session_id
        && (params.status==='review' || params.status==='supervisor_review' || params.status==='done'))
        assertFollowupReported(card.items ?? [],await readLastUserInstructionTx(sql,card.id),params.status==='done'?'done':'review');
      const candidates=params.actorKind==='agent'&&params.actorSessionId?await claimableCardSessions(sql,card.id,params.actorSessionId):[];
      const needsBoardSessions=params.status==='supervisor_review' || (card.status==='review' && params.status==='done')
        || (card.status==='supervisor_review' && (params.status==='review' || params.status==='done'));
      const boardSessions=needsBoardSessions?await readCardBoardSessions(sql,card.id):new Set<string>();
      if (params.status==='supervisor_review' && card.status!=='supervisor_review'
        && ![...boardSessions].some(id=>id!==card.assignee_session_id && id!==params.actorSessionId))
        throw invalid("카드에 감독하는 퍼시스턴트 세션이 없습니다");
      const supervises=((card.status==='review' && params.status==='done') || (card.status==='supervisor_review' && (params.status==='review' || params.status==='done')))
        && params.actorKind==='agent' && params.actorSessionId!==null && params.actorSessionId!==card.assignee_session_id
        && boardSessions.has(params.actorSessionId);
      if (condition && !(await readCardDependencies(sql, [card.id])).get(card.id)?.length)
        throw invalid("선행 카드가 하나 이상 필요합니다");
      const verificationGeneration = condition ? randomUUID() : null;
      const {writes}=await this.humanDecision(sql,card,{...params,blockedDetail,verificationGeneration,type:'SET_STATUS',wakeAt:wakeAt?.toISOString(),waitingFor:waitingFor??undefined},params,eventId,[],
        {...humanCardEvidence(candidates,params.actorSessionId,false),supervises},{lazy:{'formatted.verification':()=>verificationWaitNow(waitingFor!,wakeAt!,new Date(),params.actorSessionId,this.control?.systemTimezone?.() ?? 'UTC'),
          'formatted.promotion':()=>reviewCardNowFromCheckedAsk(card.now??null,card.now?.ask ?? undefined,new Date().toISOString(),params.actorSessionId),
          'formatted.supervisorReview':()=>card.now?{...card.now,turn:'outside'}:null}});
      if(writes.some(write=>write.fields.assignee_session_id===params.actorSessionId))payload.claimed_assignee=true;
      await this.patchDecisionWrites(sql,card,writes,params,eventId,params.outcome);
      if (reason && card.status !== params.status && (params.status === "blocked" || params.status === "on_hold")) {
        await sql`INSERT INTO card_comments(id,card_id,author_kind,author_id,session_id,kind,body,attachment_refs)
          VALUES(${randomUUID()},${card.id},${params.actorKind === "user" ? "user" : "agent"},${params.actorUserId ?? null},${params.actorSessionId},'note',${reason},${sql.json([])})`;
      }
      if(report!==null) await this.insertReportCommentTx(sql,card,params,writes,reportCommentId!,report);
    };
    return {payload,apply};
  }
  async resumeBlockedCardOnHumanInput(params:{cardId:string;expectedVersion:number}) {
    const actor={actorKind:"system" as const,actorSessionId:null,...params,reason:"사용자 메시지로 작업 재개"};
    return this.mutateCard(actor,"set_card_status",{status:"running",blocked_kind:null,blocked_detail:null},async(sql,card,eventId,payload)=>{
      const {decision,writes}=await this.humanDecision(sql,card,{type:'HUMAN_INPUT'},actor,eventId);
      if(decision.kind==='noop')return false;
      await this.patchDecisionWrites(sql,card,writes,actor,eventId);
      return this.closeOpenQuestionsTx(sql,card.id,String(writes.find(write=>write.kind==='closeQuestions')!.fields.withdrawal_reason));
    },false);
  }
  async requestCardReview(params: CardMutationParams & { ask?: string; reviewer?: "user" | "supervisor"; report?: string; outcome?: string }) {
    const report=reportCommentText(params.report);
    const reportCommentId=report===null?null:await this.reportCommentId(params);
    return this.mutateCard(params,"set_card_status",{status:params.reviewer==="supervisor"?"supervisor_review":"review",blocked_kind:null,blocked_detail:null,ask:params.ask,outcome:params.outcome,
      ...(reportCommentId===null?{}:{report_comment_id:reportCommentId})},async(sql,card,eventId,payload)=>{
      const checkedAsk=checkCardReviewAsk(params.ask);
      if (params.actorKind==='agent')
        assertFollowupReported(card.items ?? [],await readLastUserInstructionTx(sql,card.id),'review');
      if (params.reviewer==="supervisor") {
        const sessions=await readCardBoardSessions(sql,card.id);
        if (![...sessions].some(id=>id!==card.assignee_session_id && id!==params.actorSessionId))
          throw invalid("카드에 감독하는 퍼시스턴트 세션이 없습니다");
      }
      const candidates=params.actorKind==='agent'&&params.actorSessionId?await claimableCardSessions(sql,card.id,params.actorSessionId):[];
      const {writes}=await this.humanDecision(sql,card,{...params,type:'REQUEST_REVIEW'},params,eventId,[],humanCardEvidence(candidates,params.actorSessionId,false),
        {lazy:{'formatted.review':()=>{const now=reviewCardNowFromCheckedAsk(card.now??null,checkedAsk,new Date().toISOString(),params.actorSessionId); return now && params.reviewer==="supervisor"?{...now,turn:"outside"}:now;}}});
      if(writes.some(write=>write.fields.assignee_session_id===params.actorSessionId))payload.claimed_assignee=true;
      await this.patchDecisionWrites(sql,card,writes,params,eventId,params.outcome);
      if(report!==null) await this.insertReportCommentTx(sql,card,params,writes,reportCommentId!,report);
    });
  }
  async setCardItems(params: CardMutationParams & { items: (string | {title:string;check?:CardCheck})[] }) {
    const at=new Date().toISOString();
    return this.mutateCard(params,"set_card_items",{items:params.items.map(item=>typeof item === "string" ? {title:item} : item)},async(sql,card,eventId)=>{
      assertAssignedCardSession(card,params);
      const items=setItemsRule(card.items ?? [],params.items,at);
      await this.patch(sql,card,{items:sql.json(items)},params,eventId);
    });
  }
  async addCardItem(params: CardMutationParams & { title: string; fromCommentId?: string; check?:CardCheck }) {
    const at=new Date().toISOString();
    return this.mutateCard(params,"add_card_item",{title:params.title,from_comment_id:params.fromCommentId,check:params.check},async(sql,card,eventId)=>{
      assertAssignedCardSession(card,params);
      const source=params.fromCommentId ? await readCardItemSourceTx(sql,card.id,params.fromCommentId) : null;
      const items=addItemRule(card.items ?? [],params.title,source,at,params.check);
      await this.patch(sql,card,{items:sql.json(items)},params,eventId);
    });
  }
  async reportCardItem(params: CardMutationParams & {
    itemId: number; state: Exclude<CardItemState,"todo">; result?: string;
    evidence?: CardItemEvidence[]; caveat?: string; reopenReason?: string; check?:CardCheck; verdict?:CardVerdict; noNewEvidenceReason?: string;
  }) {
    const at=new Date().toISOString();
    const input:ReportCardItemInput={state:params.state,...(params.result===undefined?{}:{result:params.result}),
      ...(params.evidence===undefined?{}:{evidence:params.evidence}),...(params.caveat===undefined?{}:{caveat:params.caveat}),
      ...(params.reopenReason===undefined?{}:{reopenReason:params.reopenReason}),...(params.check===undefined?{}:{check:params.check}),...(params.verdict===undefined?{}:{verdict:params.verdict}),
      ...(params.noNewEvidenceReason===undefined?{}:{noNewEvidenceReason:params.noNewEvidenceReason})};
    return this.mutateCard(params,"report_card_item",{item_id:params.itemId,state:params.state,result:params.result,
      evidence:params.evidence,caveat:params.caveat,reopen_reason:params.reopenReason,check:params.check,verdict:params.verdict,no_new_evidence_reason:params.noNewEvidenceReason},async(sql,card,eventId)=>{
      assertAssignedCardSession(card,params);
      const items=reportItemRule(card.items ?? [],params.itemId,input,at);
      await linkItemEvidenceTx(sql,card,params.itemId,params.actorSessionId!,input.evidence);
      const questionAttachments=(await sql<{attachments:unknown}[]>`SELECT attachments FROM card_questions WHERE card_id=${card.id}`)
        .flatMap(row=>Array.isArray(row.attachments) ? row.attachments : []);
      const refs=collectCardItemAttachmentRefs({request:card.request,attachments:card.attachments,items,
        previousRefs:attachmentRefsOf(card.attachment_refs),previousItems:card.items ?? [],questionAttachments});
      await this.patch(sql,card,{items:sql.json(items),attachment_refs:sql.json(refs)},params,eventId);
    });
  }
  async confirmCardItem(params: CardMutationParams & { itemId: number; confirmed: boolean }) {
    if (params.actorKind !== "user") throw Object.assign(new Error("Only a human may confirm card items"),{statusCode:403});
    const at=new Date().toISOString();
    return this.mutateCard(params,"confirm_card_item",{item_id:params.itemId,confirmed:params.confirmed},async(sql,card,eventId)=>{
      const items=confirmItemRule(card.items ?? [],params.itemId,params.confirmed,at);
      await this.patch(sql,card,{items:sql.json(items)},params,eventId);
    },false);
  }
  async updateCardNow(params: CardMutationParams & { now: string; turn: CardNowTurn; ask?: string; system?: CardNowSystem }) {
    const existing=params.idempotencyKey ? await this.repo.getOperationByIdempotencyKey(params.idempotencyKey) : null;
    const previous=existing?.operation_type === "update_card_now" && existing.target_kind === "card" && existing.target_id === params.cardId
      ? existing.payload_json : null;
    if (previous && params.actorKind !== "system") await this.repo.transaction(async(sql)=>{
      const card=(await sql<CardRow[]>`SELECT * FROM cards WHERE id=${params.cardId} FOR UPDATE`)[0];
      if (!card) throw Object.assign(new Error("Card not found"),{statusCode:404});
      assertCardNowAllowed(card,params);
    });
    const at=typeof previous?.updatedAt === "string" ? previous.updatedAt : new Date().toISOString();
    const now=makeCardNow({text:params.now,turn:params.turn,...(params.ask===undefined?{}:{ask:params.ask})},at,params.actorSessionId,params.actorKind==="system"?params.system:undefined);
    const payload:Record<string,unknown>={...now,...(previous?.reviewOnly === true ? {text:"",reviewOnly:true} : {})};
    try {
      return await this.mutateCard(params,"update_card_now",payload,async(sql,card,eventId)=>{
        const next=params.actorKind !== "system" && card.status === "review" ? {...now,text:""} : now;
        await this.patch(sql,card,{now:sql.json(next)},params,eventId);
      },true,(card,clean)=>{
        if (params.actorKind === "system") return;
        assertCardNowAllowed(card,params);
        if (card.status === "review") {
          Object.assign(clean,{text:"",reviewOnly:true});
          if (card.now?.text === "" && card.now.turn === now.turn && card.now.ask === now.ask)
            throw new CardNowUnchanged(card.folder_id);
        }
      });
    } catch (error) {
      if (!(error instanceof CardNowUnchanged)) throw error;
      const snapshot=await this.repo.getMutationSnapshot(error.folderId,"card",params.cardId);
      if (!snapshot) throw Object.assign(new Error("Card not found"),{statusCode:404});
      return {snapshot,operation:null,eventId:0,idempotent:true} as const;
    }
  }
  async setCardLinks(params: CardMutationParams & { links: CardLinkInput[]; allowedFolderIds?: readonly string[] | null }) {
    return this.mutateCard(params,"set_card_links",{links:params.links},async(sql,card,eventId)=>{
      const settingsSql = sql as unknown as DeliverySqlClient;
      if (await isConnectedMessaging(settingsSql)) {
        const coordinator = params.actorKind === "agent" && params.actorSessionId
          ? await new SessionDeliveryLookupRepository(settingsSql).coordinatorSessionId() : undefined;
        if (params.actorKind !== "user" && (!coordinator || coordinator !== params.actorSessionId)) {
          throw Object.assign(new Error("Only the coordinator or a person may edit connected card links"), { statusCode: 403 });
        }
      } else {
        assertAssignedCardSession(card,params);
      }
      await replaceCardLinks(sql,card.id,params.links,params.actorSessionId,params.allowedFolderIds);
      await this.patch(sql,card,{brief:card.brief},params,eventId);
    });
  }
  async setCardDependencies(params: CardMutationParams & { dependsOn: string[]; allowedFolderIds?: readonly string[] | null }) {
    return this.mutateCard(params,"set_card_depends_on",{depends_on:params.dependsOn},async(sql,card,eventId)=>{
      assertAssignedCardSession(card,params);
      await replaceCardDependencies(sql,card.id,params.dependsOn,params.allowedFolderIds);
      await this.patch(sql,card,{brief:card.brief},params,eventId);
    });
  }
  async addCardNote(params: CardMutationParams & { text: string }) {
    const existing=params.idempotencyKey ? await this.repo.getOperationByIdempotencyKey(params.idempotencyKey) : null;
    const existingNoteId=existing?.operation_type === "add_card_note" && existing.target_kind === "card" && existing.target_id === params.cardId
      && typeof existing.payload_json.note_id === "string" ? existing.payload_json.note_id : null;
    const noteId=existingNoteId ?? randomUUID();
    await this.mutateCard(params,"add_card_note",{note_id:noteId,text:params.text},async(sql,card)=>{
      assertAssignedCardSession(card,params);
      const length=codePointLength(params.text);
      if (length === 0) throw invalid("note.text은 비워 둘 수 없습니다");
      if (length > 4000) throw invalid(`note.text은 4000자까지입니다. 지금 ${length}자입니다`);
      const existingRefs=attachmentRefsOf(card.attachment_refs);
      await validateCardSourceRefsTx(sql,{cardId:card.id,actorKind:params.actorKind ?? "agent",actorSessionId:params.actorSessionId,body:params.text,existingRefs});
      const legacyRefs=await resolveCardLegacySourceRefsTx(sql,{cardId:card.id,assigneeSessionId:card.assignee_session_id,actor:params,body:params.text,format:"markdown"});
      const refs=mergeCardSourceAttachmentRefs(collectCardAttachmentRefs({request:params.text,attachments:[],items:card.items ?? [],previousRefs:existingRefs,previousItems:card.items ?? []}),legacyRefs);
      await sql`INSERT INTO card_comments(id,card_id,author_kind,author_id,session_id,kind,body,attachment_refs)
        VALUES(${noteId},${card.id},'agent',NULL,${params.actorSessionId},'note',${params.text},${sql.json(refs)})`;
    });
    const note=await this.repo.getComment(params.cardId,noteId);
    if (!note) throw new Error("Card note was not stored");
    return note;
  }
  async startCardWork(params: CardMutationParams & { execution: CardWorkExecution }) {
    assertCardCommandEntrance('START_WORK',{}, {kind:params.actorKind,sessionId:params.actorSessionId});
    return this.mutateCard(params,"start_card_work",{execution:params.execution},async(sql,card,eventId,payload)=>{
      await this.serverDecision(sql,card,{type:'START_WORK',execution:params.execution},params,eventId,payload);
      await this.closeAccessQuestionsTx(sql,card.id,"Session started");
    });
  }
  async moveCard(params: CardMutationParams & { folderId:string; afterCardId?:string | null; confirmAccessLoss?:boolean }) {
    const result=await this.mutateCard(params,"move_card",{ folder_id:params.folderId,after_card_id:params.afterCardId ?? null },async (sql,card,eventId) => {
      const auditReason = card.folder_id !== params.folderId
        ? await confirmMoveAccessLoss(sql, [{ folderId: card.folder_id }], params.folderId, params.confirmAccessLoss)
        : undefined;
      await applyCardMoveTx(sql,card,params.folderId,params.afterCardId ?? null,params,eventId);
      return auditReason;
    });
    if (!result.idempotent && result.snapshot.folder.id !== params.folderId) await this.emitCardFrom(params,params.cardId,params.folderId,result.snapshot.folder.id);
    return { ...result,snapshot:(await this.repo.getMutationSnapshot(params.folderId,"card",params.cardId))! };
  }
  async reorderQueue(params: CardMutationParams & { afterCardId?:string | null }) {
    if (params.actorKind !== "user") throw invalid("Only a human may reorder the queue");
    return this.mutateCard(params,"reorder_card_queue",{ after_card_id:params.afterCardId ?? null },async (sql,card,eventId) => {
      if (card.status !== "queued") throw invalid("Card is not queued");
      await this.patch(sql,card,{ queue_position_key:await cardPositionTx(sql,null,params.afterCardId ?? null,card.id,params.afterCardId === undefined) },params,eventId);
    });
  }
  async addReport(params: CardMutationParams & { title:string; format:"markdown" | "html"; body:string }) {
    return this.mutateCard(params,"add_card_report",{ title:params.title,format:params.format,body:params.body },async (sql,card) => {
      if ((card.items ?? []).length > 0) throw invalid("결과는 항목에 다세요(report_card_item)");
      const existingRefs=attachmentRefsOf(card.attachment_refs);
      let refs:AttachmentRef[]=[];
      if (params.format === "markdown") {
        await validateCardSourceRefsTx(sql,{cardId:card.id,actorKind:params.actorKind ?? "agent",actorSessionId:params.actorSessionId,body:params.body,existingRefs});
        refs=collectCardAttachmentRefs({request:params.body,attachments:[],items:card.items ?? [],previousRefs:existingRefs,previousItems:card.items ?? []});
      }
      const legacyRefs=await resolveCardLegacySourceRefsTx(sql,{cardId:card.id,assigneeSessionId:card.assignee_session_id,actor:params,body:params.body,format:params.format});
      refs=mergeCardSourceAttachmentRefs(refs,legacyRefs);
      await sql`INSERT INTO card_reports(id,card_id,title,format,body,session_id,attachment_refs)
        VALUES(${randomUUID()},${card.id},${params.title},${params.format},${params.body},${params.actorSessionId},${sql.json(refs)})`;
    });
  }
  async addComment(params: AddCommentParams) {
    if (params.actorKind === "agent" && params.mode === undefined && params.kind === undefined) params = { ...params, mode: "reply" };
    const existing=params.idempotencyKey ? await this.repo.getOperationByIdempotencyKey(params.idempotencyKey) : null;
    const existingCommentId=existing?.operation_type === "add_card_comment" && existing.target_kind === "card" && existing.target_id === params.cardId
      && typeof existing.payload_json.comment_id === "string" ? existing.payload_json.comment_id : null;
    const commentId=existingCommentId ?? randomUUID();
    const prepared=this.prepareAddComment(params,commentId);
    const result=await this.mutateCard(params,"add_card_comment",prepared.payload,async (sql,card,eventId,payload) => {
      return this.applyAddCommentTx(sql,card,eventId,payload,prepared.params,commentId,prepared.kind,prepared.external,prepared.reply);
    });
    const storedId=String(result.operation.payload_json.comment_id ?? commentId);
    const comment=await this.repo.getComment(params.cardId,storedId);
    if (!comment) throw new Error("Card comment was not stored");
    return comment;
  }
  async addCommentTx(
    sql:RepositorySql,
    params:AddCommentParams & {commentId:string},
    entrance:"followup"="followup",
  ):Promise<{operation:FolderOperationRow;eventId:number | null;card:CardRow;comment:CardCommentRow;previousStatus:CardStatus;questionChanged:boolean}> {
    const prepared=this.prepareAddComment(params,params.commentId);
    const payload=Object.fromEntries(Object.entries(prepared.payload).filter(([,value])=>value!==undefined));
    const card=(await sql<CardRow[]>`SELECT * FROM cards WHERE id=${params.cardId}`)[0];
    if (!card) throw Object.assign(new Error("Card not found"),{statusCode:404});
    let previousStatus:CardStatus | undefined;
    let questionChanged=false;
    const result=await this.core.mutateTx(sql,{
      folderId:card.folder_id,targetKind:"card",targetId:card.id,operationType:"add_card_comment",actor:params,
      idempotencyKey:params.idempotencyKey,reason:params.reason,payload,
      apply:async (tx,eventId) => {
        const locked=await lockTransitionCard(tx,card.id);
        if (!locked) throw Object.assign(new Error("Card not found"),{statusCode:404});
        if (params.expectedVersion!==undefined && locked.version!==params.expectedVersion)
          throw new CardVersionConflict("card",card.id,params.expectedVersion,locked.version,locked.number);
        previousStatus=locked.status;
        questionChanged=await this.applyAddCommentTx(tx,locked,eventId,payload,prepared.params,params.commentId,prepared.kind,prepared.external,prepared.reply,entrance);
      },
    });
    const savedCard=(await sql<CardRow[]>`SELECT * FROM cards WHERE id=${params.cardId}`)[0];
    if (!savedCard) throw new Error("Card was not stored");
    const comment=(await sql<CardCommentRow[]>`SELECT * FROM card_comments WHERE card_id=${params.cardId} AND id=${params.commentId}`)[0];
    if (!comment) throw new Error("Card comment was not stored");
    if (previousStatus===undefined) throw new Error("Card status was not captured");
    return {...result,card:savedCard,comment,previousStatus,questionChanged};
  }
  markCommentDelivered(cardId:string,commentId:string) { return this.repo.markCommentDelivered(cardId,commentId); }
  private async insertFirstQuestion(sql:RepositorySql,cardId:string,question:PersonalQuestion,omitAuditTitle=false) {
    const card=(await sql<CardRow[]>`SELECT * FROM cards WHERE id=${cardId}`)[0]!;
    const {previous,...fields}=question;
    const {params,questionId,payload,apply}=this.prepareQuestion({actorKind:"system",actorSessionId:null,cardId,omitAuditTitle,...fields});
    await this.core.mutateTx(sql,{folderId:card.folder_id,targetKind:"card",targetId:cardId,actor:params,
      operationType:"ask_card_question",idempotencyKey:"ask-preview:"+questionId,
      payload:{...payload,...(previous && {previous})},apply:(tx,eventId)=>apply(tx,card,eventId)});
    return questionId;
  }
  private prepareQuestion(input:Parameters<CardControlPlaneService["askQuestion"]>[0]) {
    const params=input.actorKind === "agent" ? normalizeCardQuestionText(input) : input;
    const titleIssue=cardQuestionTitleSchema.optional().safeParse(params.title).error?.issues[0];
    if (titleIssue) throw invalid(`title: ${titleIssue.message}`);
    const issues=cardQuestionInputIssues(params);
    if (issues.length) { const first=issues[0]!; throw invalid(`${first.path.join(".")}: ${first.message}`); }
    const editing=params.questionId !== undefined;
    const kind:CardQuestionKind=params.kind ?? "choice";
    const title=params.title ?? null;
    const options:(string | CardQuestionOption)[]=kind === "request" ? [{label:"했어"}] : params.options ?? [];
    const attachments=(params.attachments ?? []).map(attachment =>
      ({...attachment,label:assertShortCardText("attachments.label",attachment.label,40)}));
    const questionId=params.questionId ?? randomUUID();
    const payload:Record<string,unknown>={ text:params.text,options:cardQuestionOptionLabels(options) ?? [],
      kind,is_update:editing };
    if (title !== null) payload.title=title;
    if (attachments.length) payload.attachments=attachments;
    if (editing || params.actorKind === "system") payload.question_id=questionId;
    const apply=async (sql:RepositorySql,card:CardRow,eventId:number|null) => {
      const questions=await sql<Record<string,unknown>[]>`SELECT id,session_id,answer,withdrawn_at,attachments FROM card_questions WHERE card_id=${card.id}`;
      const stored=editing ? questions.find(question=>question.id === params.questionId) : undefined;
      const {writes}=await this.humanDecision(sql,card,{...params,type:'ASK_QUESTION',title,kind,options,attachments},params,eventId,questions,{},
        {lazy:{'formatted.question':()=>questionCardNow(card.now??null,params.text,new Date().toISOString(),params.actorSessionId)}});
      const insert=writes.find(write=>write.kind==='questionInsert');
      const update=writes.find(write=>write.kind==='questionUpdate');
      if (insert) {
        const fields=insert.fields;
        if (params.actorKind === "system") await this.closeAccessQuestionsTx(sql,card.id,"New access request");
        await sql`INSERT INTO card_questions(id,card_id,session_id,text,options,title,kind,attachments,revision,revised_at)
          VALUES(${questionId},${card.id},${fields.session_id == null ? null : String(fields.session_id)},${String(fields.text)},${sql.json((fields.options ?? []) as never)},
            ${fields.title == null ? null : String(fields.title)},${fields.kind == null ? null : String(fields.kind)},
            ${sql.json((fields.attachments ?? []) as never)},1,NULL)`;
      } else if (update) {
        const fields=update.fields;
        await sql`UPDATE card_questions SET title=${fields.title == null ? null : String(fields.title)},text=${String(fields.text)},
          options=${sql.json((fields.options ?? []) as never)},kind=${fields.kind == null ? null : String(fields.kind)},
          attachments=${sql.json((fields.attachments ?? []) as never)},revision=COALESCE(revision,1)+1,revised_at=NOW()
          WHERE id=${params.questionId} AND card_id=${card.id}`;
      } else throw new Error("Card question write intent missing");
      const storedAttachments=Array.isArray(stored?.attachments) ? stored.attachments as Record<string,unknown>[] : [];
      const refs=await linkQuestionAttachmentsTx(sql,card,params.actorSessionId ?? null,attachments,storedAttachments);
      if (refs.changed) await this.patch(sql,card,{attachment_refs:sql.json(refs.refs)},params,eventId);
      await this.patchDecisionWrites(sql,card,writes,params,eventId);
    };
    return {params,questionId,editing,payload,apply};
  }
  async askQuestion(input: CardMutationParams & { text:string; title?:string; kind?:CardQuestionKind;
    options?:(string | CardQuestionOption)[]; attachments?:CardQuestionAttachmentInput[]; questionId?:string }) {
    const {params,questionId,editing,payload,apply}=this.prepareQuestion(input);
    const result=await this.mutateCard(params,"ask_card_question",payload,apply);
    if (!result.idempotent && !editing)
      await this.notifyQuestionAsked(params.cardId,questionId,params.actorKind === "user" ? params.actorUserId : null);
    return result;
  }
  private async notifyQuestionAsked(cardId:string,questionId:string,actorUserId?:string|null) {
    try { await this.onQuestionAsked?.({cardId,questionId,...(actorUserId ? {actorUserId} : {})}); }
    catch (error) { this.warn(`카드 질문 판 게시 실패(카드 ${cardId}): ${String(error)}`); }
  }
  async answerQuestion(params: CardMutationParams & CardQuestionAnswerInput) {
    assertCardCommandEntrance('ANSWER_QUESTION',{}, {kind:params.actorKind,sessionId:params.actorSessionId});
    // 작업 기록의 answer는 저장될 답 글이다. 덧붙임 없는 선택 답은 고른 안이 곧 답이다.
    const payload:Record<string,unknown>={ question_id:params.questionId,
      answer:"option" in params && params.answer === undefined ? params.option : params.answer };
    if ("mode" in params) payload.mode=params.mode;
    if ("option" in params && params.option !== undefined) payload.option=params.option;
    let delivered:{id:string;folder:string}|undefined;
    const result=await this.mutateCard(params,"answer_card_question",payload,async (sql,card,eventId) => {
      const questions=await sql<Record<string,unknown>[]>`SELECT id,session_id,answer,withdrawn_at,options FROM card_questions WHERE card_id=${card.id}`;
      const target=questions.find(question=>question.id===params.questionId);
      const open=target !== undefined && target.answer === null && target.withdrawn_at === null;
      // Legacy label inference is only for ordinary cards. Keep typed labels as drafts here.
      const personal=await personalAnswer(sql,card,params,this.control?.checkAnswerTurn);
      const approval=await suggestionQuestion(sql,card,params.questionId);
      const {answer,selectedOption}=resolveCardQuestionAnswer(target?.options,personal && !("mode" in params)
        ? {...params,mode:"text"} : params,open);
      const {writes}=await this.humanDecision(sql,card,{...params,type:'ANSWER_QUESTION',answer,selectedOption},params,eventId,questions);
      const team=await answerTeam(sql,this.repoSql,card,params,selectedOption,answer,this,this.control?.teamDeps?.());
      if(typeof team==="object") delivered=team;
      const offer=await answerOffer(sql,this.repoSql,card,params,selectedOption,this.control?.suggestionAtom,this);
      const suggestion=await answerSuggestion(sql,card,params,this.repoSql,approval,selectedOption,this.control?.suggestionAtom);
      const fields=writes.find(write=>write.kind==='questionAnswer')!.fields;
      const rows=await sql`UPDATE card_questions SET answer=${fields.answer},selected_option=${fields.selected_option == null ? null : String(fields.selected_option)},answered_at=NOW(),answered_by=${fields.answered_by}
        WHERE id=${params.questionId} AND card_id=${card.id} AND answer IS NULL AND withdrawn_at IS NULL RETURNING id`;
      if (!rows.length) throw invalid(CARD_FAILURES.openQuestion!.message);
      await this.patchDecisionWrites(sql,card,writes,params,eventId);
      if (!personal && !suggestion && !offer && team!=="close" && !delivered) return;
      // Resolve the temporary running state before any dispatcher or observer sees it.
      if (personal?.kind==="draft") await this.insertFirstQuestion(sql,card.id,personal.draft);
      else {
        const current=(await sql<CardRow[]>`SELECT * FROM cards WHERE id=${card.id}`)[0]!;
        const actor={actorKind:"system" as const,actorSessionId:null};
        const close=await this.prepareStatus({...actor,cardId:card.id,status:"done"});
        await close.apply(sql,current,eventId,close.payload);
      }
      return personal ?? undefined;
    }).catch(async error=>{
      // A refusal rolls back the answer, so write its text-free audit after rollback.
      if(error instanceof AnswerRefusal) await recordRefusal(this.repoSql,error.entry);
      throw error;
    });
    if(delivered) await this.emitCardFrom({actorKind:"system",actorSessionId:null},delivered.id,delivered.folder)
      .catch(()=>this.warn("Could not broadcast team reply"));
    return result;
  }
  async withdrawQuestion(params: CardMutationParams & { questionId:string; reason:string }) {
    const reason=params.reason.trim();
    const length=codePointLength(reason);
    if (!length) throw invalid("철회 사유를 입력하세요");
    if (length > 200) throw invalid(`철회 사유는 200자까지입니다. 지금 ${length}자입니다`);
    return this.mutateCard(params,"withdraw_card_question",{ question_id:params.questionId,reason },async (sql,card,eventId) => {
      const questions=await sql<Record<string,unknown>[]>`SELECT id,session_id,answer,withdrawn_at FROM card_questions WHERE card_id=${card.id}`;
      const {writes}=await this.humanDecision(sql,card,{...params,type:'WITHDRAW_QUESTION',reason},params,eventId,questions);
      const fields=writes.find(write=>write.kind==='questionWithdraw')!.fields;
      const rows=await sql`UPDATE card_questions SET withdrawn_at=NOW(),withdrawn_by_session_id=${fields.withdrawn_by_session_id},withdrawal_reason=${fields.withdrawal_reason}
        WHERE id=${params.questionId} AND card_id=${card.id} AND answer IS NULL AND withdrawn_at IS NULL RETURNING id`;
      if (!rows.length) throw invalid(CARD_FAILURES.withdraw_missing!.message);
      await this.patchDecisionWrites(sql,card,writes,params,eventId);
    });
  }
  recordDispatch(params:{cardId:string;expectedVersion:number;sessionId:string;nodeId:string}) {
    const actor={actorKind:"system" as const,actorSessionId:null,...params};
    return this.mutateCard(actor,"dispatch_card",{session_id:params.sessionId,node_id:params.nodeId},async(sql,card,eventId)=>{
      await this.serverDecision(sql,card,{...params,type:'DISPATCH'},actor,eventId);
    });
  }
  resumeDispatchedCard(params:{cardId:string;expectedVersion:number;sessionId:string;nodeId?:string}) {
    const actor={actorKind:"system" as const,actorSessionId:null,...params};
    return this.mutateCard(actor,"resume_card",{session_id:params.sessionId},async(sql,card,eventId)=>{
      await this.serverDecision(sql,card,{...params,type:'RESUME_LONG_LIMIT'},actor,eventId);
    });
  }
  /** Capture both the quota owner and optional short reset under the card lock. */
  blockCardForLimit(params:{cardId:string;expectedVersion:number;sessionId:string;terminationEventId:number | null}) {
    const actor={actorKind:"system" as const,actorSessionId:null};
    return this.mutateCard({...actor,cardId:params.cardId,expectedVersion:params.expectedVersion},"set_card_status",
      {status:"blocked",blocked_kind:"limit",session_id:params.sessionId},async(sql,card,eventId)=>{
      await this.serverDecision(sql,card,{...params,type:'BLOCK_FOR_LIMIT'},actor,eventId);
    });
  }
  /** Resume only the unchanged, due short reservation, independent of session liveness. */
  resumeAuthCard(params: { cardId: string; sessionId: string }) {
    const actor = { actorKind: "system" as const, actorSessionId: null };
    return this.mutateCard({ ...actor, cardId: params.cardId }, "resume_card",
      { session_id: params.sessionId }, async (sql, card, eventId) => {
        if (card.archived || card.status !== "blocked" || card.blocked_kind !== "no_report"
            || card.now?.system?.code !== "authWait" || card.assignee_session_id !== params.sessionId) {
          throw invalid("Card is no longer waiting for this session to sign in");
        }
        const { writes } = await this.humanDecision(sql, card, { type: "SET_STATUS", status: "running" }, actor, eventId);
        await this.patchDecisionWrites(sql, card, writes, actor, eventId);
      });
  }
  resumeLimitedCard(params:{cardId:string;sessionId:string;resumeAt:string;now:number}) {
    const actor={actorKind:"system" as const,actorSessionId:null};
    return this.mutateCard({...actor,cardId:params.cardId},"resume_card",{session_id:params.sessionId,limit_resume_at:params.resumeAt},async(sql,card,eventId)=>{
      await this.serverDecision(sql,card,{...params,type:'RESUME_SHORT_LIMIT'},actor,eventId);
    });
  }
  /** 검증 대기 시각이 되어 담당을 깨운 뒤 실행 중으로 되돌린다. 새 실행이나 배정 판단이 아니다. */
  resumeVerificationCard(params:{cardId:string;sessionId:string;wakeAt:string;generation?:string|null;reason?:string|null;expectedVersion?:number}) {
    const actor={actorKind:"system" as const,actorSessionId:null};
    return this.mutateCard({...actor,cardId:params.cardId,expectedVersion:params.expectedVersion,reason:params.reason ?? "검증 대기 시각이 되어 담당을 깨웠습니다"},"resume_card",
      {session_id:params.sessionId,wake_at:params.wakeAt},async(sql,card,eventId)=>{
      await this.serverDecision(sql,card,{...params,type:'RESUME_VERIFICATION'},actor,eventId);
    });
  }
  private prepareAddComment(params:AddCommentParams,commentId:string) {
    assertCardCommandEntrance('ADD_COMMENT',{hasMode:Boolean(params.mode),requestedSpoken:params.kind==='spoken'}, {kind:params.actorKind,sessionId:params.actorSessionId});
    const external=params.actorKind === "llm";
    const reply=params.mode === "reply";
    const body=reply ? normalizeCardVisibleText(params.body) : params.body;
    const kind=external ? "comment" : params.actorKind === "agent" ? reply ? "comment" : "spoken" : params.kind ?? "comment";
    return {
      external,
      reply,
      kind,
      params:{...params,body},
      payload:{ comment_id:commentId,body,kind,
        ...(params.itemId===undefined?{}:{item_id:params.itemId}),...(params.questionId===undefined?{}:{question_id:params.questionId}),...(reply ? {author_kind:"agent",session_id:params.actorSessionId} : {}) },
    };
  }
  private async applyAddCommentTx(
    sql:RepositorySql,
    card:CardRow,
    eventId:number | null,
    payload:Record<string,unknown>,
    params:AddCommentParams,
    commentId:string,
    kind:"comment" | "spoken",
    external:boolean,
    reply:boolean,
    entrance:"direct"|"followup"="direct",
  ):Promise<boolean> {
    const questions=params.questionId===undefined?[]:await sql<Record<string,unknown>[]>`SELECT id,session_id,answer,withdrawn_at FROM card_questions WHERE card_id=${card.id}`;
    const candidates=params.questionId===undefined&&reply&&params.actorSessionId?await claimableCardSessions(sql,card.id,params.actorSessionId):[];
    const userInput=params.questionId!==undefined
      ? reply ? await hasQuestionThreadUserInputAfterLastReplyTx(sql,card.id,params.questionId) : false
      : reply&&(card.items??[]).length>0?await hasUserInputAfterLastReplyTx(sql,card.id):false;
    const {writes}=await this.humanDecision(sql,card,{...params,type:'ADD_COMMENT',entrance},params,eventId,questions,
      humanCardEvidence(candidates,params.actorSessionId,userInput),
      {lazy:{'formatted.items':()=>openCardItemFix(card.items??[],params.itemId!)}});
    const claim=writes.filter(write=>write.stage==='claim');
    if(claim.length){Object.assign(card,...claim.map(write=>write.fields));payload.claimed_assignee=true;}
    await this.patchDecisionWrites(sql,card,claim,params,eventId);
    await this.insertCommentTx(sql,card,params,{id:commentId,authorKind:reply ? "agent" : "user",
      authorId:external || reply ? null : params.actorUserId ?? null,sessionId:external ? null : params.actorSessionId,
      kind,body:params.body,itemId:params.itemId ?? null,questionId:params.questionId ?? null,alreadyDelivered:params.alreadyDelivered});
    await this.patchDecisionWrites(sql,card,writes.filter(write=>write.stage!=='claim'),params,eventId);
    const close=writes.find(write=>write.kind==='closeQuestions');
    if(close)return this.closeOpenQuestionsTx(sql,card.id,String(close.fields.withdrawal_reason));
    return false;
  }
  /** 커멘트 본문의 참조를 걷어 attachment_refs를 만들고 한 줄을 넣는다. 적용 순서는 호출자가 정한다. */
  private async insertCommentTx(sql:RepositorySql,card:CardRow,params:FolderActorParams,
    comment:{id:string;authorKind:"agent" | "user";authorId:string | null;sessionId:string | null;
      kind:"comment" | "spoken" | "note";body:string;itemId:number | null;questionId:string | null;alreadyDelivered?:boolean}) {
    const existingRefs=attachmentRefsOf(card.attachment_refs);
    await validateCardSourceRefsTx(sql,{cardId:card.id,actorKind:params.actorKind ?? "agent",actorSessionId:params.actorSessionId,body:comment.body,existingRefs});
    const legacyRefs=await resolveCardLegacySourceRefsTx(sql,{cardId:card.id,assigneeSessionId:card.assignee_session_id,actor:params,body:comment.body,format:"markdown"});
    const refs=mergeCardSourceAttachmentRefs(collectCardAttachmentRefs({request:comment.body,attachments:[],items:card.items ?? [],previousRefs:existingRefs,previousItems:card.items ?? []}),legacyRefs);
    await sql`INSERT INTO card_comments(id,card_id,author_kind,author_id,session_id,kind,body,item_id,question_id,attachment_refs,delivered_at)
      VALUES(${comment.id},${card.id},${comment.authorKind},${comment.authorId},${comment.sessionId},${comment.kind},${comment.body},${comment.itemId},${comment.questionId},${sql.json(refs)},${comment.alreadyDelivered ? new Date() : null})`;
  }
  /** 같은 idempotency_key 재시도에서 결과 보고 커멘트를 다시 만들지 않도록 기존 작업의 id를 다시 쓴다. */
  private async reportCommentId(params:CardMutationParams):Promise<string> {
    const existing=params.idempotencyKey ? await this.repo.getOperationByIdempotencyKey(params.idempotencyKey) : null;
    const stored=existing?.operation_type === "set_card_status" && existing.target_kind === "card" && existing.target_id === params.cardId
      && typeof existing.payload_json.report_comment_id === "string" ? existing.payload_json.report_comment_id : null;
    return stored ?? randomUUID();
  }
  /** 판정 결과 쓰기 뒤에 담당 세션인지 확인하고 결과 보고를 카드 커멘트로 남긴다. */
  private async insertReportCommentTx(sql:RepositorySql,card:CardRow,params:FolderActorParams,writes:DecodedCardWrite[],
    commentId:string,report:string) {
    const assigned=card.assignee_session_id === params.actorSessionId
      || writes.some(write=>write.fields.assignee_session_id === params.actorSessionId);
    if (params.actorKind !== "agent" || !params.actorSessionId || !assigned) throw invalid("결과 보고는 카드 담당 세션만 남깁니다");
    await this.insertCommentTx(sql,card,params,{id:commentId,authorKind:"agent",authorId:null,sessionId:params.actorSessionId,
      kind:"comment",body:report,itemId:null,questionId:null});
  }
  noteMissingAssignee(params:{cardId:string;expectedVersion:number}) {
    const actor={actorKind:"system" as const,actorSessionId:null,...params};
    return this.mutateCard(actor,"note_card_assignee",{blocked_detail:"담당 에이전트 없음"},async(sql,card,eventId,payload)=>{
      await this.serverDecision(sql,card,{type:'NOTE_MISSING'},actor,eventId);
    });
  }
  private async applyStatusTx(sql:RepositorySql,card:CardRow,eventId:number|null,
    params:CardMutationParams & {status:CardStatus},payload:Record<string,unknown>):Promise<DecodedCardWrite[]> {
    const command={...params,type:'BULK_SET_STATUS'} as const;
    const decision=await readRemainingCardDecision(sql,card,command,params);
    const {writes}=await this.humanDecision(sql,card,command,params,eventId,[],{}, {},decision);
    const fields=Object.assign({},...writes.filter(write=>write.kind==='card').map(write=>write.fields));
    if(fields.assignee_session_id===params.actorSessionId){
      Object.assign(card,{assignee_kind:fields.assignee_kind,assignee_session_id:fields.assignee_session_id,assignee_agent_id:null});
      payload.claimed_assignee=true;
    }
    return writes;
  }
  private async enteredTx(sql:RepositorySql,card:CardRow,from:CardStatus,params:FolderActorParams) {
    const linked:CardMaintenanceChange[]=[];
    await entered(sql,card,from,params,this.control?.presets,async ({agentId,...input})=>{
      if (agentId && input.nodeId && input.modelPreset) {
        try { this.control?.validateReviewer?.(input.nodeId,agentId,input.modelPreset); }
        catch (cause) { throw Object.assign(new Error(`Reviewer agent "${agentId}" is unavailable on ${input.nodeId}.`,{cause}),{statusCode:409}); }
      }
      const cardId=randomUUID();
      const [owner]=await sql<{email:string; team:string|null}[]>`
        SELECT u.email, CASE WHEN s.pas_kind='team' THEN s.session_id END AS team FROM cards c
        LEFT JOIN sessions s ON s.session_id=c.created_session_id AND s.created_by_user_id=c.created_by_user_id
        JOIN users u ON u.id=COALESCE(${effectiveSessionPerson(sql)},c.created_by_user_id)
        WHERE c.id=${card.id}`;
      if (!owner) throw new Error("Source card owner unavailable");
      const child=await this.createCardTx(sql,{...input,cardId,folderId:card.folder_id,...(owner.team ? {actorSessionId:owner.team,actorKind:"agent" as const} : {actorUserId:owner.email,actorKind:"system" as const,actorSessionId:null}),
        assignee:agentId?{kind:"agent",agentId}:null,automationContext:readAutomationContext(card.automation_context)});
      linked.push({result:child,committedCard:child.card,previousStatus:child.card.status,previousAssigneeSessionId:null,cardChanged:true});
      return cardId;
    });
    return linked;
  }
  private async mutateCard(params:CardMutationParams,operationType:string,payload:Record<string,unknown>,apply:(sql:RepositorySql,card:CardRow,eventId:number | null,payload:Record<string,unknown>)=>Promise<void | boolean | string | PersonalDecision>,notifyMutation=true,beforeApply?:(card:CardRow,payload:Record<string,unknown>)=>void,sessionIdToLock?:string | null) {
    const card=await this.repo.getCard(params.cardId);
    if (!card) throw Object.assign(new Error("Card not found"),{ statusCode:404 });
    const privateOffer=card.assignee_kind==="human" && (await this.repoSql`SELECT 1 FROM folder_operations
      WHERE target_kind='card' AND target_id=${card.id} AND operation_type='create_card' AND actor_kind='system' AND payload_json->'offer' IS NOT NULL`).length>0;
    const clean=Object.fromEntries(Object.entries(payload).filter(([,v])=>v !== undefined));
    // Connected apps also act as "user". Persist direct authorship while the
    // authenticated actor is available, so later runs need no audit-log lookup.
    if ((operationType==="answer_card_question" || operationType==="add_card_comment") &&
        card.external_refs?.some(ref=>ref.system==="atom" && ref.kind==="question") && isDirectPerson(params))
      clean.direct_person=true;
    let previousStatus:CardStatus | undefined,previousAssigneeSessionId:string | null | undefined,committedCard:CardRow | undefined;
    let personal:PersonalDecision|undefined;
    let deliveries:RegisteredCardNotice[]=[];
    let queueTargets: CardLinkQueueTarget[] = [];
    let linked:CardMaintenanceChange[]=[];
    let previousCard:Pick<CardRow,"now"|"title"|"archived"|"number"> | undefined;
    let applyQuestionChanged=false;
    let preflightCard:CardRow | undefined;
    const lockCard=async(sql:RepositorySql)=>{
      // Detach also locks sessions before the card.
      if (sessionIdToLock)
        await sql`SELECT session_id FROM sessions WHERE session_id=${sessionIdToLock} FOR NO KEY UPDATE`;
      const locked=await lockTransitionCard(sql,card.id);
      if (!locked) throw Object.assign(new Error("Card not found"),{ statusCode:404 });
      const ownStart=operationType === "start_card_work" && (locked.status === "running" || locked.status === "queued" || locked.status === "todo") && locked.assignee_kind === "session"
        && !!locked.assignee_session_id && locked.assignee_session_id === params.actorSessionId;
      if (params.expectedVersion !== undefined && locked.version !== params.expectedVersion && !ownStart)
        throw new CardVersionConflict("card",card.id,params.expectedVersion,locked.version,locked.number);
      return locked;
    };
    const result=await runCardMutation(card.id,params,()=>this.core.mutate({ folderId:card.folder_id,targetKind:"card",targetId:card.id,operationType,actor:privateOffer || card.external_refs?.some(r=>r.kind==="suggestion"||r.kind==="team")?{...params,omitAuditTitle:true}:params,
      idempotencyKey:params.idempotencyKey,reason:params.reason,payload:clean,
      ...(beforeApply && {preflight:async(sql:RepositorySql)=>{
        preflightCard=await lockCard(sql);
        beforeApply(preflightCard,clean);
      }}),
      apply:async (sql,eventId) => {
        const locked=preflightCard ?? await lockCard(sql);
        previousStatus=locked.status;
        previousCard={now:locked.now,title:locked.title,archived:locked.archived,number:locked.number};
        previousAssigneeSessionId=locked.assignee_session_id;
        const applied = await apply(sql,locked,eventId,clean);
        if(typeof applied==="object") personal=applied;
        applyQuestionChanged=applied===true;
        committedCard=(await sql<CardRow[]>`SELECT * FROM cards WHERE id=${card.id}`)[0];
        if(committedCard)recordReopen(clean,previousStatus,committedCard.status);
        if(locked.folder_rules && committedCard && !params.ruleDepth && previousStatus!==committedCard.status){
          linked=await this.enteredTx(sql,{...committedCard,folder_rules:locked.folder_rules},previousStatus!,params);
        }
        return typeof applied === "string" ? applied : undefined;
      },
      inTx:async(sql:RepositorySql,operation:FolderOperationRow)=>{
        if(notifyMutation)({ deliveries, queueTargets } = await registerCardNoticesTx(sql,{operation,previousStatus,previousAssigneeSessionId,committedCard,personal,
          requireSteeringAttribution: params.requireSteeringAttribution === true}));
        if(previousStatus!==undefined && committedCard){
          await emitCardStatusAutomationTx(sql as unknown as AutomationSql,{
            operationId:String(operation.id),
            previousStatus,
            card:committedCard,
            actorKind:(params.actorKind ?? "agent") as "user"|"agent"|"system"|"llm"|"rule",
            actorId:params.actorUserId ?? null,
            actorSessionId:params.actorSessionId ?? null,
            workFailure:params.workFailure ?? null,
            directPerson:clean.direct_person === true,
            operationType,
            operationPayload:operation.payload_json as Record<string, unknown>,
          });
        }
      },
      afterCommit: async () => {
        const questionChanged = applyQuestionChanged || operationType === "ask_card_question" || operationType === "answer_card_question"
          || operationType === "withdraw_card_question";
        const cardChanged = previousStatus !== committedCard?.status || previousCard?.title !== committedCard?.title
          || previousCard?.archived !== committedCard?.archived || JSON.stringify(previousCard?.now) !== JSON.stringify(committedCard?.now);
        await this.syncReportsAfterCommit(card.id,{previousStatus,previousCard,committedCard,questionChanged,cardChanged});
        if (previousCard?.archived !== committedCard?.archived)
          await this.broadcastDependents(card.id);
      } })).catch(error=>translateAssigneeConflict(this.repoSql,error,
        typeof clean.assignee_session_id === "string" ? clean.assignee_session_id : params.actorSessionId ?? card.assignee_session_id));
    if (!result.idempotent && notifyMutation) this.onMutation?.({result,previousStatus,previousTurn:previousCard?.now?.turn,previousAssigneeSessionId,committedCard,deliveries});
    if(linked.length)await this.afterCommitMaintenance(linked);
    await this.queueCardLinkTargets(queueTargets);
    return result;
  }
  private async queueCardLinkTargets(targets: CardLinkQueueTarget[]) {
    for (const { id, version } of targets) {
      try {
        await this.setCardStatus({ actorKind: "system", actorSessionId: null, ruleDepth:1, cardId: id, status: "queued", expectedVersion: version });
      } catch (error) {
        this.warn(`연결 대상 카드 ${id} 대기열 전환 실패: ${String(error)}`);
      }
    }
  }
  private async afterCommitMaintenance(changes:CardMaintenanceChange[],dependencyCards: string[] = []):Promise<void> {
    for (const change of changes) {
      if(change.linked?.length)await this.afterCommitMaintenance(change.linked);
      const cardId=change.result.operation.target_id;
      const folderId=change.result.operation.folder_id;
      try {
        await this.syncReportsAfterCommit(cardId,{previousStatus:change.previousStatus,committedCard:change.committedCard,
          questionChanged:false,cardChanged:change.cardChanged});
        const {actor_kind:actorKind,actor_session_id:actorSessionId}=change.result.operation;
        if (folderId) await this.emitCardFrom({actorKind,actorSessionId},cardId,folderId);
        if (folderId) {
          const snapshot=await this.repo.getMutationSnapshot(folderId,"card",cardId);
          if (snapshot) this.onMutation?.({result:{...change.result,eventId:change.result.eventId ?? 0,snapshot},previousStatus:change.previousStatus,
            previousAssigneeSessionId:change.previousAssigneeSessionId,committedCard:change.committedCard,deliveries:change.deliveries});
        }
      } catch (error) { this.warn(`카드 ${cardId} 정비 후처리 실패: ${String(error)}`); }
    }
    for (const { queueTargets } of changes) await this.queueCardLinkTargets(queueTargets ?? []);
    for (const id of dependencyCards) {
      if (changes.some(change => change.committedCard.id === id)) continue;
      const card = await this.repo.getCard(id);
      if (card) await this.broadcaster?.emitCardUpdated?.(card.id,card.folder_id);
    }
  }
  private emitCardFrom(actor:CardActorParams,cardId:string,folderId:string,sourceFolderId?:string):Promise<void> {
    return runCardMutation(cardId,actor,async()=>this.broadcaster?.emitCardUpdated?.(cardId,folderId),sourceFolderId);
  }
  private async broadcastDependents(cardId:string):Promise<void> {
    if (!this.broadcaster?.emitCardUpdated) return;
    for (const dependent of await dependentCards(this.repoSql,cardId))
      await this.broadcaster.emitCardUpdated(dependent.id,dependent.folder_id);
  }
  async syncReportsAfterCommit(cardId:string,change:CardReportSyncParams):Promise<void> {
    const {previousStatus,committedCard}=change;
    if (previousStatus != null && committedCard && previousStatus !== committedCard.status)
      await this.broadcastDependents(cardId);
    if (!this.reports || !committedCard) return;
    try {
      await this.reports.syncCard(cardId);
      if (previousStatus !== committedCard.status) await this.reports.recordCardTimeline(cardId);
    } catch (error) { this.warn(`PAS report sync failed after card ${cardId} committed: ${String(error)}`); }
  }
  private async closeAccessQuestionsTx(sql:RepositorySql,cardId:string,reason:string) {
    await sql`UPDATE card_questions SET withdrawn_at=NOW(),withdrawal_reason=${reason}
      WHERE card_id=${cardId} AND answer IS NULL AND withdrawn_at IS NULL AND kind='request'
      AND id::text IN (SELECT payload_json->>'question_id' FROM folder_operations
        WHERE target_kind='card' AND target_id=${cardId} AND operation_type='ask_card_question' AND actor_kind='system')`;
  }
  private async closeOpenQuestionsTx(sql:RepositorySql,cardId:string,reason:string):Promise<boolean> {
    const closed=await sql`UPDATE card_questions SET withdrawn_at=NOW(),withdrawn_by_session_id=NULL,withdrawal_reason=${reason}
      WHERE card_id=${cardId} AND answer IS NULL AND withdrawn_at IS NULL RETURNING id`;
    return closed.length>0;
  }
  private async patch(sql:RepositorySql,card:CardRow,fields:CardContentWrite,actor:FolderActorParams,eventId:number | null) {
    await patchCardContentTx(sql,card,fields,actor,eventId);
  }
  private async patchDecided(sql:RepositorySql,card:CardRow,write:DecodedCardWrite,actor:FolderActorParams,eventId:number | null,outcome?:string) {
    const agentId = write.fields.assignee_agent_id;
    if (card.status === "queued" && typeof agentId === "string" && agentId !== card.assignee_agent_id) {
      await this.control?.requireProfile?.(actor, agentId, sql);
    }
    await patchDecidedCardTx(sql,card,write,actor,eventId,outcome);
    // Ordinary, bulk and merge-source status writes all pass here with the card locked.
    const status=write.fields.status;
    if(!status || !(status==="done" || status==="cancelled" || isRunningStatus(card.status) && status!==card.status))return;
    const pending=(await sql<CardExecutionRequest[]>`SELECT * FROM card_execution_requests WHERE card_id=${card.id} AND state='pending' FOR UPDATE`)[0];
    if(pending){
      const proof=status==="cancelled"?null:await readCardExecutionRegistration(sql,pending);
      if(proof)await sql`UPDATE card_execution_requests SET state='succeeded',execution=${sql.json(proof)},result_state=COALESCE(result_state,'started'),updated_at=NOW()
        WHERE id=${pending.id} AND attempt_id=${pending.attempt_id} AND state='pending'`;
      else await sql`UPDATE card_execution_requests SET state='failed',error='카드 상태 변경으로 대기 중인 실행 요청을 종료했습니다.',updated_at=NOW()
        WHERE id=${pending.id} AND attempt_id=${pending.attempt_id} AND state='pending'`;
    }
  }
  private async serverDecision(sql:RepositorySql,card:CardRow,command:ServerCardCommand,params:FolderActorParams,eventId:number|null,payload?:Record<string,unknown>) {
    const reader=cardServerEvidenceReader(sql,card,command,params,this.control?.systemTimezone);
    const actor={kind:params.actorKind,sessionId:params.actorSessionId,userId:params.actorUserId};
    for(let count=0;count<reader.maxDecisions;count++) {
      const decision=decideCardTransition(card,[],reader.evidence(),command,actor,Date.now());
      if(decision.kind==='needsEvidence'){await reader.read(decision.stage);continue;}
      const {writes}=await this.humanDecision(sql,card,command,params,eventId,[],reader.evidence(),reader.bindings,decision);
      if(reader.evidence().claim){
        Object.assign(card,{assignee_kind:'session',assignee_session_id:params.actorSessionId,assignee_agent_id:null});
        if(payload)payload.claimed_assignee=true;
      }
      await this.patchDecisionWrites(sql,card,writes,params,eventId);
      return writes;
    }
    throw new Error('Card evidence stage bound exceeded');
  }
  private async policyDecision(sql:RepositorySql,card:CardRow,command:CardCommand,params:FolderActorParams,base:import('./state/card_decision.js').CardDecision) {
    if(base.kind!=="apply"||!card.folder_rules)return base;
    const policy=await readPolicy(sql,card,params,this.control?.presets);
    const decision=filterCardDecision(card,[],command,base,policy);
    if(decision.kind==="reject" && decision.policy)throw Object.assign(new Error(decision.policy.guidance),{
      statusCode:409,code:"CARD_RULE_DENIED",...decision.policy,allowedTransitions:await projectTransitions(sql,card,params,this.control?.presets)
    });
    return decision;
  }
  private async humanDecision(sql:RepositorySql,card:CardRow|null,command:CardCommand,params:FolderActorParams,eventId:number|null,
    questions:Record<string,unknown>[]=[],evidence:import('./state/card_decision_facts.js').CardDecisionEvidence={},bindings:Pick<CardBindingValues,'values'|'lazy'>={},chosen?:import('./state/card_decision.js').CardDecision) {
    const actor={kind:params.actorKind,sessionId:params.actorSessionId,userId:params.actorUserId};
    const at=new Date();
    const base=chosen??decideCardTransition(card,questions,evidence,command,actor,at.getTime());
    const decision=card?await this.policyDecision(sql,card,command,params,base):base;
    if(decision.kind==='reject') {
      const failure=formatCardDecisionFailure(decision.failure,{label:card?.number===null?card.id:`#${card?.number}`,status:card?.status??'',length:codePointLength('body' in command?command.body:'waitingFor' in command?command.waitingFor??'':'')});
      throw Object.assign(new Error(failure.message!),{...(failure.statusCode===null?{}:{statusCode:failure.statusCode}),...(failure.code===null?{}:{code:failure.code})});
    }
    const needsQueue=decision.actions.some(action=>Object.values(action.params?.fields??{}).some(value=>(value as {bind?:string}).bind==='queue.new'));
    const writes=decodeCardDecision(decision,{card:card??{},command,actor:{...actor,kind:params.actorKind??'agent'},now:at,eventId,
      queuePosition:needsQueue?await cardPositionTx(sql,null,null,card?.id??null):undefined,
      lazy:{'formatted.replacement':()=>assignmentChangedCardNow(at.toISOString(),params.actorSessionId),...bindings.lazy},values:bindings.values});
    return {decision,writes};
  }
  private async patchDecisionWrites(sql:RepositorySql,card:CardRow,writes:DecodedCardWrite[],params:FolderActorParams,eventId:number|null,outcome?:string) {
    for(const write of writes.filter(write=>write.kind==='card'))await this.patchDecided(sql,card,write,params,eventId,outcome);
  }
  private async lockFolder(sql:RepositorySql,folderId:string) {
    const rows=await sql`SELECT id FROM folders WHERE id=${folderId} FOR UPDATE`;
    if (!rows.length) throw Object.assign(new Error("Folder not found"),{ statusCode:404 });
  }

}
function assertCardNowAllowed(card:CardRow,params:CardMutationParams & {turn:CardNowTurn}):void {
  assertAssignedCardSession(card,params);
  if (card.status === "review" && params.turn !== "user")
    throw invalid("검수 대기 카드는 상황판을 고치지 않습니다. 검수를 기다리는 중이면 그대로 턴을 끝내고, 다시 일하려면 먼저 진행 중으로 여세요.");
  if (card.status === "done" || card.status === "cancelled" || card.status === "on_hold")
    throw invalid("완료·취소·보류 카드는 상황판을 비워 둡니다. 일을 마쳤으면 그대로 턴을 끝내고, 다시 일하려면 먼저 진행 중으로 여세요.");
}

function assertAssignedCardSession(card:CardRow,params:CardMutationParams):void {
  if (params.actorKind !== "agent" || !params.actorSessionId
    || card.assignee_kind !== "session" || card.assignee_session_id !== params.actorSessionId) {
    const assignee = card.assignee_kind === "session" && card.assignee_session_id ? ` (${card.assignee_session_id})` : "";
    throw invalid(`카드 쓰기는 현재 담당 세션만 할 수 있습니다. 담당 세션${assignee}에 전하세요.`);
  }
}
function assertNotOtherSessionAssignee(card:CardRow,params:CardMutationParams):void {
  if (params.actorKind === "agent" && card.assignee_kind === "session" && card.assignee_session_id !== params.actorSessionId)
    throw invalid("다른 세션이 담당인 카드입니다. 인계 요약, 질문, 발언 기록은 담당 세션만 씁니다.");
}
/**
 * 새 증거 ID는 생산자·등록 scope까지 검사한다. 같은 항목에 이미 저장되어 카드 ref에 남은 같은 ID/type는
 * 생산 세션이 사라진 뒤에도 유지할 수 있어야 하므로 committed와 이미지 정책만 다시 본다.
 */
async function linkItemEvidenceTx(sql:RepositorySql,card:CardRow,itemId:number,sessionId:string,evidence:readonly CardItemEvidence[] | undefined):Promise<void> {
  if (evidence === undefined) return;
  const stored=(card.items ?? []).find(item=>item.id === itemId)?.evidence ?? [];
  const keptRefIds=attachmentRefIds(attachmentRefsOf(card.attachment_refs));
  for (const proof of evidence) {
    if (proof.attachment_id === undefined) continue;
    const kept=keptRefIds.has(proof.attachment_id)
      && stored.some(old=>old.attachment_id === proof.attachment_id && old.type === proof.type);
    await assertAttachmentUseTx(sql,card,sessionId,proof.attachment_id,proof.type,kept);
  }
}
/**
 * 질문 첨부도 항목 증거와 같은 정책을 쓴다. 새 ID는 생산자·scope를 검사하고, 같은 질문에 이미
 * 저장되어 카드 ref에 남은 ID는 committed와 이미지 정책만 다시 본다. 고침에서 뺀 ID의 ref는 지우지 않는다.
 */
async function linkQuestionAttachmentsTx(sql:RepositorySql,card:CardRow,sessionId:string | null,
  attachments:readonly CardQuestionAttachmentInput[],stored:readonly Record<string,unknown>[]):Promise<{refs:AttachmentRef[];changed:boolean}> {
  const previous=attachmentRefsOf(card.attachment_refs);
  if (attachments.length === 0) return {refs:previous,changed:false};
  const keptRefIds=attachmentRefIds(previous);
  const added:AttachmentRef[]=[];
  for (const attachment of attachments) {
    if (attachment.attachment_id === undefined) continue;
    const kept=keptRefIds.has(attachment.attachment_id)
      && stored.some(old=>old.attachment_id === attachment.attachment_id && old.type === attachment.type);
    await assertAttachmentUseTx(sql,card,sessionId,attachment.attachment_id,attachment.type,kept);
    if (!keptRefIds.has(attachment.attachment_id) && !added.some(ref=>ref.attachment_id === attachment.attachment_id))
      added.push({attachment_id:attachment.attachment_id});
  }
  return {refs:[...previous,...added],changed:added.length > 0};
}
async function assertAttachmentUseTx(sql:RepositorySql,card:CardRow,sessionId:string | null,id:string,
  type:"image" | "link",kept:boolean):Promise<void> {
  if (kept) await assertKeptEvidenceUsableTx(sql,id,type);
  else await requireCardAttachmentTx(sql,card,{sessionId},id,type);
}
async function assertKeptEvidenceUsableTx(sql:RepositorySql,id:string,type:"image" | "link"):Promise<void> {
  const row=(await sql<{upload_status:string;mime_type:string}[]>`SELECT upload_status,mime_type FROM file_assets
    WHERE id=${id} AND storage_purpose='attachment' AND garbage_collected_at IS NULL LIMIT 1`)[0];
  if (!row) throw Object.assign(new Error("첨부를 찾을 수 없습니다."),{statusCode:404,code:"ATTACHMENT_NOT_FOUND"});
  if (row.upload_status !== "committed")
    throw Object.assign(new Error("아직 커밋되지 않은 첨부입니다."),{statusCode:409,code:"ATTACHMENT_NOT_COMMITTED"});
  if (type === "image" && !isRasterPreviewMimeType(row.mime_type))
    throw Object.assign(new Error("이미지 첨부가 아닙니다."),{statusCode:422,code:"ATTACHMENT_IMAGE_REQUIRED"});
}
function invalid(message:string) { return Object.assign(new Error(message),{ statusCode:422,code:"INVALID_CARD_REQUEST" }); }
/** 결과 보고는 앞뒤 공백을 걷어 본문으로 쓰고, 비었거나 2000자를 넘으면 트랜잭션 전에 거절한다. */
function reportCommentText(value:string | undefined):string | null {
  if (value === undefined) return null;
  const report=normalizeCardVisibleText(value.trim()),length=codePointLength(report);
  if (length === 0) throw invalid("report를 비워 둘 수 없습니다");
  if (length > 2000) throw invalid(`report는 2000자까지입니다. 지금 ${length}자로 ${length-2000}자 넘습니다. 결과 보고는 300~800자가 보통이니 파일, 커밋, 시험 수 같은 세부는 add_card_note로 옮기고 800자 안팎으로 다시 쓰세요`);
  return report;
}
function normalizeActorEmail(value:string): string { return value.trim().toLowerCase(); }
