import type { AdmittedAttachmentInput } from "../attachments/attachment_input_admission.js";
import { accessQuestion, accessRefusal, type AccessContext } from "./card_access_question.js";
import { CARD_EXECUTION_START_TIMEOUT_MS } from "./card_execution_service.js";
import { CardVersionConflict } from "./control_plane/card_models.js";
import { VerificationWakeChanged } from "./card_verification_wait.js";
import type { CardAttachment } from "@soulstream/wire-schema/card-attachments";
import { hasPendingSessionModelFallback } from "@soulstream/wire-schema/model-preset-fallbacks";
import { isExplicitSessionStop } from "@soulstream/wire-schema/session-stop";
import { recoveryDeliveryId, resumeInterruptedCards } from "./card_interruption_recovery.js";
import { cardAttachmentPaths } from "./card_attachment_paths.js";
import { blockAssigneeError, isAssigneeError, isRecoverableAssigneeInterruption } from "./card_assignee_error.js";
import { classifyWorkFailure } from "../automation/work_failure.js";
import { cardQuestionDeliveryTarget, type CardChangeDelivery } from "./card_change_notification.js";
import type { CardNoticeKind, RegisteredCardNotice } from "./card_notice_registration.js";
import { buildCardStatusReminder, buildStalledAction, buildOwnerSilentAction, hasLiveWork, isRunningStatus, STALLED_BLOCK_TARGET, MAX_REMINDERS_PER_TICK, type CardReminderFacts } from "./card_status_reminder.js";
import { type LimitResumeOwner } from "./card_limit_auto_resume.js";
import { randomUUID } from "node:crypto";
import type { NodeRegistryEvent } from "../node/registry_types.js";
import { PendingNodeCommandRejectedError, PendingNodeCommandTimeoutError } from "../node/pending_commands.js";
import { isTerminalSessionStatus } from "../session/session_status.js";
import { isUsageLimitTermination } from "../session/session_limit_termination.js";
import { buildCardPrompt, buildCardStatus, buildCardChildSessions } from "./card_prompt.js";
import { mayMeetDependency, newlyMeetsDependency } from "./card_dependency_release.js";
import type { CardControlPlaneService, CardMutationChange } from "./card_control_plane_service.js";
import type { CardDispatchRepository, DispatchCard } from "./card_dispatch_repository.js";
import { resolvePooledDispatchTarget } from "./card_dispatch_pool.js";
import type { CardRow } from "./control_plane/card_types.js";
export type CardTarget = {
    sessionId?: string;
    capacityClaimed?: boolean;
    nodeId: string;
    agentId: string;
    modelPreset: string | null;
    available: boolean;
    freshUsage?: boolean;
    claudePool?: boolean;
    reason: string | null;
};
export type CardLaunch = {
    sessionId: string;
    cardId: string;
    prompt: string;
    nodeId: string;
    agentId: string;
    modelPreset: string | null;
    folderId: string;
    attachments?: CardAttachment[];
};
export type CardNotification = {
    nodeId: string;
    cardId: string;
    folderId: string;
    title: string;
    kind: "question" | "review" | "blocked" | "user_turn";
    assigneeUserId?: string;
    assigneeSessionId?: string;
    actorUserId?: string;
    operationId?: string;
    question?: string;
};
export type CardDispatcherOptions = {
    repository: CardDispatchRepository;
    cards: () => Promise<CardControlPlaneService>;
    refreshClaudePool?: (node: string, preset: string) => Promise<void>;
    lastCredentialChange?: (node: string) => number | undefined;
    resolveTarget: (card: CardRow, modelPreset?: string | null) => CardTarget;
    accessContext?: (card: CardRow, target: CardTarget) => Promise<AccessContext>;
    launch: (input: CardLaunch) => Promise<unknown>;
    sendMessage: (sessionId: string, text: string, changeDelivery?:CardChangeDelivery, attachments?:readonly CardAttachment[]) => Promise<void>;
    prepareAttachments?: (card: CardRow, targetNodeId: string) => Promise<AdmittedAttachmentInput>;
    deliveryExists: (deliveryId: string, acceptedOnly?: boolean) => Promise<boolean>;
    abandonDelivery: (deliveryId: string, reason: string) => Promise<void>;
    notify: (input: CardNotification) => Promise<unknown>;
    defaultNodeId: import("../settings/default_execution_node_settings.js").DefaultExecutionNodeLookup;
    systemTimezone?: () => string;
    warn: (message: string) => void;
    now?: () => number;
    isInventoryPending?: (nodeId: string) => boolean;
    isNodeConnected?: (nodeId: string) => boolean;
    isNodeSaturated?: (nodeId: string) => boolean;
    pickLeastLoadedNode?: (candidateNodeIds: readonly string[]) => string | undefined;
};
const VERIFICATION_WAKE_GRACE_MS = 5 * 60_000;
/** One selection seam; the director's global queue is the only scheduling policy. */
export function pickNextCard(cards: readonly DispatchCard[], occupancy: Record<string, number>, concurrency: Record<string, number>, resolveNode: (card: DispatchCard) => string, isNodeSaturated?: (nodeId: string) => boolean): DispatchCard | undefined {
    return cards.find(card => card.assignee_kind !== "human" && !!card.assignee_agent_id
        && (occupancy[resolveNode(card)] ?? 0) < (concurrency[resolveNode(card)] ?? concurrency.default!)
        && !isNodeSaturated?.(resolveNode(card)));
}
export class CardDispatcher {
    private pending: Promise<void> = Promise.resolve();
    private paused = false;
    private lastLimitCheck = 0;
    constructor(private readonly options: CardDispatcherOptions) { }
    private enqueue(work: () => Promise<void>): Promise<void> {
        if (this.paused) return Promise.resolve();
        this.pending = this.pending.then(work).catch(error => this.options.warn(`card dispatch: ${String(error)}`));
        return this.pending;
    }
    async drain(): Promise<void> { let previous; do {
        previous = this.pending;
        await previous;
    } while (previous !== this.pending); }
    /** Closes the queue to new work without waiting for in-flight work; pause() adds the drain. */
    fence(): void { this.paused = true; }
    async pause(): Promise<void> { this.fence(); await this.drain(); }
    resume(): void { this.paused = false; }
    dispatch(): Promise<void> { return this.enqueue(() => this.dispatchOnce()); }
    checkLimits(): Promise<void> { return this.enqueue(async () => { await this.resumeAutoLimits(); await this.wakeAwaitingVerifications(this.options.now?.() ?? Date.now()); await this.resumeLimits(); await this.resumeAuth(); await this.dispatchOnce(); }); }
    async tick(): Promise<void> {
        await this.enqueue(() => resumeInterruptedCards(this.options));
        const now = this.options.now?.() ?? Date.now();
        if (now - this.lastLimitCheck < 60000)
            return;
        this.lastLimitCheck = now;
        await this.checkLimits();
        await this.enqueue(() => this.checkReminders());
    }
    accept(events: readonly NodeRegistryEvent[]): void {
        for (const event of events) {
            if (event.type !== "node_session_session_updated" || event.committedIngress !== true)
                continue;
            const data = event.data;
            const nested = data.session as Record<string, unknown> | undefined;
            const id = data.agentSessionId ?? data.agent_session_id ?? data.sessionId ?? data.session_id ?? nested?.agentSessionId ?? nested?.agent_session_id;
            if (typeof id === "string")
                void this.sessionEnded(id);
        }
    }
    sessionEnded(sessionId: string): Promise<void> {
        return this.enqueue(async () => {
            await this.blockAssigneeErrors(sessionId);
            await this.checkReminders(sessionId);
            for (const work of await this.options.repository.endedWork(sessionId)) {
              if (!isUsageLimitTermination(work.terminal_session)) continue;
              // 일반 세션 모델 대체 pending이면 다음 세대가 이어받으므로 막힘으로 다루지 않는다.
              if (hasPendingSessionModelFallback(work.metadata)) continue;
              const cards=await this.options.cards(),detail=await cards.getCard(work.card_id);
              const owner=await this.options.repository.ownerSession(sessionId);
              if (detail?.card.status === "running" && detail.card.assignee_session_id === sessionId && owner)
                await this.blockForLimit(detail.card, owner);
            }
            await this.reconcileTerminal(sessionId);
            await this.dispatchOnce();
        });
    }
    private async blockAssigneeErrors(sessionId: string): Promise<void> {
        const owner = await this.options.repository.ownerSession(sessionId);
        if (!owner || !isAssigneeError(owner)) return;
        for (const work of await this.options.repository.endedWork(sessionId)) {
            if (!isAssigneeError(work.terminal_session) || hasPendingSessionModelFallback(work.metadata)) continue;
            const cards = await this.options.cards(), detail = await cards.getCard(work.card_id);
            if (detail?.card.status === "running" && detail.card.assignee_session_id === sessionId)
                await this.blockUnlessRecoverable(cards, detail.card, work.terminal_session, sessionId);
        }
        const linked = await this.options.repository.session(sessionId);
        // 직접 지정된 담당은 sessions.card_id가 없거나 다른 카드를 가리킬 수 있다.
        const session = await this.options.repository.assigneeErrorSession(sessionId) ?? linked;
        if (!session || !isAssigneeError(session) || hasPendingSessionModelFallback(session.metadata)) return;
        const cards = await this.options.cards(), detail = await cards.getCard(session.card_id);
        if (!detail || detail.card.status !== "running" || detail.card.assignee_session_id !== sessionId) return;
        if (await this.options.repository.hasExplicitWork(session.card_id)) return;
        await this.blockUnlessRecoverable(cards, detail.card, session, sessionId);
    }
    private async blockUnlessRecoverable(cards: CardControlPlaneService, card: CardRow, session: Readonly<Record<string, unknown>>, sessionId: string): Promise<void> {
        if (!(await this.options.repository.terminationReceivedAfterStatus(card.id, sessionId, Number(session.termination_event_id)))) return;
        if (isRecoverableAssigneeInterruption(session)
            && await this.options.repository.recoveryDeliveryState(sessionId, recoveryDeliveryId(card.id, sessionId)) !== "exhausted") return;
        await blockAssigneeError(cards, card, session, this.options.warn, undefined, classifyWorkFailure(session));
    }
    acceptMutation(change: CardMutationChange): void {
        if (change.result.idempotent)
            return;
        void this.enqueue(() => this.handleMutation(change));
    }
    private async checkReminders(endedRootId?: string): Promise<void> {
        try {
            if (endedRootId) {
                const session = await this.options.repository.ownerSession(endedRootId);
                if (!isTerminalSessionStatus(session?.status ?? undefined)) return;
            }
            const now = this.options.now?.() ?? Date.now();
            if(!endedRootId) await (await this.options.cards()).expirePendingRequests?.(now,this.options.warn);
            let sent = 0;
            for (const facts of await this.options.repository.reminderFacts(now, endedRootId)) {
                if (!endedRootId && sent >= MAX_REMINDERS_PER_TICK) break;
                try {
                    if (endedRootId && facts.rootSessionId === endedRootId && facts.rootTerminationReason === "auth_required"
                        && facts.cardStatus === "running" && facts.unclaimed && facts.rootEndedAfterStatus) {
                        if (facts.pendingModelFallback) continue;
                        if (!facts.activeDescendants && !hasLiveWork(facts)) {
                            await this.handleUnclaimedAuthFailure(facts);
                            continue;
                        }
                    }
                    if (await this.remindCard(facts, endedRootId !== undefined, now)) sent++;
                } catch (error) { this.options.warn(`card ${facts.cardId} reminder delivery failed: ${String(error)}`); }
            }
        } catch (error) { this.options.warn(`card reminder check failed: ${String(error)}`); }
    }
    private async handleUnclaimedAuthFailure(facts: CardReminderFacts): Promise<void> {
        const owner = await this.options.repository.ownerSession(facts.rootSessionId);
        if (!owner || owner.termination_reason !== "auth_required" || hasPendingSessionModelFallback(owner.metadata)) return;
        const cards = await this.options.cards();
        const card = (await cards.getCard(facts.cardId))?.card;
        if (!card || card.version !== facts.cardVersion || card.status !== "running" || card.assignee_session_id) return;
        if (owner.node_id && owner.model_preset) {
            try {
                await this.options.refreshClaudePool?.(owner.node_id, owner.model_preset);
            } catch (error) {
                this.options.warn(`Claude pool refresh failed: ${String(error)}`);
            }
            const target = this.options.resolveTarget({ ...card, node_id: owner.node_id }, owner.model_preset);
            if (!target.available) {
                await cards.setCardStatus({ actorKind: "system", actorSessionId: null, cardId: card.id,
                    status: "queued", expectedVersion: facts.cardVersion,
                    liveness: { now: this.options.now?.() ?? Date.now(), root: facts.rootSessionId,
                        terminationEventId: facts.rootTerminationEventId } });
                return;
            }
        }
        await blockAssigneeError(cards, card, owner, this.options.warn);
    }
    /** 기존 상태 리마인더를 먼저 보내고, 이미 나갔으면 담당 무응답(owner_silent) 판정으로 넘어간다. */
    private async remindCard(facts: CardReminderFacts, rootEnded: boolean, now: number): Promise<boolean> {
        if (facts.cardStatus === "running" && isRecoverableAssigneeInterruption({
            status: facts.rootStatus, termination_reason: facts.rootTerminationReason,
            termination_detail: facts.rootTerminationDetail, termination_event_id: facts.rootTerminationEventId,
        })) return false;
        if(!rootEnded && isRunningStatus(facts.cardStatus) && !hasLiveWork(facts) && facts.rootTerminationReason!=="limit_hit"){
            const assigneeError = isAssigneeError({status:facts.rootStatus,termination_reason:facts.rootTerminationReason,termination_event_id:facts.rootTerminationEventId});
            const detail = facts.rootStatus==="missing" && facts.statusGraceElapsed ? "담당 세션 없이 실행 중 상태가 유지되어 중단되었습니다."
                : isTerminalSessionStatus(facts.rootStatus) && facts.rootTerminationReason==="killed" && isExplicitSessionStop(facts.rootTerminationDetail) ? "담당 세션이 중단되어 작업이 멈췄습니다."
                : assigneeError ? "담당 세션이 오류로 끝났습니다." : null;
            if (detail) {
                if (!facts.rootEndedAfterStatus && assigneeError) {
                    if (now - Math.floor(Number(facts.statusEpochUs) / 1000) < CARD_EXECUTION_START_TIMEOUT_MS) return false;
                    return this.blockSilentOwner(facts, "담당 세션 재개가 확인되지 않았습니다.", "stalledNoReport");
                }
                if (facts.rootSessionId && (!facts.rootEndedAfterStatus || !facts.lastRootTurnEndedAt
                    || now - facts.lastRootTurnEndedAt.getTime() < CARD_EXECUTION_START_TIMEOUT_MS)) return false;
                return this.blockSilentOwner(facts, detail, "stalledNoReport");
            }
        }
        const reminder = buildCardStatusReminder(facts, rootEnded);
        if (reminder && !reminder.deliveryId.includes(":stalled:") && !(await this.options.deliveryExists(reminder.deliveryId))) {
            await this.options.sendMessage(reminder.sessionId, reminder.text, reminder);
            return true;
        }
        const stalled = buildStalledAction(facts);
        if (stalled?.kind === "block") return await this.blockSilentOwner(facts, stalled.blockedDetail, "stalledNoReport");
        if (stalled?.kind === "wake" && !(await this.options.deliveryExists(stalled.reminder.deliveryId))) {
            await this.options.sendMessage(stalled.reminder.sessionId, stalled.reminder.text, stalled.reminder);
            return true;
        }
        if (facts.pendingModelFallback) return false;
        const ownerSilent = buildOwnerSilentAction(facts, now, this.options.systemTimezone?.() ?? "UTC");
        if (!ownerSilent) return false;
        if (ownerSilent.kind === "block") return await this.blockSilentOwner(facts, ownerSilent.blockedDetail, "ownerSilent");
        if (await this.options.deliveryExists(ownerSilent.reminder.deliveryId)) return false;
        await this.options.sendMessage(ownerSilent.reminder.sessionId, ownerSilent.reminder.text, ownerSilent.reminder);
        return true;
    }
    private async blockSilentOwner(facts: CardReminderFacts, blockedDetail: string, code: "ownerSilent" | "stalledNoReport"): Promise<boolean> {
        const cards = await this.options.cards();
        try {
            await cards.setCardStatus({ actorKind: "system", actorSessionId: null, cardId: facts.cardId, ...STALLED_BLOCK_TARGET,
                blockedDetail, expectedVersion: facts.cardVersion, liveness:{now:this.options.now?.()??Date.now(),root:facts.rootSessionId,terminationEventId:facts.rootTerminationEventId} });
        } catch (error) {
            // expectedVersion이 어긋나면 이번 주기는 건너뛰고 다음 주기에 다시 판정한다.
            this.options.warn(`card ${facts.cardId} owner silent block skipped: ${String(error)}`);
            return false;
        }
        try {
            await cards.updateCardNow({ actorKind: "system", actorSessionId: null, cardId: facts.cardId,
                now: blockedDetail, turn: "outside", system: { code } });
        } catch (error) { this.options.warn(`card ${facts.cardId} owner silent board reason failed: ${String(error)}`); }
        return true;
    }
    private async handleMutation(change: CardMutationChange): Promise<void> {
        const {result,previousStatus}=change;
        const op = result.operation;
        const cards = await this.options.cards();
        const detail = await cards.getCard(op.target_id);
        if (!detail)
            return;
        const card = detail.card;
        const payload = op.payload_json;
        const notices = change.deliveries ?? [];
        const send = (...kinds: CardNoticeKind[]) => this.deliverNotices(cards, card, notices.filter(notice => kinds.includes(notice.kind)));
        await send("comment", "state", "question-comment");
        if (op.operation_type === "set_card_status" && previousStatus !== "review" && payload.status === "review")
            await this.notify(card, "review", op.actor_kind === "user" ? op.actor_user_id : null, op.id);
        if (op.operation_type === "set_card_status" && previousStatus !== "blocked" &&
            payload.status === "blocked" && card.status === "blocked" && card.blocked_kind !== "limit" &&
            // Board notices already account for session connections and folder permissions.
            !(card.blocked_kind === "no_report" && notices.some(notice => notice.kind === "board")))
            await this.notify(card, "blocked", op.actor_kind === "user" ? op.actor_user_id : null, op.id);
        if (op.operation_type === "update_card_now" && change.previousTurn !== "user" && payload.turn === "user" &&
            card.now?.turn === "user" && card.status !== "review" && card.status !== "blocked")
            await this.notify(card, "user_turn", op.actor_kind === "user" ? op.actor_user_id : null, op.id);
        if (op.operation_type === "answer_card_question") {
            await send("answer", "personal-answer");
            const q = detail.questions.find(q=>q.id === payload.question_id);
            // 전달 대상은 배달 시점 카드의 현재 담당이다. 담당이 있으면 질문을 만든 옛 세션으로 되돌아가지 않는다.
            const answerTargetSessionId=q
                ? cardQuestionDeliveryTarget(card,{session_id:typeof q.session_id === "string" ? q.session_id : null}) : null;
            const answerTarget=answerTargetSessionId && !detail.detachedSessions?.some(s=>s.session_id===answerTargetSessionId) ? await this.options.repository.ownerSession(answerTargetSessionId) : null;
            const autoResumed=previousStatus === "blocked" && change.committedCard?.status === "running";
            if (autoResumed && !answerTarget) {
                const latest=await cards.getCard(card.id);
                if (latest?.card.status === "running" && latest.card.version === change.committedCard!.version)
                    await cards.setCardStatus({ actorKind: "system", actorSessionId: null, cardId: card.id, status: "queued", expectedVersion: latest.card.version });
            }
        }
        const settings = mayMeetDependency(previousStatus, card.status) ? await this.options.repository.settings() : null;
        const released = settings !== null && newlyMeetsDependency(previousStatus!, card.status, settings.reviewMeetsDependency);
        const registered = op.operation_type === "set_card_status" && payload.verification_condition
            && card.status === "awaiting_verification";
        if (released || registered)
            await this.wakeAwaitingVerifications(this.options.now?.() ?? Date.now());
        if (released && settings.startReleasedDependents) {
            const ids = new Set((await this.options.repository.dependents(card.id)).map(item => item.id));
            const occupancy = await this.options.repository.occupancy();
            for (const waiting of await this.options.repository.queued()) {
                if (!ids.has(waiting.id) || waiting.assignee_kind === "human" || !waiting.assignee_agent_id) continue;
                const target = resolvePooledDispatchTarget({
                    card: waiting, settings, occupancy,
                    resolveTarget: candidate => this.options.resolveTarget(candidate),
                    isNodeSaturated: this.options.isNodeSaturated,
                    pickLeastLoadedNode: this.options.pickLeastLoadedNode,
                });
                if (target.available && !this.options.isNodeSaturated?.(target.nodeId)) await this.dispatchCard(waiting,target);
            }
        }
        await send("dependencies-met");
        if (released || card.status === "queued" || op.operation_type === "reorder_card_queue" || op.operation_type === "answer_card_question" || (previousStatus !== "review" && card.status === "review"))
            await this.dispatchOnce();
        await send("board");
    }
    private async deliverNotices(cards: CardControlPlaneService, card: CardRow, notices: readonly RegisteredCardNotice[]): Promise<void> {
        for (const notice of notices) {
            try {
                if (notice.kind === "board" && await this.options.deliveryExists(notice.delivery.deliveryId, true)) continue;
                const attachments = notice.kind === "personal-answer" || notice.kind === "board" || notice.kind === "dependencies-met" ? undefined : card.attachments;
                if (attachments?.length) await this.options.sendMessage(notice.sessionId, notice.text, notice.delivery, attachments);
                else await this.options.sendMessage(notice.sessionId, notice.text, notice.delivery);
                if (notice.commentId) await cards.markCommentDelivered(card.id, notice.commentId);
            } catch (error) { this.options.warn(`card ${card.id} ${notice.kind} notice delivery failed: ${String(error)}`); }
        }
    }
    private async deliver(card:CardRow, sessionId:string, text:string, changeDelivery?:CardChangeDelivery):Promise<void> {
        if(card.attachments?.length) return this.options.sendMessage(sessionId,text,changeDelivery,card.attachments);
        if(changeDelivery) return this.options.sendMessage(sessionId,text,changeDelivery);
        return this.options.sendMessage(sessionId,text);
    }
    private async notify(card: CardRow, kind: "review" | "blocked" | "user_turn", actorUserId: string | null, operationId: string): Promise<void> {
        try {
            const session = await this.options.repository.latestSession(card.id);
            await this.options.notify({ nodeId: session?.node_id ?? card.node_id ?? this.options.defaultNodeId() ?? "", cardId: card.id, folderId: card.folder_id, title: card.title, kind, operationId,
                ...(actorUserId ? { actorUserId } : {}),
                ...(card.assignee_session_id ? { assigneeSessionId: card.assignee_session_id } : {}),
                ...(card.assignee_user_id ? { assigneeUserId: card.assignee_user_id } : {}) });
        } catch (error) {
            this.options.warn(`card ${card.id} notification failed: ${String(error)}`);
        }
    }
    private async reconcileTerminal(sessionId: string): Promise<void> {
        const session = await this.options.repository.session(sessionId);
        if (!session || !isTerminalSessionStatus(session.status))
            return;
        const cards = await this.options.cards();
        const detail = await cards.getCard(session.card_id);
        if (!detail || detail.card.status !== "running" || detail.card.assignee_session_id !== sessionId)
            return;
        if (await this.options.repository.hasExplicitWork(session.card_id)) return;
        if (!isUsageLimitTermination(session)) return;
        // 일반 세션 모델 대체 pending이면 다음 세대가 이어받으므로 막힘으로 다루지 않는다.
        if (hasPendingSessionModelFallback(session.metadata)) return;
        await this.blockForLimit(detail.card, session);
    }
    private async blockForLimit(card: CardRow, session: LimitResumeOwner): Promise<void> {
        const cards = await this.options.cards();
        await cards.blockCardForLimit({cardId:card.id,expectedVersion:card.version,sessionId:session.session_id,terminationEventId:session.termination_event_id});
    }

