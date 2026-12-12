import { isTerminalSessionStatus } from '../../session/session_status.js';
import { isUsageLimitTermination } from '../../session/session_limit_termination.js';
import type { LimitResumeOwner } from '../card_limit_auto_resume.js';
import type { CardWorkExecution } from '../card_work_lifecycle.js';
import type { CardDecisionEvidence } from './card_decision_facts.js';
import { CARD_SERVER_EVIDENCE_STAGES, type ServerEvidenceStage } from './card_server_command.js';

export interface EvidenceSession extends LimitResumeOwner {
 card_id?:string;execution_registration_id?:string;execution_command_id?:string;
}
export interface EvidenceCard {assignee_session_id:string|null}
export interface ServerEvidenceRows {
 sessions:EvidenceSession[];
 executionStatusChanged:boolean;
}
export interface ServerEvidenceCommand {type:string;sessionId?:string;execution?:CardWorkExecution;terminationEventId?:number|null}
export interface ServerFenceEvidence {
 loaded:readonly ServerEvidenceStage[];execution?:boolean;
 claimCandidates?:readonly {session_id:string}[];actorSessionId?:string|null;
 sessionCardId?:string|null;statusChanged?:boolean;pendingRows?:readonly unknown[];
 owner?:LimitResumeOwner;terminationEventId?:number|null;resumeAt?:Date|null;
}
export function workExecutionMatches(worker:EvidenceSession|undefined,execution:CardWorkExecution|undefined):boolean {
 return !!worker&&worker.execution_registration_id===execution?.registrationId&&worker.execution_command_id===execution?.executionCommandId
  &&!isTerminalSessionStatus(worker.status);
}

/** One pure constructor for runtime fence results and frozen-row replay. No state permissions live here. */
export function serverCardEvidence(input:ServerFenceEvidence|{rows:ServerEvidenceRows;card:EvidenceCard;command:ServerEvidenceCommand;
 actorSessionId:string|null;requests:{state:string}[];claimCandidates:{session_id:string}[];resumeAt:Date|null}):CardDecisionEvidence {
 if('rows' in input){
  const {rows:r,card:c,command:q,actorSessionId:s}=input;
  const worker=r.sessions.find(w=>w.session_id===s),owner=r.sessions.find(w=>w.session_id===c.assignee_session_id);
  return {...serverCardEvidence({loaded:[...new Set(Object.values(CARD_SERVER_EVIDENCE_STAGES).flat())],execution:workExecutionMatches(worker,q.execution),
   claimCandidates:input.claimCandidates,actorSessionId:s,
   sessionCardId:r.sessions.find(w=>w.session_id===q.sessionId)?.card_id,statusChanged:r.executionStatusChanged,pendingRows:input.requests.filter(q=>q.state==='pending'),
   owner,terminationEventId:q.terminationEventId,resumeAt:input.resumeAt})};
 }
 const e:CardDecisionEvidence={loaded:input.loaded};
 // Missing steps stay absent, rather than becoming negative evidence.
 for(const stage of input.loaded)switch(stage){
 case 'execution':e.execution=input.execution;break;
 case 'claim':e.claim=!!input.actorSessionId&&!!input.claimCandidates?.some(s=>s.session_id===input.actorSessionId);break;
 case 'executionSession':e.sessionCardId=input.sessionCardId??undefined;break;
 case 'executionStatus':e.statusChanged=input.statusChanged;break;
 case 'pending':e.pending=!!input.pendingRows?.length;break;
 case 'termination':e.termination=!!input.owner&&isUsageLimitTermination(input.owner)&&input.owner.termination_event_id===input.terminationEventId;break;
 case 'limitReset':e.resumeAt=input.resumeAt;break;
 }
 return e;
}
