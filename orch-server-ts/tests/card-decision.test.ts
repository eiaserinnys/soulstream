import { expect, it } from 'vitest';
import { decodeCardDecision } from '../src/cards/state/card_decision_decoder.js';
import { decideCardTransition } from '../src/cards/state/card_decision.js';
import { reviewCardNowFromCheckedAsk } from '../src/cards/card_item_rules.js';
import { rowToStateValue, stateValueToColumns } from '../src/cards/state/card_state_value.js';

const row = { status: 'running', blocked_kind: null, blocked_detail: null, archived: false, assignee_kind: 'session', assignee_session_id: 'owner', wake_at: null, limit_resume_session_id: null, limit_resume_at: null };
it('keeps rejected commands in all stored regions', () => {
  const result = decideCardTransition(row, [], {}, { type: 'SET_STATUS', status: 'done' }, { kind: 'agent', sessionId: 'other' }, 0);
  expect(result.kind).toBe('reject');
  expect(result.next).toEqual(rowToStateValue(row, []));
});
it('lets a supervising persistent session complete a review card only', () => {
  const review = { ...row, status: 'review' };
  const command = { type: 'SET_STATUS' as const, status: 'done' as const };
  const actor = { kind: 'agent', sessionId: 'pas' };
  const allowed = decideCardTransition(review, [], { supervises: true }, command, actor, 0);
  expect(allowed.kind).toBe('apply');
  expect(allowed.next).toMatchObject({ status: { off: 'done' } });
  const denied = decideCardTransition(review, [], { supervises: false }, command, actor, 0);
  expect(denied.kind).toBe('reject');
  if (denied.kind === 'reject') expect(denied.failure.guard).toBe('reject.SET_STATUS.statusOwner');
});
it('does not extend the supervising exception past review and done', () => {
  const actor = { kind: 'agent', sessionId: 'pas' };
  const toTodo = decideCardTransition({ ...row, status: 'review' }, [], { supervises: true }, { type: 'SET_STATUS', status: 'todo' }, actor, 0);
  expect(toTodo.kind).toBe('reject');
  const fromRunning = decideCardTransition(row, [], { supervises: true }, { type: 'SET_STATUS', status: 'done' }, actor, 0);
  expect(fromRunning.kind).toBe('reject');
});
it('changes question and status together in one pure transition', () => {
  const result = decideCardTransition(row, [], {}, { type: 'ASK_QUESTION', text: '확인', options: ['진행'] }, { kind: 'agent', sessionId: 'owner' }, 0);
  expect(result.kind).toBe('apply');
  expect(result.next).toMatchObject({ question: 'open', status: { on: { talk: 'question' } } });
  expect(result.actions.some((a: any) => a.type === 'writeStatus')).toBe(true);
});
it('round trips every persisted state dimension', () => {
  for (const status of ['todo', 'queued', 'running', 'blocked', 'supervisor_review', 'review', 'awaiting_verification', 'on_hold', 'done', 'cancelled']) {
    const r = { ...row, status };
    expect(stateValueToColumns(rowToStateValue(r, [])).status).toBe(status);
  }
});

