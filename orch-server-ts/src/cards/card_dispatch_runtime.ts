import { VerificationWakeChanged } from "./card_verification_wait.js";
import { CardExecutionService, confirmedCommandFailure, type ExecutionInput } from "./card_execution_service.js";
import { cardExecutionSettingsRequired, cardSettingsRefusal } from "./card_execution_refusal.js";
import { PendingNodeCommandRejectedError } from "../node/pending_commands.js";
import { buildCardPrompt } from "./card_prompt.js";
import { prepareCardAttachmentInput } from "./card_attachment_paths.js";
import type { CardAttachment } from "@soulstream/wire-schema/card-attachments";
import type { AttachmentPathBinding } from "@soulstream/wire-schema/attachments";
import type { AdmittedAttachmentInput } from "../attachments/attachment_input_admission.js";
import type {
  AttachmentCommitRepository,
  OwnedAttachmentCommitService,
} from "../attachments/attachment_commit_contract.js";
import {
  createCardAttachmentSourceImport,
  type AttachmentSourceReader,
} from "../attachments/card_attachment_source_import.js";
import { AttachmentReadError, normalizeAttachmentLegacyPath } from "../attachments/attachment_read_service.js";
import { createLiveAttachmentReadRepository } from "../runtime/live_attachment_read_repository.js";
import { resolveCardSessionTarget } from "./card_session_target.js";
import { cardChangeDeliveryRegistration, cardChangeIntervenePayload, sendCardChangeOnce } from "./card_change_delivery.js";
import { registerSessionDelivery } from "../control_plane/repositories/session_delivery_relation_repository.js";
import { SessionDeliveryRepository } from "../control_plane/repositories/session_delivery_repository.js";
import type { SessionDeliveryRow } from "@soulstream/wire-schema/session-delivery";
import type { SqlClient as DeliverySqlClient } from "../control_plane/control_plane_types.js";
import { sessionDeliveryInterventionPayload } from "../session/session_delivery_intervention_payload.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import { FolderContentSqlResolver } from "../board/folder_content_sql.js";
import type { SessionCommandRouter } from "../session/session_command_router.js";
import type { SessionCommandTransportBridge } from "../session/session_command_transport.js";
import { createRecurringSession } from "../session/recurring_session_creation.js";
import { intervenePayload } from "../session/session_action_command_payloads.js";
import type { ModelPresetAvailabilityService } from "../model/model_preset_availability.js";
import type { PushNotifier } from "../push/push_notifier.js";
import type { AdminAccessProvider } from "../admin/admin_access.js";
import type { DashboardUserRepository } from "../runtime/live_dashboard_access_provider.js";
import type { SessionOwnerResolver } from "../session/session_owner.js";
import type {
  InMemorySseReplayBroadcaster,
  SessionStreamEvent,
} from "../sse/replay_broadcaster.js";
import { CardDispatcher } from "./card_dispatcher.js";
import { CardDispatchRepository } from "./card_dispatch_repository.js";
import { appendCardUpdated, createCardControlPlaneServiceProvider } from "./card_control_plane_runtime.js";
import type { AppendReportTimeline } from "../session/report_timeline_publisher.js";
import { resolveCardOwnerEmail } from "./card_question_board.js";
import {
  readCardDispatchSettings,
  updateCardDispatchSettings,
} from "./card_dispatch_settings.js";
import { CardOrchestrationRepository } from "./card_orchestration_repository.js";
import { CardOrchestrationCoordinator } from "./card_orchestration_coordinator.js";
import { CARD_LAUNCH_CALLER_FIELD } from "../system/session_review_policy.js";
import {
  readCardOrchestrationSettings,
  updateCardOrchestrationSettings,
} from "./card_orchestration_settings.js";
import { strictOrchestrationUsage } from "./orchestration_usage.js";
import type { UsageSummarySnapshot } from "../usage/usage_summary_service.js";
import type { OrchestrationCandidate } from "@soulstream/wire-schema/card-orchestration";
import { CardWorkDispatchService, type DispatchWorkActor } from "./card_work_dispatch_service.js";
import { canonicalWorkErrorDeliveryId, recordConfirmedErrorTx } from "./card_work_error_delivery.js";
import type { RepositorySql } from "./control_plane/card_types.js";
import { DEFAULT_EXECUTION_NODE_UNSET_MESSAGE, type DefaultExecutionNodeLookup } from "../settings/default_execution_node_settings.js";
import type { PublishPersistentReports } from "../session/persistent_report_service.js";

function systemCallerInfo(ownerEmail:string|null) {
  return {source:"system" as const,...(ownerEmail?{email:ownerEmail}:{})};
}

