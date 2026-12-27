import { prepareCardReminderSchema } from "./card-reminder-postgres-fixture.js";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService, type CardMutationChange } from "../src/cards/card_control_plane_service.js";
import { CardDispatchRepository } from "../src/cards/card_dispatch_repository.js";
import { CardDispatcher, type CardDispatcherOptions } from "../src/cards/card_dispatcher.js";
import {createCardDispatchRuntime} from "../src/cards/card_dispatch_runtime.js";
import { createSessionOwnerResolver } from "../src/session/session_owner.js";
import { readCardBoardSessions } from "../src/session/card_board_connections.js";
import { buildCardPrompt } from "../src/cards/card_prompt.js";
import { readCardDispatchSettings, updateCardDispatchSettings } from "../src/cards/card_dispatch_settings.js";
import { registerCardDispatchSettingsRoutes } from "../src/cards/card_dispatch_settings_routes.js";
import { registerCardRoutes } from "../src/cards/card_routes.js";
import { PushNotifier, SessionForegroundObserverTracker } from "../src/push/push_notifier.js";
import { RecurringJobScheduler } from "../src/recurring-jobs/scheduler.js";
import type { RecurringJobService } from "../src/recurring-jobs/service.js";
import type { RecurringJobRepository } from "../src/recurring-jobs/types.js";
// Reuses the disposable DB harness and event append pattern of cards-workflow.
describe("card dispatch and session lifecycle", () => {
    let h: PagePostgresHarness;
    let cards: CardControlPlaneService;
    let dispatcher: CardDispatcher;
    let repo: CardDispatchRepository;
    let sequence = 0;
    let available = true;
    let changes: CardMutationChange[] = [];
    const deliveries = new Set<string>();
    const messages = vi.fn<CardDispatcherOptions["sendMessage"]>(async (_sessionId, _text, delivery) => {
        if (delivery) deliveries.add(delivery.deliveryId);
    });
    const notify = vi.fn(async (_input: unknown) => { });
    const warn = vi.fn();
    const launch = vi.fn(async (input: {
        sessionId: string;
        prompt: string;
        cardId: string;
        nodeId: string;
        agentId: string;
        modelPreset: string | null;
    }) => {
        await h.sql `INSERT INTO sessions(session_id,card_id,node_id,agent_id,status,model_preset)
      VALUES(${input.sessionId},${input.cardId},${input.nodeId},${input.agentId},'running',${input.modelPreset})`;
    });
    const human = { actorKind: "user" as const, actorSessionId: null, actorUserId: "director@example.com" };
    const key = () => `dispatch:${++sequence}`;
    beforeAll(async () => {
        h = await createPagePostgresHarness();
        await h.sql`ALTER TABLE folders ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal', ADD COLUMN home_user_id UUID`;
        await h.sql `INSERT INTO folders(id,name) VALUES ('dispatch-folder','실험')`;
        await h.sql `ALTER TABLE sessions ADD COLUMN model_preset TEXT, ADD COLUMN termination_reason TEXT, ADD COLUMN termination_detail TEXT, ADD COLUMN termination_event_id INTEGER`;
        await prepareCardReminderSchema(h);
        await h.sql `INSERT INTO system_settings(setting_key,value,updated_by) VALUES ('card_dispatch','{"nodeConcurrency":{"default":1}}','migration')`;
        const sql = createFolderContentSqlAdapter(h.liveSql);
        repo = new CardDispatchRepository(async () => sql);
        cards = new CardControlPlaneService(sql, { appendEventTx: async (tx, p) => {
                const rows = await tx<{
                    id: number;
                }[]> `SELECT event_append(${p.sessionId},${p.eventType},${p.payload},${p.searchableText},${p.createdAt},${p.dedupeKey ?? null}) AS id`;
                return rows[0]!.id;
            } }, undefined, change => { changes.push(change); dispatcher.acceptMutation(change); });
        dispatcher = new CardDispatcher({ defaultNodeId:()=>"node-a", deliveryExists: async id => deliveries.has(id), abandonDelivery: async () => {}, repository: repo, cards: async () => cards,
            resolveTarget: card => ({ nodeId: card.node_id ?? 'node-m', agentId: card.assignee_agent_id!, modelPreset: card.model_preset ?? 'default-model',
                available, reason: available ? null : '사용량 제한' }), launch, sendMessage: messages, notify, warn });
    }, 60000);
    afterAll(async () => { await dispatcher?.drain(); await h?.cleanup(); });
    beforeEach(async () => {
        await dispatcher.drain();
        await h.sql `DELETE FROM card_questions`;
        await h.sql `DELETE FROM card_reports`;
        await h.sql `DELETE FROM folder_operations`;
        await h.sql `DELETE FROM cards`;
        await h.sql `DELETE FROM sessions`;
        await h.sql `UPDATE system_settings SET value='{"nodeConcurrency":{"default":1}}',version=1`;
        messages.mockClear();
        notify.mockClear();
        launch.mockClear();
        warn.mockClear();
        changes = [];
        deliveries.clear();
        available = true;
    });
    async function make(title: string, queue = false) {
        const result = await cards.createCard({ ...human, folderId: 'dispatch-folder', title, request: '수행', queue,
            assignee: { kind: 'agent', agentId: 'agent-q' }, idempotencyKey: key() });
        await dispatcher.drain();
        return result.operation.target_id;
    }
    async function start() { const id = await make('작업', true); return { id, sessionId: String((await cards.getCard(id))!.sessions[0]!.session_id) }; }
    async function makeNoticeCard(connected = true) {
        await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,model_preset,metadata) VALUES
          ('pas','pas-node','supervisor','running','pas-model',${h.sql.json([{type:'persistent_session',value:{enabled:true}}])}),
          ('worker','worker-node','agent-q','running','worker-model','[]')`;
        const actor = connected ? {actorKind:'agent' as const, actorSessionId:'pas'} : human;
        const id = (await cards.createCard({...actor,folderId:'dispatch-folder',title:'맡긴 작업',request:'수행',
            assignee:{kind:'session',sessionId:'worker'},nodeId:'card-node',modelPreset:'card-model'})).operation.target_id;
        await cards.setCardStatus({...human,cardId:id,status:'running'});
        await dispatcher.drain();
        messages.mockClear();
        return id;
    }
    function blockedNotices() { return messages.mock.calls.filter(call => call[1].startsWith('[카드 막힘]')); }
    it.each(['limit','no_report'] as const)("sends the system %s block once to the connected PAS", async kind => {
        const id = await makeNoticeCard();
        const result = await cards.setCardStatus({actorKind:'system',actorSessionId:null,cardId:id,status:'blocked',blockedKind:kind,blockedDetail:'실행 중단'});
        await dispatcher.drain();
        const card = (await cards.getCard(id))!.card;
        const change = changes.find(item => item.result.operation.id === result.operation.id)!;
        expect(blockedNotices()).toEqual([['pas',`[카드 막힘] 맡긴 카드 #${card.number} 「맡긴 작업」(${id})가 막혔습니다. 사유: 실행 중단(${kind}). 담당 세션 worker, 노드 worker-node, 에이전트 agent-q, 모델 worker-model. 담당이 이어 가지 못하는 막힘입니다. 다른 모델이나 노드로 담당을 바꿔 이어 가려면 dispatch_work에 card_id와 replace_assignee=true를 보내세요.`,
            expect.objectContaining({deliveryId:`card-blocked:${id}:${result.operation.id}:pas`,actorKind:'system',actorSessionId:null})]]);
        dispatcher.acceptMutation(change);
        await dispatcher.drain();
        expect(blockedNotices()).toHaveLength(1);
        expect(notify).not.toHaveBeenCalled();
    });
    it.each([true, false])("uses actual board access for no-report pushes (eligible: %s)", async eligible => {
        const id = await makeNoticeCard();
        if (eligible) await h.sql`UPDATE cards SET review_session_id=NULL WHERE id=${id}`;
        else {
            await h.sql`UPDATE cards SET review_session_id='pas' WHERE id=${id}`;
            await h.sql`UPDATE sessions SET metadata='[]' WHERE session_id='pas'`;
        }
        await cards.setCardStatus({actorKind:"system",actorSessionId:null,cardId:id,status:"blocked",blockedKind:"no_report"});
        await dispatcher.drain();
        expect(blockedNotices()).toHaveLength(eligible ? 1 : 0);
        expect(notify).toHaveBeenCalledTimes(eligible ? 0 : 1);
    });
    it("sends a no-report push when a persistent supervisor loses folder edit access", async () => {
        const id = await makeNoticeCard();
        const [user] = await h.sql`INSERT INTO users(email,is_admin) VALUES ('supervisor@example.test',false) RETURNING id`;
        const [role] = await h.sql`INSERT INTO roles(name) VALUES ('dispatch supervisor') RETURNING id`;
        await h.sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id) VALUES (${role!.id},'user',${user!.id})`;
        await h.sql`INSERT INTO role_entries(role_id,resource_kind,resource_id,level) VALUES (${role!.id},'folder','dispatch-folder','edit')`;
        await h.sql`UPDATE sessions SET created_by_user_id=${user!.id} WHERE session_id='pas'`;
        expect((await cards.getCard(id))!.card.review_session_id).toBe("pas");
        expect(await readCardBoardSessions(createFolderContentSqlAdapter(h.liveSql), id)).toEqual(new Set(["pas"]));

        await h.sql`UPDATE role_entries SET level='view' WHERE role_id=${role!.id}`;
        await cards.setCardStatus({ actorKind: "system", actorSessionId: null, cardId: id, status: "blocked", blockedKind: "no_report" });
        await dispatcher.drain();
        expect(blockedNotices()).toHaveLength(0);
        expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cardId: id, kind: "blocked" }));
    });
    it("notifies a human immediately on an unsupervised no-report block", async () => {
        const id = await makeNoticeCard(false);
        await cards.setCardStatus({actorKind:"system",actorSessionId:null,cardId:id,status:"blocked",blockedKind:"no_report"});
        await dispatcher.drain();
        expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cardId: id, kind: "blocked" }));
    });
    it("delivers one handoff alert when the work first needs the user", async () => {
        const id = await makeNoticeCard(false);
        const worker = { actorKind: "agent" as const, actorSessionId: "worker", cardId: id };
        await cards.updateCardNow({ ...worker, turn: "user", now: "Ready for an answer", ask: "Choose a direction" });
        await dispatcher.drain();
        await cards.updateCardNow({ ...worker, turn: "user", now: "Still waiting", ask: "Choose a direction" });
        await dispatcher.drain();
        expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cardId: id, kind: "user_turn" }));
    });
    it.each(["review", "question"] as const)("does not emit a handoff push when a %s is open", async kind => {
        const id = await makeNoticeCard(false);
        const worker = { actorKind: "agent" as const, actorSessionId: "worker", cardId: id };
        if (kind === "review") {
            await cards.setCardStatus({ ...worker, status: "review" });
        } else {
            await cards.askQuestion({ ...worker, text: "Which direction?", options: ["Proceed", "Stop"] });
        }
        await dispatcher.drain();
        await cards.updateCardNow({ ...worker, turn: "user", now: "Waiting", ask: "Choose a direction" });
        await dispatcher.drain();
        expect(notify.mock.calls).not.toContainEqual([expect.objectContaining({ kind: "user_turn" })]);
    });
    it("does not send a PAS notice for question blocks", async () => {
        const id = await makeNoticeCard();
        await cards.setCardStatus({actorKind:'system',actorSessionId:null,cardId:id,status:'blocked',blockedKind:'question'});
        await dispatcher.drain();
        expect(blockedNotices()).toHaveLength(0);
    });
    it("sends the agent block once to the connected PAS", async () => {
        const id = await makeNoticeCard();
        const result = await cards.setCardStatus({actorKind:'agent',actorSessionId:'worker',cardId:id,status:'blocked',blockedKind:'no_report'});
        await dispatcher.drain();
        const card = (await cards.getCard(id))!.card;
        expect(blockedNotices()).toEqual([['pas',`[카드 막힘] 맡긴 카드 #${card.number} 「맡긴 작업」(${id})가 막혔습니다. 사유: 없음(no_report). 담당 세션 worker, 노드 worker-node, 에이전트 agent-q, 모델 worker-model. 담당이 이어 가지 못하는 막힘입니다. 다른 모델이나 노드로 담당을 바꿔 이어 가려면 dispatch_work에 card_id와 replace_assignee=true를 보내세요.`,
            expect.objectContaining({deliveryId:`card-blocked:${id}:${result.operation.id}:pas`,actorKind:'system',actorSessionId:null})]]);
        dispatcher.acceptMutation(changes.find(item => item.result.operation.id === result.operation.id)!);
        await dispatcher.drain();
        expect(blockedNotices()).toHaveLength(1);
    });
    it("does not send a PAS notice for an unconnected card", async () => {
        const id = await makeNoticeCard(false);
        await cards.setCardStatus({actorKind:'system',actorSessionId:null,cardId:id,status:'blocked',blockedKind:'limit'});
        await dispatcher.drain();
        expect(blockedNotices()).toHaveLength(0);
        expect(notify).not.toHaveBeenCalled();
    });
    it("sends a question with its ID and choices to the PAS once", async () => {
        const id = await makeNoticeCard();
        const result = await cards.askQuestion({actorKind:'agent',actorSessionId:'worker',cardId:id,text:'어느 방향?',options:['진행','중단']});
        await dispatcher.drain();
        const detail = (await cards.getCard(id))!;
        const notice = messages.mock.calls.filter(call => call[1].startsWith('[카드 질문]'));
        expect(notice).toEqual([['pas',`[카드 질문] 맡긴 카드 #${detail.card.number} 「맡긴 작업」(${id})에 담당이 질문을 열었습니다. 질문 ${detail.questions[0]!.id}: 어느 방향? 선택지: 진행 / 중단. 사용자 판에 질문 장이 올라 있습니다.`,
            expect.objectContaining({deliveryId:`card-question:${id}:${result.operation.id}:pas`,actorKind:'system',actorSessionId:null})]]);
        dispatcher.acceptMutation(changes.find(change => change.result.operation.id === result.operation.id)!);
        await dispatcher.drain();
        expect(messages.mock.calls.filter(call => call[1].startsWith('[카드 질문]'))).toHaveLength(1);
    });
    it("keeps the new-question notice at one and sends none for an in-place edit", async () => {
        const id = await makeNoticeCard();
        await cards.askQuestion({actorKind:'agent',actorSessionId:'worker',cardId:id,text:'어느 방향?',options:['진행','중단']});
        await dispatcher.drain();
        const questionId = String((await cards.getCard(id))!.questions[0]!.id);
        const questionNotices = () => messages.mock.calls.filter(call => call[1].startsWith('[카드 질문]'));
        expect(questionNotices()).toHaveLength(1);
        const result = await cards.askQuestion({actorKind:'agent',actorSessionId:'worker',cardId:id,questionId,
            title:'방향',text:'고친 배경',kind:'choice',
            options:[{label:'진행',description:'바로 갑니다',recommended:true}],
            attachments:[{type:'link',label:'참고',url:'https://example.test/ref'}]});
        await dispatcher.drain();
        expect(questionNotices()).toHaveLength(1);
        expect((await cards.getCard(id))!.questions).toHaveLength(1);
        dispatcher.acceptMutation(changes.find(change => change.result.operation.id === result.operation.id)!);
        await dispatcher.drain();
        expect(questionNotices()).toHaveLength(1);
    });
    it("sends review instructions and item status to the PAS", async () => {
        const id = await makeNoticeCard();
        const agent = {actorKind:'agent' as const,actorSessionId:'worker',cardId:id};
        await cards.setCardItems({...agent,items:['첫째 확인','둘째 확인']});
        await cards.reportCardItem({...agent,itemId:1,state:'done',result:'첫째 확인됨'});
        await dispatcher.drain();
        messages.mockClear();
        const result = await cards.requestCardReview({...agent,ask:'결과를 확인해 주세요',report:'결과 보고'});
        await dispatcher.drain();
        const card = (await cards.getCard(id))!.card;
        expect(messages.mock.calls.filter(call => call[1].startsWith('[카드 검수 대기]'))).toEqual([['pas',`[카드 검수 대기] 맡긴 카드 #${card.number} 「맡긴 작업」(${id})가 검수 대기가 됐습니다. 볼 것: 결과를 확인해 주세요. 확인 항목: 1. 첫째 확인(결과 있음), 2. 둘째 확인(아직).`,
            expect.objectContaining({deliveryId:`card-review:${id}:${result.operation.id}:pas`,actorKind:'system',actorSessionId:null})]]);
    });
    it("hands supervisor review to the owner only on promotion", async () => {
        const id = await makeNoticeCard();
        const worker = {actorKind:'agent' as const,actorSessionId:'worker',cardId:id};
        await cards.setCardItems({...worker,items:['결과 확인']});
        await expect(cards.requestCardReview({...worker,reviewer:'supervisor',report:'결과'})).rejects.toMatchObject({statusCode:422});
        await expect(cards.setCardStatus({actorKind:'agent',actorSessionId:'pas',cardId:id,status:'supervisor_review'})).rejects.toThrow('감독하는 퍼시스턴트 세션이 없습니다');
        await cards.requestCardReview({...worker,reviewer:'supervisor',ask:'결과 확인',report:'결과'});
        await dispatcher.drain();
        expect((await cards.getCard(id))!.card).toMatchObject({status:'supervisor_review',now:{turn:'outside',ask:'결과 확인'}});
        expect(messages.mock.calls.filter(call=>call[0]==='pas' && call[1].startsWith('[카드 검수 대기]'))).toHaveLength(1);
        expect(notify).not.toHaveBeenCalled();
        await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,metadata) VALUES ('outsider','node','agent-q','running','[]')`;
        await expect(cards.setCardStatus({actorKind:'agent',actorSessionId:'outsider',cardId:id,status:'review'})).rejects.toMatchObject({statusCode:403});
        await cards.setCardStatus({actorKind:'agent',actorSessionId:'pas',cardId:id,status:'review'});
        await dispatcher.drain();
        expect((await cards.getCard(id))!.card).toMatchObject({status:'review',now:{turn:'user',ask:'결과 확인'}});
        expect(notify).toHaveBeenCalledTimes(1);
    });
    it("refuses supervisor review when no supervising persistent session is connected", async () => {
        const id = await makeNoticeCard(false);
        const worker = {actorKind:'agent' as const,actorSessionId:'worker',cardId:id};
        await expect(cards.requestCardReview({...worker,reviewer:'supervisor',ask:'결과 확인',report:'결과'})).rejects.toThrow('감독하는 퍼시스턴트 세션이 없습니다');
        await expect(cards.setCardStatus({...worker,status:'supervisor_review'})).rejects.toThrow('감독하는 퍼시스턴트 세션이 없습니다');
        await cards.requestCardReview({...worker,ask:'결과 확인',report:'결과'});
        expect((await cards.getCard(id))!.card.status).toBe('review');
    });
    it("sends a human completion to the PAS", async () => {
        const id = await makeNoticeCard();
        const result = await cards.setCardStatus({...human,cardId:id,status:'done'});
        await dispatcher.drain();
        const card = (await cards.getCard(id))!.card;
        expect(messages.mock.calls.filter(call => call[1].startsWith('[카드 완료]'))).toEqual([['pas',`[카드 완료] 맡긴 카드 #${card.number} 「맡긴 작업」(${id})가 완료됐습니다. 완료한 쪽: 사람.`,
            expect.objectContaining({deliveryId:`card-done:${id}:${result.operation.id}:pas`,actorKind:'system',actorSessionId:null})]]);
    });
    it("does not send review notices for an unconnected card", async () => {
        const id = await makeNoticeCard(false);
        await cards.requestCardReview({actorKind:'agent',actorSessionId:'worker',cardId:id,ask:'결과 확인',report:'결과 보고'});
        await dispatcher.drain();
        expect(messages.mock.calls.filter(call => call[1].startsWith('[카드 검수 대기]'))).toHaveLength(0);
    });
    async function terminal(sessionId: string, reason: string | null = null) {
        await h.sql `UPDATE sessions SET status=${reason ? 'error' : 'completed'},termination_reason=${reason},termination_event_id=1 WHERE session_id=${sessionId}`;
        await dispatcher.sessionEnded(sessionId);
        await dispatcher.drain();
    }
    function sessionOwnerResolver() {
        const user = { email: human.actorUserId!, isAdmin: true, allowedFolderIds: [] };
        return createSessionOwnerResolver({
            getSession: async id => (await h.sql`SELECT * FROM sessions WHERE session_id=${id}`)[0] ?? null,
            findUserByEmail: async email => email === user.email ? user : null,
            findExternalAgent: async () => null,
        });
    }
    async function makeRuntime(createSession: any, routeExisting: any, send: any, overrides: Partial<Parameters<typeof createCardDispatchRuntime>[0]> = {}) {
        return createCardDispatchRuntime({ resolveAccountLanguage: async () => undefined, defaultExecutionNodeId:()=>"node-a",
            sqlResolver:{resolveSql:async()=>h.liveSql,close:async()=>{}},
            router:{selectNodeForCreate:()=>({nodeId:'node-m',profileId:'agent-q',modelPresetId:'sol'}),createSession,
                waitForCreatedSession:async()=>true,routeExistingSessionPendingCommand:routeExisting} as any,
            bridge:{sendPendingCommand:send} as any,
            availability:{resolveForNode:()=>({available:true}),requireAvailable:()=>undefined} as any,
            notifier:{} as any,admin:{} as any,broadcaster:{append:()=>{}} as any,warn,
            onFolderHeaderUpdated:async()=>{},
            resolveSessionOwner:sessionOwnerResolver(),
            findUserByEmail:async email=>email===human.actorUserId?{email,isAdmin:true,allowedFolderIds:[]}:null,
            ...overrides,
        });
    }
    it("stores structured attachments over HTTP, reads them and launches then resumes with paths", async () => {
        const attachments=[{nodeId:"node-m",path:"/incoming/upload/image.png",name:"그림.png",mimeType:"image/png"}];
        const app=Fastify();
        registerCardRoutes(app,{ nodeCredentials: null,cardServiceProvider:async()=>cards,provider:{listFolders:()=>[{id:"dispatch-folder"}],listSessionAssignments:()=>({})},accessProvider:{resolveAccess:()=>({restricted:false,allowedFolderIds:[]})},resolveDashboardUserId:()=>human.actorUserId,environment:"test"});
        try {
            const made=await app.inject({method:"POST",url:"/api/cards",payload:{folderId:"dispatch-folder",title:"첨부",request:"원문",queue:true,attachments,assignee:{kind:"agent",agentId:"agent-q"},idempotencyKey:key()}});
            expect(made.statusCode).toBe(201);const id=made.json().card.id;
            await dispatcher.drain();
            expect((await cards.getCard(id))!.card).toMatchObject({request:"원문",attachments});
            expect((await app.inject({method:"GET",url:`/api/cards/${id}`})).json().card.attachments).toEqual(attachments);
            expect(launch).toHaveBeenCalledWith(expect.objectContaining({attachments}));
            const sessionId=launch.mock.calls[0]![0].sessionId;
            await cards.patchCard({ ...human, cardId: id, assignee: { kind: 'session', sessionId } });
            available=false;await terminal(sessionId,"limit_hit");available=true;await dispatcher.checkLimits();await dispatcher.drain();
            expect(messages).toHaveBeenCalledWith(sessionId,expect.any(String),undefined,attachments);
        } finally {await app.close();}
    });
    it("launches only the first of two queued cards at node concurrency one", async () => {
        const first = await make('첫');
        const second = await make('둘째');
        await h.sql `INSERT INTO sessions(session_id,card_id,node_id,status) VALUES ('human-session',${first},'node-m','running')`;
        await cards.setCardStatus({ ...human, cardId: first, status: 'queued', idempotencyKey: key() });
        await cards.setCardStatus({ ...human, cardId: second, status: 'queued', idempotencyKey: key() });
        await dispatcher.drain();
        expect(launch).toHaveBeenCalledTimes(1);
        expect(launch.mock.calls[0]![0]).toMatchObject({ cardId: first, agentId: 'agent-q', nodeId: 'node-m' });
        expect((await cards.getCard(first))!.card.status).toBe('running');
        expect((await cards.getCard(second))!.card.status).toBe('queued');
    });
    it("passes stored attachments through the actual runtime create and intervene node commands",async()=>{
        const attachments=[{nodeId:"node-m",path:"/incoming/upload/image.png",name:"image.png",mimeType:"image/png"}];
        const createSession=vi.fn((payload:any)=>({node:{nodeId:"node-m"},command:{payload},modelPresetId:"sol"}));
        const routeExisting=vi.fn(async(payload:any)=>({node:{nodeId:"node-m"},command:{payload}}));
        const send=vi.fn(async(routed:any)=>{
            const p=routed.command.payload;
            if(p.type==='create_session')await h.sql`INSERT INTO sessions(session_id,card_id,node_id,agent_id,status,model_preset) VALUES(${p.agentSessionId},${p.cardId},'node-m','agent-q','running','sol')`;
            return {type:'session_created',agentSessionId:p.agentSessionId,status:'ok'};
        });
        const runtime=await makeRuntime(createSession,routeExisting,send);
        try {
            const service=await runtime.serviceProvider();
            const created=await service.createCard({...human,folderId:'dispatch-folder',title:'실제 경계',request:'原文',attachments,queue:true,assignee:{kind:'agent',agentId:'agent-q'},nodeId:'node-m',modelPreset:'sol',idempotencyKey:key()});
            await runtime.dispatcher.drain();
            expect(createSession).toHaveBeenCalledWith(expect.objectContaining({attachment_paths:[attachments[0]!.path]}),expect.anything());
            expect(createSession).toHaveBeenCalledWith(expect.objectContaining({caller_info:{source:'system',email:human.actorUserId,card_launch:true}}),expect.anything());
            const sessionId=createSession.mock.calls[0]![0].agentSessionId;
            await service.patchCard({ ...human, cardId: created.operation.target_id, assignee: { kind: 'session', sessionId } });
            await h.sql`UPDATE sessions SET status='error',termination_reason='limit_hit',termination_event_id=1 WHERE session_id=${sessionId}`;
            await h.sql`UPDATE cards SET status='blocked',blocked_kind='limit',limit_resume_session_id=${sessionId} WHERE id=${created.operation.target_id}`;
            await runtime.dispatcher.checkLimits();await runtime.dispatcher.drain();
            expect(routeExisting).toHaveBeenCalledWith(expect.objectContaining({type:'intervene',attachment_paths:[attachments[0]!.path]}));
            expect(send).toHaveBeenLastCalledWith(expect.objectContaining({command:expect.objectContaining({payload:expect.objectContaining({attachment_paths:[attachments[0]!.path]})})}));
        }finally{await runtime.dispatcher.drain();}
    });
    it("carries a queued card creator session's verified owner to the dispatched session",async()=>{
        const email=human.actorUserId!;
        await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,metadata)
          VALUES('queue-creator','node-m','agent-q','running',${h.sql.json([{type:'caller_info',value:{source:'browser',email}}])})`;
        const createSession=vi.fn((payload:any)=>({node:{nodeId:'node-m'},command:{payload},modelPresetId:'sol'}));
        const routeExisting=vi.fn(async(payload:any)=>({node:{nodeId:'node-m'},command:{payload}}));
        const send=vi.fn(async(routed:any)=>{
            const payload=routed.command.payload;
            if(payload.type==='create_session') await h.sql`INSERT INTO sessions(session_id,card_id,node_id,agent_id,status,model_preset)
              VALUES(${payload.agentSessionId},${payload.cardId},'node-m','agent-q','running','sol')`;
            return {type:'session_created',agentSessionId:payload.agentSessionId,status:'ok'};
        });
        const runtime=await makeRuntime(createSession,routeExisting,send);
        try {
            const service=await runtime.serviceProvider();
            await service.createCard({actorKind:'agent',actorSessionId:'queue-creator',actorUserId:null,folderId:'dispatch-folder',
                title:'대기열 주인',request:'실행',queue:true,assignee:{kind:'agent',agentId:'agent-q'},nodeId:'node-m',modelPreset:'sol',idempotencyKey:key()});
            await runtime.dispatcher.drain();
            expect(createSession).toHaveBeenCalledWith(expect.objectContaining({caller_info:{source:'system',email,card_launch:true}}),expect.anything());
            expect(createSession.mock.calls[0]?.[0].caller_session_id).toBeUndefined();
            expect(createSession.mock.calls[0]?.[0].notify_completion).toBeUndefined();
        }finally{await runtime.dispatcher.drain();}
    });
    it("includes user comments and spoken instructions but excludes agent replies from dispatch input", async () => {
        const id = await make('커멘트 구분');
        await h.sql`INSERT INTO card_comments(id,card_id,author_kind,kind,body) VALUES
          ('user-comment',${id},'user','comment','사용자 추가 요청'),
          ('user-spoken',${id},'user','spoken','옮겨 적은 사용자 발언'),
          ('agent-reply',${id},'agent','comment','에이전트 자신의 답변')`;
        await cards.setCardStatus({ ...human, cardId:id, status:'queued', idempotencyKey:key() });
        await dispatcher.drain();
        expect(launch).toHaveBeenCalledOnce();
        const { prompt } = launch.mock.calls[0]![0];
        expect(prompt).toContain('사용자 추가 요청');
        expect(prompt).toContain('옮겨 적은 사용자 발언');
        expect(prompt).not.toContain('에이전트 자신의 답변');
    });
    it.each(["completed","interrupted","error"])("keeps running work after %s while releasing the execution capacity", async status => {
        const { id, sessionId } = await start();
        const next = await make('次', true);
        await h.sql`UPDATE sessions SET status=${status} WHERE session_id=${sessionId}`;
        await dispatcher.sessionEnded(sessionId);
        expect((await cards.getCard(id))!.card).toMatchObject({ status: 'running', blocked_kind: null });
        expect((await cards.getCard(next))!.card.status).toBe('running');
    });
    it("ignores a launch rejection after the card version changes", async()=>{
        launch.mockImplementationOnce(async ({cardId})=>{
            await h.sql`UPDATE cards SET version=version+1 WHERE id=${cardId}`;
            throw new Error("late rejection");
        });
        const id=await make("late",true);
        expect((await cards.getCard(id))!.card.status).toBe("running");
    });
    it.each(["version","reservation","pending"])("skips limit delivery after a %s change",async change=>{
        const {id,sessionId}=await start();
        await h.sql`UPDATE sessions SET status='error',termination_reason='limit_hit',termination_event_id=1 WHERE session_id=${sessionId}`;
        await h.sql`UPDATE cards SET assignee_kind='session',assignee_session_id=${sessionId},assignee_agent_id=NULL,
          status='blocked',blocked_kind='limit',limit_resume_session_id=${sessionId} WHERE id=${id}`;
        const limited=repo.limited.bind(repo);
        const scan=vi.spyOn(repo,"limited").mockImplementationOnce(limited).mockImplementationOnce(async()=>{
            const rows=await limited();
            if(change==="version")await h.sql`UPDATE cards SET version=version+1 WHERE id=${id}`;
            if(change==="reservation")await h.sql`UPDATE cards SET limit_resume_session_id=NULL WHERE id=${id}`;
            if(change==="pending")await h.sql`INSERT INTO card_execution_requests(id,idempotency_key,keys,card_id,session_id,mode,target,previous_status)
              VALUES ('limit-race','limit-race','{}',${id},${sessionId},'resume','{}','blocked')`;
            return rows;
        });
        try { await dispatcher.checkLimits(); expect(scan).toHaveBeenCalled(); }
        finally { scan.mockRestore(); }
        expect(messages).not.toHaveBeenCalled();
        expect((await cards.getCard(id))!.card).toMatchObject({status:"blocked",blocked_kind:"limit"});
    });
    it("keeps a limit block if delivery fails", async()=>{
        const {id,sessionId}=await start();
        await h.sql`UPDATE sessions SET status='error',termination_reason='limit_hit',termination_event_id=1 WHERE session_id=${sessionId}`;
        await h.sql`UPDATE cards SET assignee_kind='session',assignee_session_id=${sessionId},assignee_agent_id=NULL,
          status='blocked',blocked_kind='limit',limit_resume_session_id=${sessionId} WHERE id=${id}`;
        messages.mockRejectedValueOnce(new Error("delivery failed"));
        await dispatcher.checkLimits();
        expect(messages).toHaveBeenCalled();
        expect((await cards.getCard(id))!.card).toMatchObject({status:"blocked",blocked_kind:"limit"});
    });
    it("rechecks the queuer after another person answers and notifies the creator in Japanese",async()=>{
        await h.sql`INSERT INTO users(email) VALUES(${human.actorUserId}) ON CONFLICT DO NOTHING`;
        const onQuestionAsked=vi.fn();
        const resolveAccountLanguage=vi.fn(async()=>"ja" as const);
        let granted=false;
        const check=vi.fn(async (caller:{user:string},_agent:string,channel:string)=>{
            if(channel==="system" && caller.user===human.actorUserId && !granted)
                throw Object.assign(new Error("refused"),{code:"PROFILE_USE_DENIED"});
        });
        const create=vi.fn((payload:any)=>({node:{nodeId:"node-m"},command:{payload},modelPresetId:"sol"}));
        const runtime=await makeRuntime(create,vi.fn(),async(routed:any)=>{
            const p=routed.command.payload;
            await h.sql`INSERT INTO sessions(session_id,card_id,node_id,agent_id,status,model_preset) VALUES(${p.agentSessionId},${p.cardId},'node-m','agent-q','running','sol')`;
            return {type:"session_created",agentSessionId:p.agentSessionId,status:"ok"};
        },{profileUse:{require:check} as any,onQuestionAsked,resolveAccountLanguage});
        const service=await runtime.serviceProvider();
        const made=await service.createCard({...human,folderId:"dispatch-folder",title:"retry",request:"work",queue:true,
            assignee:{kind:"agent",agentId:"agent-q"},nodeId:"node-m",modelPreset:"sol",idempotencyKey:key()});
        const cardId=made.operation.target_id;
        await runtime.dispatcher.drain();
        for(const allow of [false,true]){
            const open=(await service.getCard(cardId))!.questions.filter(q=>!q.answer&&!q.withdrawn_at);
            expect(open).toHaveLength(1);
            expect(open[0]!.text).toContain("カードは開始されていません");
            expect(resolveAccountLanguage).toHaveBeenCalledWith(human.actorUserId);
            expect(onQuestionAsked).toHaveBeenCalledWith({cardId,questionId:open[0]!.id});
            expect(create).not.toHaveBeenCalled();
            granted=allow;
            await service.answerQuestion({...human,actorUserId:"helper@example.org",cardId,questionId:String(open[0]!.id),answer:"했어",idempotencyKey:key()});
            await runtime.dispatcher.drain();
        }
        expect(check.mock.calls.filter(c=>c[2]==="system").map(c=>c[0].user)).toEqual(Array(3).fill(human.actorUserId));
        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0]![0].caller_info.email).toBe(human.actorUserId);
    });
    for (const code of ["PROFILE_USE_DENIED","BACKEND_ACCOUNT_USE_DENIED"]) {
        it.each(["user","agent"])("asks on "+code+" for %s", async kind => {
            const id = await make("access");
            const actor = kind === "user" ? human : {actorKind:"agent" as const,actorSessionId:"pas"};
            if (kind === "agent") await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status) VALUES ('pas','other','supervisor','running')`;
            launch.mockRejectedValueOnce(Object.assign(new Error("private@example.org"),{code}));
            await cards.setCardStatus({...actor,cardId:id,status:"queued",idempotencyKey:key()});
            await dispatcher.drain();
            const result = (await cards.getCard(id))!;
            expect(result.card).toMatchObject({status:"blocked",blocked_kind:"question",assignee_session_id:null});
            expect(result.sessions).toHaveLength(0);
            expect(result.questions).toHaveLength(1);
            const question = result.questions[0]!;
            expect(question).toMatchObject({kind:"request",answer:null,withdrawn_at:null});
            expect(question.text).toContain(code.startsWith("PROFILE") ? "agent-q" : "default-model account on computer “node-m”");
            expect(question.text).toContain("lacks permission");
            expect(question.text).not.toMatch(/@|DENIED/);
        });
    }
    it.each(["SESSION_ISOLATION_UNAVAILABLE","WORKER_ACCOUNT_SCOPE_UNSUPPORTED","OTHER"])("keeps %s a normal failure",async code=>{
        launch.mockRejectedValueOnce(Object.assign(new Error("PROFILE_USE_DENIED"),{code}));
        const result=(await cards.getCard(await make("failure",true)))!;
        expect(result.card.blocked_kind).toBe("no_report");
        expect(result.questions).toHaveLength(0);
    });
    it("releases a failed creation reservation when the director retries the card", async () => {
        await h.sql`UPDATE system_settings SET value='{"nodeConcurrency":{"default":2}}'`;
        launch.mockRejectedValueOnce(new Error('node rejected create'));
        const id = await make('재시도', true);
        expect((await cards.getCard(id))!.card.status).toBe('blocked');
        await cards.setCardStatus({ ...human, cardId: id, status: 'queued', idempotencyKey: key() });
        await dispatcher.drain();
        const next = await make('다음 작업', true);
        expect((await cards.getCard(next))!.card.status).toBe('running');
        expect(await repo.occupancy()).toEqual({ "node-m": 2 });
    });
    it("does not send a legacy card push when a question is asked", async () => {
        const { id, sessionId } = await start();
        await cards.patchCard({ ...human, cardId: id, brief: '분석 완료', idempotencyKey: key() });
        await cards.askQuestion({ actorKind: 'agent', actorSessionId: sessionId, cardId: id, text: '방향 확인', options: ['진행'], idempotencyKey: key() });
        await dispatcher.drain();
        expect(notify).not.toHaveBeenCalled();
    });
    it("sends the answered question to its session and keeps the card running", async () => {
        const { id, sessionId } = await start();
        const [sender] = await h.sql`
          INSERT INTO users (email) VALUES (${human.actorUserId})
          ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id
        `;
        await cards.askQuestion({ actorKind: 'agent', actorSessionId: sessionId, cardId: id, text: '진행?', options: ['진행'], idempotencyKey: key() });
        await dispatcher.drain();
        await terminal(sessionId); // A completed question turn stays blocked until answered.
        await h.sql `UPDATE sessions SET status='idle' WHERE session_id=${sessionId}`;
        const q = (await cards.getCard(id))!.questions[0]!;
        await cards.answerQuestion({ ...human, cardId: id, questionId: String(q.id), answer: '진행', idempotencyKey: key() });
        await dispatcher.drain();
        expect(messages).toHaveBeenCalledWith(sessionId, `[카드 질문 답변] 카드 「작업」(${id})\n질문: 진행?\n질문 ID: ${String(q.id)}\n고른 안: 진행\n덧붙임: 없음\n카드 상태: 실행 중`,
            expect.objectContaining({ deliveryId: expect.stringMatching(new RegExp(`^card:${id}:answer:[^:]+:${sessionId}$`)) }));
        expect((await cards.getCard(id))!.card.status).toBe('running');
        expect(await h.sql`
          SELECT invoker.user_id, invoker.sender_session_id FROM steering_delivery_invokers invoker
          JOIN session_deliveries delivery USING (delivery_id)
          WHERE delivery.target_session_id = ${sessionId}
        `).toEqual([{ user_id: sender!.id, sender_session_id: null }]);
        expect(notify).not.toHaveBeenCalled();
    });
    it("sends one review alert when a card enters review and ignores later review edits", async () => {
        const { id, sessionId } = await start();
        await cards.addReport({ ...human, cardId: id, title: '보고', format: 'markdown', body: '결과', idempotencyKey: key() });
        await cards.requestCardReview({ ...human, cardId: id, idempotencyKey: key() });
        await dispatcher.drain();
        await cards.patchCard({ ...human, cardId: id, assignee: { kind: 'session', sessionId } });
        await cards.updateCardNow({ actorKind: 'agent', actorSessionId: sessionId, cardId: id, now: '추가 확인', turn: 'user', ask: '추가 확인' });
        await cards.setCardStatus({ ...human, cardId: id, status: 'review', idempotencyKey: key() });
        await dispatcher.drain();
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'review', title: '작업' }));
    });
    it("keeps manually selected running even when the session has finished", async () => {
        const { id, sessionId } = await start();
        await cards.addReport({ ...human, cardId: id, title: '보고', format: 'markdown', body: '증거', idempotencyKey: key() });
        await cards.setCardStatus({ ...human, cardId: id, status: 'review', idempotencyKey: key() });
        await dispatcher.drain();
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'review', title: '작업' }));
        await cards.setCardStatus({ ...human, cardId: id, status: 'running', idempotencyKey: key() });
        await dispatcher.drain();
        expect(messages.mock.calls.some(call=>String(call[1]).includes("검수 반려"))).toBe(false);
        await cards.setCardStatus({ ...human, cardId: id, status: 'review', idempotencyKey: key() });
        await dispatcher.drain();
        await terminal(sessionId);
        available = false;
        await h.sql `UPDATE system_settings SET value='{"nodeConcurrency":{"default":0}}'`;
        await cards.setCardStatus({ ...human, cardId: id, status: 'running', idempotencyKey: key() });
        await dispatcher.drain();
        expect((await cards.getCard(id))!.card.status).toBe('running');
    });
    it("keeps running after delivering an answer to a finished question session", async () => {
        const { id, sessionId } = await start();
        await cards.askQuestion({ actorKind: 'agent', actorSessionId: sessionId, cardId: id, text: '방향?', options: ['진행'], idempotencyKey: key() });
        await dispatcher.drain();
        await terminal(sessionId);
        const q = (await cards.getCard(id))!.questions[0]!;
        await cards.answerQuestion({ ...human, cardId: id, questionId: String(q.id), answer: 'A', idempotencyKey: key() });
        await dispatcher.drain();
        expect(launch).toHaveBeenCalledTimes(1);
        expect((await cards.getCard(id))!.card.status).toBe('running');
        expect(messages).toHaveBeenCalledWith(sessionId, `[카드 질문 답변] 카드 「작업」(${id})\n질문: 방향?\n질문 ID: ${String(q.id)}\n글 답: A\n카드 상태: 실행 중`,
            expect.objectContaining({ deliveryId: expect.stringMatching(new RegExp(`^card:${id}:answer:[^:]+:${sessionId}$`)) }));
    });
    it("delivers a late answer with attachments to a live session after completion without changing status", async () => {
        const {id,sessionId}=await start();
        await cards.askQuestion({actorKind:'agent',actorSessionId:sessionId,cardId:id,text:'뒤늦은 질문',options:['진행'],idempotencyKey:key()});
        await dispatcher.drain();
        await cards.setCardStatus({...human,cardId:id,status:'done',idempotencyKey:key()});await dispatcher.drain();
        const attachments=[{nodeId:'node-m',path:'/incoming/upload/answer.png',name:'답변.png',mimeType:'image/png'}];
        await h.sql`UPDATE cards SET attachments=${h.sql.json(attachments)} WHERE id=${id}`;
        const detail=(await cards.getCard(id))!;messages.mockClear();
        await cards.answerQuestion({...human,cardId:id,questionId:String(detail.questions[0]!.id),answer:'저장할 답',idempotencyKey:key()});await dispatcher.drain();
        expect(messages).toHaveBeenCalledWith(sessionId, `[카드 질문 답변] 카드 「작업」(${id})`
            + `\n질문: 뒤늦은 질문\n질문 ID: ${String(detail.questions[0]!.id)}\n글 답: 저장할 답\n카드 상태: 완료`,
            expect.objectContaining({ deliveryId: expect.stringMatching(new RegExp(`^card:${id}:answer:[^:]+:${sessionId}$`)) }),attachments);
        expect(messages.mock.calls[0]![1]).toBe(`[카드 질문 답변] 카드 「작업」(${id})`
            + `\n질문: 뒤늦은 질문\n질문 ID: ${String(detail.questions[0]!.id)}\n글 답: 저장할 답\n카드 상태: 완료`);
        expect((await cards.getCard(id))!.card).toMatchObject({status:'done',version:detail.card.version});
        expect((await cards.getCard(id))!.questions[0]!.answer).toBe('저장할 답');expect(launch).toHaveBeenCalledOnce();
    });
    it.each(['review','running'] as const)("delivers a late answer to a finished session and preserves explicitly selected %s", async status => {
        const {id,sessionId}=await start();
        await cards.askQuestion({actorKind:'agent',actorSessionId:sessionId,cardId:id,text:'늦은 질문',options:['진행'],idempotencyKey:key()});await dispatcher.drain();
        await terminal(sessionId);
        if(status==='review')await cards.addReport({...human,cardId:id,title:'보고',format:'markdown',body:'결과',idempotencyKey:key()});
        await cards.setCardStatus({...human,cardId:id,status,idempotencyKey:key()});await dispatcher.drain();
        const detail=(await cards.getCard(id))!;messages.mockClear();
        await cards.answerQuestion({...human,cardId:id,questionId:String(detail.questions[0]!.id),answer:'늦은 답',idempotencyKey:key()});await dispatcher.drain();
        expect(messages).toHaveBeenCalledWith(sessionId, `[카드 질문 답변] 카드 「작업」(${id})`
            + `\n질문: 늦은 질문\n질문 ID: ${String(detail.questions[0]!.id)}\n글 답: 늦은 답\n카드 상태: ${status==='review'?'검수 대기':'실행 중'}`,
            expect.objectContaining({ deliveryId: expect.stringMatching(new RegExp(`^card:${id}:answer:[^:]+:${sessionId}$`)) }));
        expect(messages.mock.calls[0]![1]).toBe(`[카드 질문 답변] 카드 「작업」(${id})`
            + `\n질문: 늦은 질문\n질문 ID: ${String(detail.questions[0]!.id)}\n글 답: 늦은 답\n카드 상태: ${status==='review'?'검수 대기':'실행 중'}`);
        expect((await cards.getCard(id))!.card).toMatchObject({status,version:detail.card.version});
        expect(launch).toHaveBeenCalledOnce();
    });
    it.each(['completion','version change'])("does not requeue an automatic answer resume superseded by %s during delivery",async change=>{
        const {id,sessionId}=await start();
        await cards.askQuestion({actorKind:'agent',actorSessionId:sessionId,cardId:id,text:'재개?',options:['진행'],idempotencyKey:key()});await dispatcher.drain();await terminal(sessionId);
        messages.mockImplementationOnce(async()=>{
            if(change==='completion')await cards.setCardStatus({...human,cardId:id,status:'done',idempotencyKey:key()});
            else await cards.patchCard({...human,cardId:id,brief:'새 요청',idempotencyKey:key()});
        });
        const q=(await cards.getCard(id))!.questions[0]!;
        await cards.answerQuestion({...human,cardId:id,questionId:String(q.id),answer:'예',idempotencyKey:key()});await dispatcher.drain();
        expect((await cards.getCard(id))!.card.status).toBe(change==='completion'?'done':'running');expect(launch).toHaveBeenCalledOnce();expect(warn).not.toHaveBeenCalled();
    });
    it("keeps unavailable presets queued and resumes only after the assigned session hits its limit", async () => {
        available = false;
        const id = await make('한도', true);
        expect((await cards.getCard(id))!.card).toMatchObject({ status: 'queued', blocked_kind: null });
        expect(launch).not.toHaveBeenCalled();
        available = true;
        await dispatcher.checkLimits();
        await dispatcher.drain();
        const sessionId = String((await cards.getCard(id))!.sessions[0]!.session_id);
        await cards.patchCard({ ...human, cardId: id, assignee: { kind: 'session', sessionId } });
        available = false;
        await terminal(sessionId, 'limit_hit');
        expect((await cards.getCard(id))!.card.blocked_kind).toBe('limit');
        available = true;
        await dispatcher.checkLimits();
        await dispatcher.drain();
        expect(messages).toHaveBeenCalledWith(sessionId, expect.stringContaining('한도가 풀려 재개한다. 첫 행동은 WIP 커밋이다.\n\n## 카드 현황'));
        expect(launch).toHaveBeenCalledTimes(1);
    });
    it("skips human or missing assignees and honors node-specific zero capacity", async () => {
        const id = await make('담당');
        await cards.patchCard({ ...human, cardId: id, assignee: { kind: 'human' }, idempotencyKey: key() });
        await cards.setCardStatus({ ...human, cardId: id, status: 'queued', idempotencyKey: key() });
        await dispatcher.drain();
        expect((await cards.getCard(id))!.card).toMatchObject({ status: 'queued', blocked_detail: '담당 에이전트 없음' });
        expect(launch).not.toHaveBeenCalled();
        await h.sql `UPDATE system_settings SET value='{"nodeConcurrency":{"default":1,"node-m":0}}'`;
        const next = await make('상한', true);
        expect((await cards.getCard(next))!.card.status).toBe('queued');
    });
    it("returns 409 for a stale settings PUT and rejects negative or fractional concurrency", async () => {
        const sql = createFolderContentSqlAdapter(h.liveSql);
        const app = Fastify();
        registerCardDispatchSettingsRoutes(app, { currentEmail: () => human.actorUserId, isAdminEmail: () => true,
            get: () => readCardDispatchSettings(sql), put: input => updateCardDispatchSettings(sql, input) });
        try {
            const settings = (await app.inject({ method: 'GET', url: '/api/settings/card-dispatch' })).json();
            expect(settings.settings.nodeConcurrency).toEqual({ default: 1 });
            expect(typeof settings.settings.version).toBe('number');
            const saved = await app.inject({ method: 'PUT', url: '/api/settings/card-dispatch', payload: { nodeConcurrency: { default: 1 },
                reviewMeetsDependency: true, startReleasedDependents: true, expectedVersion: settings.settings.version } });
            expect(saved.statusCode).toBe(200);
            expect(saved.json().settings).toMatchObject({ reviewMeetsDependency: true, startReleasedDependents: true, version: settings.settings.version + 1 });
            await h.sql `UPDATE system_settings SET value='{"nodeConcurrency":{"default":1}}',version=1`;
            const payload = { nodeConcurrency: { default: 2 }, expectedVersion: 1 };
            expect((await app.inject({ method: 'PUT', url: '/api/settings/card-dispatch', payload })).statusCode).toBe(200);
            expect((await app.inject({ method: 'PUT', url: '/api/settings/card-dispatch', payload })).statusCode).toBe(409);
            for (const value of [-1, 0.5])
                expect((await app.inject({ method: 'PUT', url: '/api/settings/card-dispatch', payload: { nodeConcurrency: { default: value }, expectedVersion: 2 } })).statusCode).toBe(422);
        }
        finally {
            await app.close();
        }
    });
    it("accepts the agent question HTTP contract and returns 201 without replaying the alert", async () => {
        const { id, sessionId } = await start();
        const app = Fastify();
        registerCardRoutes(app, { nodeCredentials: null, cardServiceProvider: async () => cards, provider: { listFolders: () => [{ id: 'dispatch-folder' }], listSessionAssignments: () => ({}) },
            accessProvider: { resolveAccess: () => ({ restricted: false, allowedFolderIds: [] }) }, authBearerToken: 'test', environment: 'production' });
        try {
            const request = { method: 'POST' as const, url: `/api/cards/${id}/questions`, headers: { 'x-soulstream-agent-session-id': sessionId, authorization: 'Bearer test' },
                payload: { text: '허용?', options: ['예'], idempotencyKey: key() } };
            expect((await app.inject(request)).statusCode).toBe(201);
            await dispatcher.drain();
            expect((await app.inject(request)).statusCode).toBe(201);
            await dispatcher.drain();
            expect(notify).not.toHaveBeenCalled();
        }
        finally {
            await app.close();
        }
    });
});
it("assembles the exact card execution first prompt", () => {
    expect(buildCardPrompt({ cardId: 'c1', folderId: 'f1', title: '작업', detail: { card: { version: 1, now: null, items: [] }, questions: [] }, folderName: '실험', request: '원문', brief: '경과', reason: '검증 보완',
        running: [{ id: 'c2', folder_id: 'f1', number: 42, title: '다른 작업' }] })).toMatchSnapshot();
});
it("runs card availability from the existing recurring scheduler tick", async () => {
    const onTick = vi.fn();
    const scheduler = new RecurringJobScheduler({ service: {} as RecurringJobService,
        repository: { listDueJobs: async () => [], listActiveRuns: async () => [] } as unknown as RecurringJobRepository, onTick });
    await scheduler.tick();
    expect(onTick).toHaveBeenCalledOnce();
    await scheduler.stop();
});
it("reuses existing push fan-out and folder exclusions for card questions and reviews", async () => {
    const send = vi.fn(async () => ({ ok: true, invalidToken: false }));
    const notifier = new PushNotifier({
      canRead: async () => true, provider: { send }, repository: { listTokens: async () => [{ deviceId: 'd', expoToken: 'token' }] } as never,
        catalog: { findSessionFolderId: () => undefined, listFolders: () => [{ id: 'hidden', settings: { excludeFromNotification: true } }] },
        sessionLookup: () => undefined, loadSessionReviewState: async () => undefined, resolveNodeEmail: () => 'owner@example.com',
        foregroundObservers: new SessionForegroundObserverTracker(), onWarning: vi.fn() });
    await notifier.notifyCard({ nodeId: 'node', cardId: 'c', folderId: 'f', title: '카드', kind: 'question', question: '질문 본문' }, "owner@example.com");
    await notifier.notifyCard({ nodeId: 'node', cardId: 'c', folderId: 'f', title: '카드', kind: 'review' }, "owner@example.com");
    await notifier.notifyCard({ nodeId: 'node', cardId: 'c', folderId: 'hidden', title: '제외', kind: 'review' }, "owner@example.com");
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith('token', '검수 요청: 카드', '검수 요청: 카드', expect.objectContaining({ cardId: 'c', kind: 'card_review' }));
    await notifier.close();
});