it('permits only the supervisor to promote and the assignee to reopen supervisor review', () => {
  const card = { ...row, status: 'supervisor_review', now: { text: '', turn: 'outside', ask: '결과 확인', updatedAt: '2026-01-01', sessionId: 'owner' } };
  const command = { type: 'SET_STATUS' as const, status: 'review' as const };
  const actor = { kind: 'agent', sessionId: 'pas' };
  const allowed = decideCardTransition(card, [], { supervises: true }, command, actor, 0);
  expect(allowed.kind).toBe('apply');
  const promoted = { ...card.now, turn: 'user' };
  const writes = decodeCardDecision(allowed, { card, command, actor, now: new Date(0), eventId: null, values: { 'formatted.promotion': promoted } });
  expect(writes[0]!.fields).toMatchObject({ status: 'review', now: promoted });
  expect(decideCardTransition(card, [], { supervises: false }, command, actor, 0).kind).toBe('reject');
  expect(decideCardTransition(card, [], {}, { type: 'SET_STATUS', status: 'running' }, { kind: 'agent', sessionId: 'owner' }, 0).kind).toBe('apply');
  expect(decideCardTransition({ ...card, status: 'review' }, [], { supervises: true }, { type: 'SET_STATUS', status: 'supervisor_review' }, actor, 0).kind).toBe('reject');
  const owner={kind:'agent',sessionId:'owner'};
  const enter={type:'SET_STATUS' as const,status:'supervisor_review' as const};
  const fromReview={...card,status:'review'};
  const entered=decideCardTransition(fromReview, [], {}, enter, owner, 0);
  const outside={...card.now,turn:'outside'};
  expect(decodeCardDecision(entered,{card:fromReview,command:enter,actor:owner,now:new Date(0),eventId:null,values:{'formatted.supervisorReview':outside}})[0]!.fields.now).toEqual(outside);
});

it('preserves verification reservations for assignment-only writes',()=>{
 const r={...row,status:'awaiting_verification',wake_at:'2026-11-12T00:00:00.000Z',waiting_for:'확인'};
 for(const type of ['PATCH_CARD_CONTROL','REGISTER_REPLACEMENT','NOTE_MISSING'] as const){
 const command={type,assignee:{kind:'session',sessionId:'new-owner'},sessionId:'new-owner'};
 const result=decideCardTransition(r,[],{previousOwnerMatch:true},command,{kind:'agent',sessionId:'pas'},0);
 expect(result.kind).toBe('apply');expect(result.next.reservation).toBe('verify');
 }
 const explicit=decideCardTransition(r,[],{claim:false},{type:'SET_STATUS',status:'blocked',blockedKind:'limit'},{kind:'user',sessionId:null},0);
 expect(explicit.next.reservation).toBe('none');
});
it('writes the replacement notice when registered replacement clears a limit reservation',()=>{
 const r={...row,status:'blocked',blocked_kind:'limit',limit_resume_session_id:'owner'};
 const actor={kind:'agent',sessionId:'pas'},command={type:'REGISTER_REPLACEMENT' as const,sessionId:'new-owner'};
 const result=decideCardTransition(r,[],{previousOwnerMatch:true},command,actor,0);
 expect(result.kind).toBe('apply');expect(result.next.reservation).toBe('none');
 const notice={text:'담당이 바뀌어 자동 재개 예약을 해제했습니다'};
 const writes=decodeCardDecision(result,{card:r,command,actor,now:new Date(0),eventId:null,values:{'formatted.replacement':notice}});
 expect(writes).toHaveLength(1);
 expect(writes[0]!.fields).toMatchObject({assignee_session_id:'new-owner',limit_resume_session_id:null,limit_resume_at:null,now:notice});
});
it('preserves the eligible caller claim during bulk status changes',()=>{
 const r={...row,status:'todo',assignee_kind:'agent',assignee_agent_id:'worker',assignee_session_id:null};
 const actor={kind:'agent',sessionId:'candidate'},command={type:'BULK_SET_STATUS' as const,status:'queued'};
 const result=decideCardTransition(r,[],{loaded:['ownerState','claim'],claim:true,ownerState:'missing'},command,actor,0);
 expect(result.kind).toBe('apply');expect(result.next.assignee).toBe('session');
 const writes=decodeCardDecision(result,{card:r,command,actor,now:new Date(0),eventId:1,queuePosition:'Q'});
 expect(writes).toHaveLength(1);
 expect(writes[0]!.fields).toMatchObject({status:'queued',assignee_kind:'session',assignee_session_id:'candidate',assignee_agent_id:null});
});
it('preserves direct comment precedence while accepting the followup entrance',()=>{
 const r={...row,items:[{id:1}]},actor={kind:'agent',sessionId:'other'};
 const direct=decideCardTransition(r,[],{}, {type:'ADD_COMMENT',body:'상황 전달',entrance:'direct'},actor,0);
 expect(direct.kind).toBe('reject');
 if(direct.kind==='reject')expect(direct.failure.guard).toBe('reject.ADD_COMMENT.otherAssignee');
 const followup=decideCardTransition({...r,items:[]},[],{}, {type:'ADD_COMMENT',body:'후속',mode:'spoken',entrance:'followup'},actor,0);
 expect(followup.kind).toBe('noop');
});