    private async wakeAwaitingVerifications(now: number): Promise<void> {
        const cards = await this.options.cards();
        for (const card of await this.options.repository.awaitingVerification(new Date(now))) {
            try {
                await this.wakeAwaitingVerification(card, cards, now);
            } catch (error) { this.options.warn(`card ${card.id} verification wake failed: ${String(error)}`); }
        }
    }
    private async wakeAwaitingVerification(card: DispatchCard, cards: CardControlPlaneService, now: number): Promise<void> {
        const detail = await cards.getCard(card.id);
        if (!detail || detail.card.status !== "awaiting_verification" || detail.card.archived
            || detail.card.version !== card.version || detail.card.assignee_session_id !== card.assignee_session_id) return;
        const eligibleAt = new Date(card.wake_at!).getTime();
        const owner = card.assignee_session_id ? await this.options.repository.ownerSession(card.assignee_session_id) : null;
        if (!owner) {
            await this.blockVerificationWake(card, cards, "담당 세션이 없습니다");
            return;
        }
        if (owner.node_id && this.options.isNodeConnected && !this.options.isNodeConnected(owner.node_id)
            && now - eligibleAt < VERIFICATION_WAKE_GRACE_MS) return;
        const wakeAt = new Date(card.wake_at!).toISOString();
        const deliveryId = `card-verify-wake:${card.id}:${card.verification_generation ?? wakeAt}`;
        let unconfirmed = false;
        try {
            if (!(await this.options.deliveryExists(deliveryId))) {
                await this.deliver(card, owner.session_id,
                    `${card.verificationReason ? "[검증 대기] " + card.verificationReason : "[검증 대기 시각]"} 기다리던 것: ${card.waiting_for}. 확인해 결과를 항목에 남기고, 아직이면 다시 검증 대기로 둔다.\n\n${buildCardStatus(detail)}`,
                    { deliveryId, actorKind: "system", actorSessionId: null,
                      verification: { cardId: card.id, version: card.version, generation: card.verification_generation ?? null, wakeAt } });
            } else if (!(await this.options.deliveryExists(deliveryId, true)) && owner.status !== "running") {
                if (now - eligibleAt < VERIFICATION_WAKE_GRACE_MS) return;
                unconfirmed = true;
            }
        } catch (error) {
            if (error instanceof VerificationWakeChanged || error instanceof PendingNodeCommandTimeoutError
                || (error instanceof PendingNodeCommandRejectedError && !error.response)) return;
            await this.options.abandonDelivery(deliveryId, String(error));
            await this.blockVerificationWake(card, cards, String(error));
            return;
        }
        if (unconfirmed) {
            const reason = "배달 수락이나 담당 세션 시작을 확인하지 못했습니다";
            await this.options.abandonDelivery(deliveryId, reason);
            await this.blockVerificationWake(card, cards, reason);
            return;
        }
        await cards.resumeVerificationCard({ cardId: card.id, sessionId: owner.session_id, wakeAt,
            generation: card.verification_generation, reason: card.verificationReason, expectedVersion: card.version });
    }
    private async blockVerificationWake(card: DispatchCard, cards: CardControlPlaneService, reason: string): Promise<void> {
        await cards.setCardStatus({ actorKind: "system", actorSessionId: null, cardId: card.id, status: "blocked",
            blockedKind: "no_report", blockedDetail: `검증 대기 시각에 담당을 깨우지 못함: ${reason}`, expectedVersion: card.version });
    }
    private async resumeAutoLimits(): Promise<void> {
        for (const card of await this.options.repository.limited()) {
            try {
                await this.resumeAutoLimitedCard(card);
            } catch (error) { this.options.warn(`card ${card.id} limit auto resume failed: ${String(error)}`); }
        }
    }
    private async resumeAutoLimitedCard(card: DispatchCard): Promise<void> {
        const owner = card.assignee_session_id ? await this.options.repository.ownerSession(card.assignee_session_id) : null;
        if (!owner) return;
        if (await this.options.repository.hasPendingExecution(card.id)) return;
        const cards = await this.options.cards();
        const resumeAt=card.limit_resume_at;
        if (card.limit_resume_session_id!==owner.session_id || !resumeAt || new Date(resumeAt).getTime()>(this.options.now?.() ?? Date.now())) return;
        const target = this.options.resolveTarget({ ...card, node_id: owner.node_id, assignee_agent_id: owner.agent_id }, owner.model_preset);
        if (!target.available || this.options.isNodeSaturated?.(target.nodeId)) return;
        try {
            if (this.options.prepareAttachments)
                await this.options.prepareAttachments(card, owner.node_id!);
            else
                cardAttachmentPaths(card.attachments ?? [], owner.node_id!);
        } catch (error) {
            await cards.setCardStatus({ actorKind: "system", actorSessionId: null, cardId: card.id, expectedVersion: card.version,
                status: "blocked", blockedKind: "no_report", blockedDetail: String(error) });
            return;
        }
        const detail=await cards.getCard(card.id);
        const latest=detail?.card;
        if (!latest || latest.status!=="blocked" || latest.blocked_kind!=="limit" || latest.archived
          || latest.assignee_session_id!==owner.session_id || latest.limit_resume_session_id!==owner.session_id
          || !latest.limit_resume_at || new Date(latest.limit_resume_at).getTime()!==new Date(resumeAt).getTime()
          || await this.options.repository.hasPendingExecution(card.id)) return;
        const deliveryId = `card-limit-resume:${card.id}:${owner.termination_event_id}:${Date.now()}`;
        try {
            await this.deliver(card, owner.session_id, `한도가 풀려 재개한다. 첫 행동은 WIP 커밋이다.\n\n${buildCardStatus(detail!)}${buildCardChildSessions(detail!.sessions, card.id, owner.session_id)}`,
                { deliveryId, actorKind: "system", actorSessionId: null });
        } catch (error) {
            await this.options.abandonDelivery(deliveryId, String(error));
            this.options.warn(`card ${card.id} limit auto resume delivery failed: ${String(error)}`);
            return;
        }
        await cards.resumeLimitedCard({cardId:card.id,sessionId:owner.session_id,resumeAt:new Date(resumeAt).toISOString(),now:this.options.now?.() ?? Date.now()});
    }
    private async resumeAuth(): Promise<void> {
        const repo = this.options.repository;
        for (const card of await repo.authWaiting()) {
            try {
                const owner = await repo.ownerSession(card.assignee_session_id!);
                if (!owner?.node_id || !owner.model_preset || owner.status !== "error"
                    || owner.termination_reason !== "auth_required" || !owner.termination_event_id
                    || hasPendingSessionModelFallback(owner.metadata) || await repo.hasPendingExecution(card.id)) continue;
                const deliveryId = `card-auth-resume:${card.id}:${owner.session_id}:${owner.termination_event_id}`;
                if (await this.options.deliveryExists(deliveryId, true)) continue;
                const target = this.options.resolveTarget({ ...card, node_id: owner.node_id, assignee_agent_id: owner.agent_id }, owner.model_preset);
                if (!target.available || !target.freshUsage || target.nodeId !== owner.node_id
                    || target.modelPreset !== owner.model_preset || this.options.isNodeSaturated?.(target.nodeId)) continue;
                if (target.claudePool && !((this.options.lastCredentialChange?.(target.nodeId) ?? 0) > card.failed_at.getTime())) continue;
                const settings = await repo.settings();
                const occupancy = await repo.occupancy();
                if ((occupancy[target.nodeId] ?? 0) >= (settings.nodeConcurrency[target.nodeId] ?? settings.nodeConcurrency.default)) continue;
                const preparedAttachments = await this.options.prepareAttachments?.(card, owner.node_id);
                if (!preparedAttachments) cardAttachmentPaths(card.attachments ?? [], owner.node_id);
                const cards = await this.options.cards();
                const latest = (await cards.getCard(card.id))?.card;
                if (!latest || latest.version !== card.version || latest.archived || latest.status !== "blocked"
                    || latest.blocked_kind !== "no_report" || latest.now?.system?.code !== "authWait"
                    || latest.assignee_session_id !== owner.session_id
                    || await repo.hasPendingExecution(card.id)) continue;
                const actor = { actorKind: "system" as const, actorSessionId: null };
                await this.deliver(card, owner.session_id,
                    "Provider sign-in was restored. Continue this card from the saved session. Check the current state of the repository and the card before repeating any action that may already be done.",
                    { deliveryId, ...actor, preparedAttachments });
                const result = await cards.resumeAuthCard({ cardId: card.id, sessionId: owner.session_id });
                await cards.updateCardNow({ ...actor, cardId: card.id, expectedVersion: result.snapshot.card!.version,
                    now: "로그인 후 작업을 재개했습니다", turn: "agent", system: { code: "authResumed" } });
            } catch (error) {
                this.options.warn(`card ${card.id} sign-in resume failed: ${String(error)}`);
            }
        }
    }
    private async resumeLimits(): Promise<void> {
        const cards = await this.options.cards();
        for (const card of await this.options.repository.limited()) {
            const session = card.assignee_session_id ? await this.options.repository.ownerSession(card.assignee_session_id) : null;
            if (!session || card.limit_resume_session_id!==session.session_id || card.limit_resume_at!==null) continue;
            const target = this.options.resolveTarget({...card,node_id:session.node_id,assignee_agent_id:session.agent_id}, session.model_preset);
            if (!target.available)
                continue;
            if (this.options.isNodeSaturated?.(target.nodeId))
                continue;
            const settings = await this.options.repository.settings();
            const occupancy = await this.options.repository.occupancy();
            if ((occupancy[target.nodeId] ?? 0) >= (settings.nodeConcurrency[target.nodeId] ?? settings.nodeConcurrency.default))
                continue;
            {
                try {
                    if (this.options.prepareAttachments)
                        await this.options.prepareAttachments(card, session.node_id!);
                    else
                        cardAttachmentPaths(card.attachments ?? [], session.node_id!);
                } catch(error) {
                    await cards.setCardStatus({actorKind:"system",actorSessionId:null,cardId:card.id,expectedVersion:card.version,status:"blocked",blockedKind:"no_report",blockedDetail:String(error)});
                    continue;
                }
                const detail = await cards.getCard(card.id);
                if (!detail) continue;
                const latest = detail.card;
                if (latest.version !== card.version || latest.archived
                    || latest.status !== "blocked" || latest.blocked_kind !== "limit"
                    || latest.assignee_session_id !== session.session_id || latest.limit_resume_session_id !== session.session_id
                    || latest.limit_resume_at !== null || await this.options.repository.hasPendingExecution(card.id)) continue;
                try {
                    await this.deliver(card,session.session_id, `한도가 풀려 재개한다. 첫 행동은 WIP 커밋이다.\n\n${buildCardStatus(detail)}${buildCardChildSessions(detail.sessions, card.id, session.session_id)}`);
                } catch(error) { this.options.warn(`card ${card.id} limit delivery failed: ${String(error)}`); continue; }
                await cards.resumeDispatchedCard({ cardId: card.id, expectedVersion: card.version, sessionId: session.session_id });
            }
        }
    }
    private async dispatchOnce(): Promise<void> {
        const cards = await this.options.cards();
        const settings = await this.options.repository.settings();
        let queue = await this.options.repository.queued();
        for (const card of queue.filter(c => c.assignee_kind === "human" || !c.assignee_agent_id)) {
            if (card.blocked_detail !== "담당 에이전트 없음")
                await cards.noteMissingAssignee({ cardId: card.id, expectedVersion: card.version });
        }
        while (queue.length) {
            const targets = new Map<string, CardTarget>();
            const occupancy = await this.options.repository.occupancy();
            for (const card of queue)
                if (card.assignee_kind !== "human" && card.assignee_agent_id)
                    targets.set(card.id, resolvePooledDispatchTarget({
                        card, settings, occupancy,
                        resolveTarget: candidate => this.options.resolveTarget(candidate),
                        isNodeSaturated: this.options.isNodeSaturated,
                        pickLeastLoadedNode: this.options.pickLeastLoadedNode,
                    }));
            const card = pickNextCard(queue, occupancy, settings.nodeConcurrency, c => targets.get(c.id)!.nodeId, this.options.isNodeSaturated);
            if (!card)
                break;
            queue = queue.filter(c => c.id !== card.id);
            const target = targets.get(card.id)!;
            if (!target.available) continue;
            await this.dispatchCard(card,target);
        }
    }
    private async dispatchCard(card: DispatchCard, target: CardTarget): Promise<void> {
            const cards = await this.options.cards();
            const detail = await cards.getCard(card.id);
            if (!detail || detail.card.status !== "queued")
                return;
            const answers = detail.questions.filter(q => q.answer !== null).map(q => `${String(q.text)} → ${String(q.answer)}`).join("\n");
            const running = await this.options.repository.running();
            const sessionId = randomUUID();
            await cards.recordDispatch({ cardId: card.id, expectedVersion: detail.card.version, sessionId, nodeId: target.nodeId });
            const dispatched = await cards.getCard(card.id);
            if (!dispatched) return;
            const prompt = buildCardPrompt({ cardId: card.id, folderId: card.folder_id, title: card.title, detail: dispatched, folderName: card.folder_name, request: card.request,
                brief: [card.brief, answers].filter(Boolean).join("\n"), reason: await this.options.repository.rejectionReason(card.id),
                comments: detail.comments.filter(comment => (comment.author_kind === "user" || comment.author_id === "card-link")).map(comment => ({ id:String(comment.id),createdAt: comment.created_at as Date | string, body: String(comment.body) })),
                dependsOn: detail.card.dependsOn,
                running });
            try {
                await this.options.launch({ sessionId, cardId: card.id, prompt, nodeId: target.nodeId, agentId: target.agentId, modelPreset: target.modelPreset, folderId: card.folder_id, attachments: detail.card.attachments ?? [] });
            }
            catch (error) {
                // Confirmed create rejection leaves the card for the director to retry.
                const current = await cards.getCard(card.id);
                if (current?.card.status === "running" && current.card.version===dispatched.card.version && !current.card.assignee_session_id) {
                    try {
                        const refusal = accessRefusal(error);
                        if (refusal) {
                            const context = await this.options.accessContext?.(card, target);
                            await cards.askQuestion({ actorKind: "system", actorSessionId: null, cardId: card.id, kind: "request",
                                title: {en:"Access needed",ko:"권한 필요",ja:"権限が必要です","zh-Hans":"需要权限"}[context?.language ?? "en"],
                                text: accessQuestion(refusal, target, context), expectedVersion: dispatched.card.version });
                        } else if (isNodeConcurrencyLimitError(error)) {
                            await cards.setCardStatus({ actorKind: "system", actorSessionId: null, cardId: card.id, status: "queued", expectedVersion: dispatched.card.version });
                        } else {
                            await cards.setCardStatus({ actorKind: "system", actorSessionId: null, cardId: card.id, status: "blocked", blockedKind: "no_report", blockedDetail: `세션 생성 실패: ${String(error)}`, expectedVersion: dispatched.card.version });
                        }
                    } catch(conflict) { if(!(conflict instanceof CardVersionConflict)) throw conflict; }
                }
                this.options.warn(`card ${card.id} create failed: ${String(error)}`);
                return;
            }
            await this.reconcileTerminal(sessionId);
    }
}

function isNodeConcurrencyLimitError(error: unknown): boolean {
    if (error === null || typeof error !== "object") return false;
    const candidate = error as { code?: unknown; response?: { code?: unknown; error?: unknown } };
    if (candidate.code === "NODE_CONCURRENCY_LIMIT") return true;
    if (candidate.response?.code === "NODE_CONCURRENCY_LIMIT") return true;
    const nested = candidate.response?.error;
    return nested !== null && typeof nested === "object"
        && (nested as { code?: unknown }).code === "NODE_CONCURRENCY_LIMIT";
}