export async function createCardDispatchRuntime(options: {
  sqlResolver: LiveDbSqlResolver;
  router: SessionCommandRouter;
  bridge: SessionCommandTransportBridge;
  availability: ModelPresetAvailabilityService;
  notifier: PushNotifier;
  admin: AdminAccessProvider;
  broadcaster: InMemorySseReplayBroadcaster<SessionStreamEvent>;
  defaultExecutionNodeId: DefaultExecutionNodeLookup;
  systemTimezone?: () => string;
  isInventoryPending?: (nodeId: string) => boolean;
  warn: (message: string) => void;
  onReportsChanged?: PublishPersistentReports;
  appendTimeline?: AppendReportTimeline;
  onQuestionAsked?: (input:{cardId:string;questionId:string})=>void | Promise<void>;
  corsAllowedOrigins?: readonly string[];
  onFolderHeaderUpdated: () => Promise<void>;
  usageSnapshot: () => UsageSummarySnapshot;
  ensureSystemFolder: (input: {
    reservedId: string;
    parentFolderId: string | null;
    idempotencyKey: string;
  }) => Promise<void>;
  validateFolder: (id: string, ownerEmail: string) => Promise<boolean>;
  resolveSessionOwner: SessionOwnerResolver;
  findUserByEmail: DashboardUserRepository["findUserByEmail"];
  attachmentImport?: {
    readSource: AttachmentSourceReader;
    commits: Pick<OwnedAttachmentCommitService, "putSmall">;
    repository: Pick<AttachmentCommitRepository, "findLegacyAliasForAsset" | "insertLegacyAlias">;
  };
}) {
  const resolver = new FolderContentSqlResolver(options.sqlResolver);
  const resolveSql = () => resolver.resolveSql();
  const cardDispatchRepository = new CardDispatchRepository(resolveSql);
  const attachmentReadRepository = createLiveAttachmentReadRepository(options.sqlResolver);
  const executionCallerInfo = async (input: ExecutionInput) => {
    if (input.callerSource === "browser") return { source: "browser" as const };
    const owner = input.actor.actorKind !== "user" && input.actor.actorSessionId
      ? await options.resolveSessionOwner(input.actor.actorSessionId)
      : null;
    return systemCallerInfo(owner?.ownerEmail ?? null);
  };
  const queuedCallerInfo = async (cardId:string) =>
    systemCallerInfo(await resolveCardOwnerEmail(cardId, {
      cardCreatorActor: id => cardDispatchRepository.cardCreatorActor(id),
      findUserByEmail: options.findUserByEmail,
      resolveSessionOwner: options.resolveSessionOwner,
    }));
  const admitCardAttachmentSource = async (input: {
    cardId: string;
    sourceNodeId: string;
    attachmentPaths: string[];
  }): Promise<AdmittedAttachmentInput> => {
    const attachmentIds: string[] = [];
    const attachmentBindings: AttachmentPathBinding[] = [];
    const attachmentPaths: string[] = [];
    for (const sourcePath of input.attachmentPaths) {
      const alias = await attachmentReadRepository.getLegacyAlias(
        input.sourceNodeId,
        normalizeAttachmentLegacyPath(sourcePath),
      );
      if (alias === null) {
        attachmentPaths.push(sourcePath);
        continue;
      }
      if (alias.availability === "missing" || alias.assetId === null) {
        throw new AttachmentReadError("ATTACHMENT_SOURCE_MISSING", "Attachment source is missing", 404);
      }
      const asset = await attachmentReadRepository.getAsset(alias.assetId);
      if (asset === null || asset.storagePurpose !== "attachment") {
        throw new AttachmentReadError("ATTACHMENT_NOT_FOUND", "Attachment not found", 404);
      }
      if (asset.uploadStatus !== "committed") {
        throw new AttachmentReadError("ATTACHMENT_NOT_COMMITTED", "Attachment upload is not committed", 409);
      }
      const evidence = await attachmentReadRepository.getSqlScopeEvidence(
        { type: "card", id: input.cardId },
        asset.id,
      );
      if (evidence?.hasStoredRef !== true) {
        throw new AttachmentReadError("ATTACHMENT_ACCESS_DENIED", "Attachment access denied", 403);
      }
      attachmentIds.push(asset.id);
      attachmentBindings.push({ attachment_id: asset.id, node_id: input.sourceNodeId, path: sourcePath });
    }
    return {
      attachment_ids: [...new Set(attachmentIds)],
      attachment_paths: attachmentPaths,
      attachment_bindings: attachmentBindings,
    };
  };
  const cardAttachmentSourceImport = options.attachmentImport === undefined
    ? undefined
    : createCardAttachmentSourceImport({
        ...options.attachmentImport,
        addCardRef: async (cardId, attachmentId) => {
          const sql = await resolveSql();
          const reference = sql.json([{ attachment_id: attachmentId }]);
          const updated = await sql<Array<{ id: string }>>`
            UPDATE cards
            SET attachment_refs = attachment_refs || ${reference}::jsonb
            WHERE id = ${cardId} AND NOT (attachment_refs @> ${reference}::jsonb)
            RETURNING id
          `;
          if (updated.length > 0) return;
          const existing = await sql<Array<{ id: string }>>`
            SELECT id FROM cards WHERE id = ${cardId} LIMIT 1
          `;
          if (existing.length === 0) throw new Error("카드를 찾을 수 없습니다.");
        },
      });
  const prepareCardInput = (
    cardId: string,
    attachments: readonly CardAttachment[],
    targetNodeId: string,
    sourceSessionId?: string,
  ) =>
    prepareCardAttachmentInput(attachments, targetNodeId, {
      cardId,
      admitSource: admitCardAttachmentSource,
      ...(sourceSessionId ? { sourceSessionId } : {}),
      ...(cardAttachmentSourceImport ? { importSource: cardAttachmentSourceImport } : {}),
    });
  let dispatcher: CardDispatcher;
  const serviceProvider = createCardControlPlaneServiceProvider({
    sqlResolver: options.sqlResolver,
    broadcaster: options.broadcaster,
    defaultExecutionNodeId: options.defaultExecutionNodeId,
    systemTimezone: options.systemTimezone,
    warn: options.warn,
    onFolderHeaderUpdated: options.onFolderHeaderUpdated,
    onMutation: (change) => dispatcher.acceptMutation(change),
    onReportsChanged: options.onReportsChanged,
    appendTimeline: options.appendTimeline,
    corsAllowedOrigins: options.corsAllowedOrigins,
    onQuestionAsked: options.onQuestionAsked,
    attachmentPreparation: options.attachmentImport,
  });
  const legacyOptions: import("./card_dispatcher.js").CardDispatcherOptions = {
    repository: cardDispatchRepository,
    defaultNodeId: options.defaultExecutionNodeId,
    systemTimezone: options.systemTimezone,
    isNodeConnected: nodeId => options.router.isNodeConnected(nodeId),
    isInventoryPending: options.isInventoryPending,
    cards: serviceProvider,
    deliveryExists: async (id, acceptedOnly) => {
      const row = await new SessionDeliveryRepository(await resolveSql() as unknown as DeliverySqlClient).get(id);
      return acceptedOnly ? isAcceptedDelivery(row) : !!row;
    },
    abandonDelivery: async (deliveryId, reason) => { await new SessionDeliveryRepository(await resolveSql() as unknown as DeliverySqlClient).markUncertain(deliveryId, undefined, reason); },
    warn: options.warn,
    resolveTarget: (card, modelPreset) => {
      // Central agent identities have no default-node field; the configured card node wins, then the install default.
      const nodeId = card.node_id ?? options.defaultExecutionNodeId();
      const agentId = card.assignee_agent_id!;
      const preset = modelPreset ?? card.model_preset;
      if (!nodeId) {
        options.warn(`card ${card.id} dispatch refused: ${DEFAULT_EXECUTION_NODE_UNSET_MESSAGE}`);
        return { nodeId: "", agentId, modelPreset: preset ?? null, available: false, reason: DEFAULT_EXECUTION_NODE_UNSET_MESSAGE };
      }
      try {
        const selection = options.router.selectNodeForCreate({
          nodeId,
          profileId: agentId,
          ...(preset ? { modelPresetId: preset } : {}),
        });
        const availability = selection.modelPresetId
          ? options.availability.resolveForNode(nodeId, selection.modelPresetId)
          : null;
        return {
          nodeId,
          agentId: selection.profileId,
          modelPreset: selection.modelPresetId ?? null,
          available: availability?.available ?? true,
          reason: availability?.reason_label ?? availability?.reason ?? null,
        };
      } catch (error) {
        return {
          nodeId,
          agentId,
          modelPreset: preset ?? null,
          available: false,
          reason: String(error),
        };
      }
    },
    prepareAttachments: async (card, targetNodeId) => {
      await prepareCardInput(card.id, card.attachments ?? [], targetNodeId, card.assignee_session_id ?? undefined);
    },
    launch: async (input) => {
      const attachments = await prepareCardInput(input.cardId, input.attachments ?? [], input.nodeId, input.sessionId);
      return createRecurringSession(
        {
          router: options.router,
          bridge: options.bridge,
          modelPresetAvailability: options.availability,
        },
        {
          ...input,
          attachmentPaths: attachments.attachment_paths,
          attachmentIds: attachments.attachment_ids,
          attachmentBindings: attachments.attachment_bindings,
          callerInfo: {
            ...await queuedCallerInfo(input.cardId),
            [CARD_LAUNCH_CALLER_FIELD]: true,
          },
        },
      );
    },
    sendMessage: async (sessionId, text, admission?:{runId:string;executionToken:string;cardId:string;deliveryId?:string}, changeDelivery?:import("./card_change_notification.js").CardChangeDelivery, attachments?:readonly CardAttachment[]) => {
      const parsed = changeDelivery ? cardChangeIntervenePayload(sessionId, text, changeDelivery) : intervenePayload(sessionId, {
        text,
        ...(admission?.deliveryId ? {delivery_id:admission.deliveryId,delivery_intent:"durable_next_turn",source:"card_orchestration",relation_key:admission.deliveryId,completion_id:admission.deliveryId} : {}),
        caller_info: { source: "system" },
      });
      if (!parsed.ok) throw new Error(parsed.message);
      let admittedAttachments: AdmittedAttachmentInput | undefined;
      if (attachments?.length) {
        const session = await cardDispatchRepository.session(sessionId);
        if (!session) throw new Error("Card attachment session is missing");
        admittedAttachments = await prepareCardInput(session.card_id, attachments, session.node_id, sessionId);
      }
      const payload: typeof parsed.value = {
        ...parsed.value,
        ...(admittedAttachments?.attachment_paths.length ? { attachment_paths: admittedAttachments.attachment_paths } : {}),
        ...(admittedAttachments?.attachment_ids.length ? { attachment_ids: admittedAttachments.attachment_ids } : {}),
        ...(admittedAttachments?.attachment_bindings.length ? { attachment_bindings: admittedAttachments.attachment_bindings } : {}),
      };
      const send = async (payload: typeof parsed.value) => {
        const routed = await options.router.routeExistingSessionPendingCommand({...payload,...(admission?{orchestrationAdmission:admission}:{})});
        return options.bridge.sendPendingCommand(routed);
      };
      if (changeDelivery) {
        const sql = await resolveSql();
        const repository = new SessionDeliveryRepository(sql as unknown as DeliverySqlClient);
        let registered = changeDelivery.registeredRow;
        const verification = changeDelivery.verification;
        if (verification) {
          registered = await sql.begin(async tx => {
            const [current] = await tx`SELECT id FROM cards WHERE id=${verification.cardId}
              AND status='awaiting_verification' AND NOT archived AND assignee_session_id=${sessionId}
              AND version=${verification.version} AND wake_at=${verification.wakeAt} AND verification_exception IS NULL
              AND verification_generation IS NOT DISTINCT FROM ${verification.generation}::text FOR UPDATE`;
            if (!current) return;
            const { row, conflict } = await registerSessionDelivery(tx as unknown as DeliverySqlClient, cardChangeDeliveryRegistration(payload));
            if (conflict) throw new Error("Verification delivery identity conflict");
            return row;
          });
          if (!registered) throw new VerificationWakeChanged();
        }
        return sendCardChangeOnce(repository, payload, send, registered);
      }
      const response = await send(payload);
      if (response.status === "error" || response.type === "error")
        throw new Error(String(response.message ?? response.code));
    },
    notify: (input) => options.notifier.notifyCard(input),
  };
  const orchestrationRepository = new CardOrchestrationRepository(resolveSql);
  const orchestrationSettings = async () =>
    readCardOrchestrationSettings(await resolveSql());
  const selectOrchestrator = async (
    candidates: readonly OrchestrationCandidate[],
  ) => {
    const reasons: string[] = [];
    for (const candidate of candidates) {
      try {
        options.router.selectNodeForCreate({
          nodeId: candidate.nodeId,
          profileId: candidate.agentId,
          modelPresetId: candidate.modelPreset,
        });
        const preset = options.availability.resolveStaticForNode(
          candidate.nodeId,
          candidate.modelPreset,
        );
        const usage = strictOrchestrationUsage(
          candidate.nodeId,
          preset,
          options.usageSnapshot(),
          new Date(),
          candidate.minimumRemainingPercent,
        );
        if (usage.available) {
          const response = await options.bridge.sendPendingCommand(
            options.router.createSession({
              type: "prepare_card_orchestration_decision",
              nodeId: candidate.nodeId,
              profile: candidate.agentId,
              model_preset: candidate.modelPreset,
            }),
          );
          if (
            response.status === "ready" &&
            typeof response.instructionsRevision === "string"
          )
            return {
              candidate,
              reason: null,
              instructionsRevision: response.instructionsRevision,
            };
          reasons.push(
            `${candidate.modelPreset}: ${String(response.reason ?? response.message ?? "decision_preparation_unavailable")}`,
          );
          continue;
        }
        reasons.push(`${candidate.modelPreset}: ${usage.reason}`);
      } catch (error) {
        reasons.push(`${candidate.modelPreset}: ${String(error)}`);
      }
    }
    return {
      candidate: null,
      reason: reasons.join("; ") || "no_orchestrator_candidates",
    };
  };
  const coordinator = new CardOrchestrationCoordinator({
    repository: orchestrationRepository,
    cards: serviceProvider,
    dispatch: legacyOptions.repository,
    settings: orchestrationSettings,
    resolveTarget: legacyOptions.resolveTarget,
    resolveSessionTarget:async card=>{
      const resolved=await resolveCardSessionTarget(card,id=>legacyOptions.repository.ownerSession(id),identity=>{
        try {
          options.router.selectNodeForCreate({nodeId:identity.nodeId,profileId:identity.agentId,modelPresetId:identity.modelPreset});
          const preset=options.availability.resolveStaticForNode(identity.nodeId,identity.modelPreset);
          return strictOrchestrationUsage(identity.nodeId,preset,options.usageSnapshot(),new Date(),15);
        } catch(error) {return {available:false,reason:String(error)};}
      });
      return {nodeId:resolved.nodeId??"",agentId:resolved.agentId??"",modelPreset:resolved.modelPreset??null,available:resolved.available,reason:resolved.reason,
        ...(resolved.sessionId?{sessionId:resolved.sessionId,capacityClaimed:(await legacyOptions.repository.capacitySessionIds()).has(resolved.sessionId)}:{})};
    },
    selectOrchestrator,
    ensureFolder: async (settings) => {
      const explicit = settings.policy.sessionFolderId;
      if (explicit) {
        if (!(await options.validateFolder(explicit, settings.updatedBy)))
          throw new Error("Explicit folder missing, archived or inaccessible");
        return explicit;
      }
      const reservation = await orchestrationRepository.reserveFolder(
        settings.policy.systemFolderParentId,
      );
      if (reservation.resolved_folder_id) {
        if (
          !(await options.validateFolder(
            reservation.resolved_folder_id,
            settings.updatedBy,
          ))
        )
          throw new Error(
            "Resolved system folder missing, archived or inaccessible",
          );
        return reservation.resolved_folder_id;
      }
      const id = reservation.provision_id!;
      const parentId = reservation.provision_request!.parentFolderId;
      if (
        parentId &&
        !(await options.validateFolder(parentId, settings.updatedBy))
      )
        throw new Error(
          "System folder parent missing, archived or inaccessible",
        );
      await options.ensureSystemFolder({
        reservedId: id,
        parentFolderId: parentId,
        idempotencyKey: `card-orchestration-folder:${id}`,
      });
      await orchestrationRepository.publishFolder(id);
      return id;
    },
    launchDecision: async ({
      run,
      folderId,
      prompt,
      outputSchema,
      instructionsRevision,
    }) => {
      const response = await options.bridge.sendPendingCommand(
        options.router.createSession({
          type: "create_card_orchestration_decision",
          agentSessionId: run.session_id,
          runId: run.id,
          leaseToken: run.execution_token,
          nodeId: run.target.nodeId,
          profile: run.target.agentId,
          model_preset: run.target.modelPreset,
          folderId,
          prompt,
          outputSchema,
          instructionsRevision: instructionsRevision ?? "server-compile",
        }),
      );
      if (response.status === "error" || response.type === "error")
        throw new Error(String(response.message ?? response.code));
      return response;
    },
    launchWorker: legacyOptions.launch,
    sendMessage: legacyOptions.sendMessage,
    warn: options.warn,
  });
  dispatcher = new CardDispatcher({
    ...legacyOptions,
    orchestration: {
      enabled: () => orchestrationRepository.enabled(),
      kick: () => coordinator.kick(),
      ownsSession: (id) => orchestrationRepository.ownsSession(id),
      decisionEnded: (id) => coordinator.decisionEnded(id),
    },
  });
  const sendWorkDelivery = async (row: SessionDeliveryRow): Promise<void> => {
    const parsed = sessionDeliveryInterventionPayload(row);
    if (!parsed.ok) throw new Error(parsed.message);
    const sql = await resolveSql() as unknown as DeliverySqlClient;
    const repository = new SessionDeliveryRepository(sql);
    const send = async (payload: typeof parsed.value) => {
      const routed = await options.router.routeExistingSessionPendingCommand(payload);
      const response = await options.bridge.sendPendingCommand(routed);
      if (response.status === "error" || response.type === "error") {
        throw new PendingNodeCommandRejectedError({
          commandType: routed.command.commandType,
          requestId: routed.command.requestId,
          message: String(response.message ?? response.code ?? "Node rejected delivery"),
          response,
        });
      }
      return response;
    };
    try {
      await sendCardChangeOnce(repository, parsed.value, send, row);
    } catch (error) {
      const current = await repository.get(row.delivery_id);
      if (isAcceptedDelivery(current)) return;
      if (row.source === "card_change" && row.producer_kind === null && row.producer_id) {
        const confirmed = confirmedCommandFailure(error, row.delivery_id);
        if (confirmed) {
          const errorDelivery = await (await resolveSql()).begin(async transaction => {
            const operation = (await transaction<Array<{
              id: string;
              target_kind: string;
              target_id: string;
              operation_type: string;
              actor_kind: string;
              actor_session_id: string | null;
              idempotency_key: string | null;
            }>>`SELECT id,target_kind,target_id,operation_type,actor_kind,actor_session_id,idempotency_key
              FROM folder_operations WHERE id=${row.producer_id}`)[0];
            if (!operation || operation.target_kind !== "card" || operation.operation_type !== "add_card_comment"
              || operation.actor_kind !== "agent" || !operation.actor_session_id) return null;
            return await recordConfirmedErrorTx(transaction as unknown as RepositorySql, {
              operationId: operation.id,
              cardId: operation.target_id,
              workId: row.delivery_id,
              stage: "delivery",
              message: confirmed.message,
              failureId: confirmed.failureId,
            });
          });
          if (errorDelivery) {
            void sendWorkDelivery(errorDelivery).catch(sendError =>
              options.warn(`Confirmed card error delivery failed for ${errorDelivery.delivery_id}: ${errorMessage(sendError)}`));
          }
        }
      }
      throw error;
    }
  };
  const validateTarget = async (target: import("./card_execution_service.js").ExecutionTarget) => {
      if(!target.nodeId || !target.agentId || !target.modelPreset)
        throw cardExecutionSettingsRequired("폴더·노드·에이전트·모델을 선택한 뒤 실행하세요.",{reason:"settings_missing"});
      try{
      const selection=options.router.selectNodeForCreate({nodeId:target.nodeId,profileId:target.agentId,modelPresetId:target.modelPreset});
      options.availability.requireAvailable(target.nodeId,selection.modelPresetId!);
      return {nodeId:target.nodeId,agentId:selection.profileId,modelPreset:selection.modelPresetId!};
      }catch(error){throw cardExecutionSettingsRequired(error instanceof Error?error.message:String(error),cardSettingsRefusal(error,target));}
  };
  const executionService=new CardExecutionService({sql:await resolveSql(),cards:await serviceProvider(),
    validate: card => validateTarget({nodeId:card.node_id ?? "",agentId:card.assignee_agent_id ?? "",modelPreset:card.model_preset}),
    launch:async input=>{
      const detail=(await (await serviceProvider()).getCard(input.cardId))!;
      const folder=(await legacyOptions.repository.queued()).find(c=>c.id===input.cardId)?.folder_name
        ?? (await (await serviceProvider()).getFolder(detail.card.folder_id))!.folder.name;
      const answers=detail.questions.filter(q=>q.answer!==null).map(q=>`${String(q.text)} → ${String(q.answer)}`).join("\n");
      let prompt=buildCardPrompt({cardId:input.cardId,folderId:detail.card.folder_id,title:detail.card.title,detail,folderName:folder,request:detail.card.request,
        brief:[detail.card.brief,answers].filter(Boolean).join("\n"),comments:detail.comments.filter(c=>c.author_kind==='user'||c.author_id==='card-link').map(c=>({id:String(c.id),createdAt:c.created_at as Date,body:String(c.body)})),
        dependsOn:detail.card.dependsOn,running:await legacyOptions.repository.running()});
      const sql=await resolveSql();
      const replacement=(await sql<Array<{payload_json:Record<string,any>}>>`SELECT op.payload_json FROM card_execution_requests r
        JOIN folder_operations op ON r.idempotency_key='dispatch-work-replace:'||op.id
        WHERE r.id=${input.requestId} AND r.card_id=${input.cardId} AND r.session_id=${input.sessionId}
          AND op.operation_type='execute_card' AND op.target_id=r.card_id AND op.payload_json->>'dispatch_kind'='replace_assignee'`)[0];
      if(replacement){
        const payload=replacement.payload_json, old=payload.previous_assignee;
        const sessions=await sql<Array<{session_id:string;agent_id:string;node_id:string;status:string;caller_session_id:string|null}>>`
          SELECT session_id,agent_id,node_id,status,caller_session_id FROM sessions WHERE card_id=${input.cardId} ORDER BY created_at,session_id`;
        const members=sessions.map(s=>`- ${s.session_id} / ${s.agent_id} / ${s.node_id} / ${s.status} / 부른 세션: ${s.caller_session_id ?? "없음"}`).join("\n");
        prompt=`[카드 담당 교체] 이 세션은 카드 #${detail.card.number} 「${detail.card.title}」의 새 담당이다. 이전 담당 세션 ${old.session_id}(${old.agent_id}, ${old.node_id}, 상태 ${old.status})가 이어 가지 못해 교체되었다.\n\n요청 원문:\n${payload.request}\n\n인계 요약:\n${payload.brief}\n\n착수 전에 get_card로 확인 항목, 상황판, 노트, 커멘트, 질문, 연결 세션을 읽고, 이전 담당의 진행은 get_session_summary와 list_session_events로 확인한 뒤 이어 간다. 이전 담당이 띄운 이 카드의 하위 세션은 이제 이 세션의 하위 세션이며 완료 보고도 이 세션으로 온다.\n\n카드에 소속된 다른 세션:\n${members}\n\n${prompt}`;
      }
      const attachments=await prepareCardInput(input.cardId,detail.card.attachments??[],input.target.nodeId,input.sessionId);
      return createRecurringSession({router:options.router,bridge:options.bridge,modelPresetAvailability:options.availability},
        {sessionId:input.sessionId,prompt,cardId:input.cardId,folderId:input.target.folderId!,...input.target,
          attachmentPaths:attachments.attachment_paths,attachmentIds:attachments.attachment_ids,
          attachmentBindings:attachments.attachment_bindings,callerInfo:{
            ...await executionCallerInfo(input),
            [CARD_LAUNCH_CALLER_FIELD]:true,
          }});
    },
    ensure:async input=>{
      const detail=(await (await serviceProvider()).getCard(input.cardId))!;
      const attachments=await prepareCardInput(input.cardId,detail.card.attachments??[],input.target.nodeId,input.sessionId);
      const routed=await options.router.routeExistingSessionPendingCommand({type:"ensure_session_running",agentSessionId:input.sessionId,
        text:`카드 「${detail.card.title}」를 이어서 수행하세요.`,delivery_id:`card-execution:${input.requestId}`,
        attachment_paths:attachments.attachment_paths,
        ...(attachments.attachment_ids.length?{attachment_ids:attachments.attachment_ids}:{}),
        ...(attachments.attachment_bindings.length?{attachment_bindings:attachments.attachment_bindings}:{}),
        caller_info:await executionCallerInfo(input)});
      const result=await options.bridge.sendPendingCommand(routed);
      if(result.status==='error' || result.type==='error')throw new PendingNodeCommandRejectedError({
        commandType:routed.command.commandType,requestId:routed.command.requestId,
        message:String(result.message??result.code??"Node rejected ensure_session_running"),response:result,
      });
      if(!result.execution || !['started','already_running'].includes(String(result.state)))throw new Error("실행 등록 결과를 확인하지 못했습니다.");
      return result as unknown as {state:"started"|"already_running";execution:import("./card_work_lifecycle.js").CardWorkExecution};
    },
    onConfirmedFailureTx: async (sql, request, failure) => {
      const executionKeyPrefix = request.idempotency_key.startsWith("dispatch-work-replace:") ? "dispatch-work-replace:" : "dispatch-work-execution:";
      if (!request.idempotency_key.startsWith(executionKeyPrefix)) return null;
      const operationId = request.idempotency_key.slice(executionKeyPrefix.length);
      if (!operationId) return null;
      const operation = (await sql<Array<{
        id: string;
        target_kind: string;
        target_id: string;
        operation_type: string;
        actor_kind: string;
        actor_session_id: string | null;
        idempotency_key: string | null; payload_json:Record<string,unknown>;
      }>>`SELECT id,target_kind,target_id,operation_type,actor_kind,actor_session_id,idempotency_key,payload_json
        FROM folder_operations WHERE id=${operationId}`)[0];
      const stage = request.mode === "create" ? "launch" : request.mode === "resume" ? "restart" : null;
      if (!stage || !operation || request.idempotency_key !== `${executionKeyPrefix}${operation.id}`
        || operation.target_kind !== "card" || operation.target_id !== request.card_id
        || !(operation.operation_type === "create_card" && executionKeyPrefix === "dispatch-work-execution:"
          || operation.operation_type === "execute_card" && executionKeyPrefix === "dispatch-work-replace:" && operation.payload_json.dispatch_kind === "replace_assignee") || operation.actor_kind !== "agent"
        || !operation.actor_session_id) return null;
      return await recordConfirmedErrorTx(sql as unknown as RepositorySql, {
        operationId: operation.id,
        cardId: request.card_id,
        workId: request.id,
        stage,
        message: failure.message,
        failureId: failure.failureId,
      });
    },
    onConfirmedFailureCommitted: row => {
      void sendWorkDelivery(row).catch(error =>
        options.warn(`Confirmed card error delivery failed for ${row.delivery_id}: ${errorMessage(error)}`));
    },
  });
  const workDispatchServiceProvider = async (authorizeFolder: (folderId: string, actor: DispatchWorkActor) => Promise<void>) =>
    new CardWorkDispatchService({
      sql: await resolveSql(),
      cards: await serviceProvider(),
      execution: executionService,
      isNodeConnected: nodeId => options.router.isNodeConnected(nodeId),
      validateTarget,
      authorizeFolder,
      sendDelivery: sendWorkDelivery,
      emitCardUpdated: async (cardId, folderId) => {
        await appendCardUpdated(options, await serviceProvider(), cardId, folderId, { actorKind: "agent" });
      },
      warn: options.warn,
    });
  const kickPendingWorkForNode = async (nodeId: string): Promise<void> => {
    await executionService.observePendingForNode(nodeId, options.warn);
    const service = await workDispatchServiceProvider(async () => {
      throw new Error("Automated work recovery cannot authorize a new dispatch");
    });
    await service.kickPendingForNode(nodeId);
  };
  const kickCanonicalWorkError = async (sessionId: string, eventId: number): Promise<void> => {
    try {
      const deliveryId = canonicalWorkErrorDeliveryId(sessionId, eventId);
      const row = await new SessionDeliveryRepository(await resolveSql() as unknown as DeliverySqlClient).get(deliveryId);
      if (row) await sendWorkDelivery(row);
    } catch (error) {
      options.warn(`Canonical card error delivery failed for ${sessionId}/${eventId}: ${errorMessage(error)}`);
    }
  };
  return {
    dispatcher,
    serviceProvider,
    githubVerificationWaits: () => cardDispatchRepository.githubVerificationWaits(),
    reportGithubVerification: async (pr: Parameters<typeof cardDispatchRepository.reportGithubVerification>[0]) => {
      const matched = await cardDispatchRepository.reportGithubVerification(pr, new Date());
      if (matched) await dispatcher.checkVerificationWaits();
      return matched;
    },
    executionServiceProvider:async()=>executionService,
    workDispatchServiceProvider,
    sendWorkDelivery,
    kickPendingWorkForNode,
    kickCanonicalWorkError,
    authorizeWorker:(input:Parameters<CardOrchestrationRepository["authorizeWorker"]>[0])=>orchestrationRepository.authorizeWorker(input),
    authorizeDecision: (
      input: Parameters<CardOrchestrationRepository["authorize"]>[0],
    ) => orchestrationRepository.authorize(input),
    orchestrationSettingsRoutes: {
      get: orchestrationSettings,
      put: async (
        input: Parameters<typeof updateCardOrchestrationSettings>[1],
      ) => {
        const result = await updateCardOrchestrationSettings(
          await resolveSql(),
          input,
        );
        void dispatcher.dispatch();
        return result;
      },
      readStatus: () => orchestrationRepository.status(),
    },
    settingsRoutes: {
      ...options.admin,
      get: async () => readCardDispatchSettings(await resolveSql()),
      put: async (input: Parameters<typeof updateCardDispatchSettings>[1]) => {
        const result = await updateCardDispatchSettings(
          await resolveSql(),
          input,
        );
        void dispatcher.dispatch();
        return result;
      },
    },
  };
}

function isAcceptedDelivery(row: SessionDeliveryRow | null): boolean {
  return !!row && (row.state === "queued" || row.state === "delivered" || row.aggregate_state === "consumed");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