it('decodes final status, completion and reservation writes together',()=>{
 const r={...row,status:'awaiting_verification',wake_at:'2026-11-12T00:00:00.000Z',waiting_for:'확인'};
 const actor={kind:'user',sessionId:null},command={type:'SET_STATUS' as const,status:'done' as const};
 const decision=decideCardTransition(r,[],{},command,actor,0);
 const values={card:r,command,actor,now:new Date(0),eventId:null};
 const [full]=decodeCardDecision(decision,values);
 expect(full!.fields).toMatchObject({wake_at:null,waiting_for:null,limit_resume_session_id:null,limit_resume_at:null});
 expect(full!.fields).toMatchObject({status:'done',completed_kind:'user',completed_at:new Date(0)});
 const verify={type:'SET_STATUS' as const,status:'awaiting_verification' as const,wakeAt:'2026-11-12T00:00:00.000Z',waitingFor:'확인'};
 const next=decideCardTransition(row,[],{},verify,actor,Date.parse('2026-11-11T00:00:00.000Z'));
 expect(decodeCardDecision(next,{...values,card:row,command:verify})[0]!.fields).toMatchObject({wake_at:verify.wakeAt,waiting_for:'확인'});
});

const previousNow = { text: '작업 중', ask: null, turn: 'agent' as const, updatedAt: '2026-01-01', sessionId: 'owner' };
it.each([{ ask: '결과 확인', expected: { text: '', ask: '결과 확인', turn: 'user' } }, { ask: undefined, expected: null }])(
  'replaces the current now on review with ask $ask', ({ ask, expected }) => {
    const card = { ...row, now: previousNow }, actor = { kind: 'agent', sessionId: 'owner' };
    const command = { type: 'REQUEST_REVIEW' as const, ...(ask === undefined ? {} : { ask }) };
    const decision = decideCardTransition(card, [], {}, command, actor, 0);
    expect(decision.kind).toBe('apply');
    const writes = decodeCardDecision(decision, { card, command, actor, now: new Date(0), eventId: null,
      lazy: { 'formatted.review': () => reviewCardNowFromCheckedAsk(previousNow, ask, new Date(0).toISOString(), 'owner') } });
    expect(writes[0]!.fields.now).toEqual(expected === null ? null : expect.objectContaining(expected));
  });
it.each(['SET_STATUS', 'BULK_SET_STATUS'] as const)('%s clears now on off-board statuses and keeps verification now', type => {
  const card = type === 'SET_STATUS' ? { ...row, now: previousNow } : { ...row, status: 'todo', assignee_kind: 'none', assignee_session_id: null, now: previousNow };
  for (const actor of [{ kind: 'user', sessionId: null }, { kind: 'agent', sessionId: 'owner' }]) {
    for (const status of ['done', 'cancelled', 'on_hold', 'awaiting_verification'] as const) {
      const command = { type, status, ...(status === 'awaiting_verification' ? { wakeAt: '2026-11-12T00:00:00.000Z', waitingFor: '확인' } : {}) };
      const decision = decideCardTransition(card, [], type === 'BULK_SET_STATUS' ? { loaded: ['ownerState', 'claim'], claim: actor.kind === 'agent' } : {}, command, actor, Date.parse('2026-11-11T00:00:00.000Z'));
      expect(decision.kind).toBe('apply');
      const verificationNow = { text: '검증 대기' };
      const writes = decodeCardDecision(decision, { card, command, actor, now: new Date(0), eventId: null, values: { 'formatted.verification': verificationNow } });
      expect(writes[0]!.fields.now).toEqual(status === 'awaiting_verification' ? verificationNow : null);
    }
  }
});
