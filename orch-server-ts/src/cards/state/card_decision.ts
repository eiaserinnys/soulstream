import { matches, type Policy } from "./card_rules.js";
import type { ServerEvidenceStage } from './card_server_command.js';
import { transition } from 'xstate';
import { cardDecisionMachine } from './card_decision_machine.js';
import { deriveCardActor, deriveCardDecisionFacts, type CardCommand, type CardDecisionEvidence } from './card_decision_facts.js';
import type { CardBinding, CardWriteStep } from './card_write_intent.js';
import { rowToStateValue, stateValueToColumns, type CardStateValue } from './card_state_value.js';
export interface DecisionAction {type:string;params?:{evidenceStage?:ServerEvidenceStage;stage?:'claim'|'question'|'move'|'item'|'state'|'questions';kind?:CardWriteStep['kind'];fields?:Record<string,CardBinding>;failure?:string;guard?:string}}
export type CardDecision={kind:'needsEvidence';stage:ServerEvidenceStage;next:CardStateValue;actions:DecisionAction[]}| {kind:'apply'|'noop';next:CardStateValue;actions:DecisionAction[]}|{kind:'reject';next:CardStateValue;actions:DecisionAction[];policy?:{ruleId:string;guidance:string};failure:{id:string;guard:string}};
export type GuardFilter = {allowed:true}|{allowed:false;ruleId:string;guidance:string};
export function plannedCardStatus(result:CardDecision):string {
 return stateValueToColumns(result.next).status;
}
/** After the actor-only entrance check, a locked row and SQL evidence enter one transition. */
export function decideCardTransition(row:Record<string,any>|null,questions:readonly Record<string,any>[],evidence:CardDecisionEvidence,command:CardCommand,actor:Record<string,any>,checkedAt:number,policy?:Policy):CardDecision {
 const result=baseDecision(row,questions,evidence,command,actor,checkedAt);
 return filterCardDecision(row,questions,command,result,policy);
}
export function filterCardDecision(row:Record<string,any>|null,questions:readonly Record<string,any>[],command:CardCommand,result:CardDecision,policy?:Policy,guard?:GuardFilter):CardDecision {
 if(row && result.kind==="apply" && (policy || guard)){
   const to=stateValueToColumns(result.next).status;
   if(to!==row.status || command.type==="SET_STATUS" || command.type==="REQUEST_REVIEW") {
     for(const rule of policy?.rules ?? []){
       if(rule.effect.type==="deny" && matches(rule,row.status,to,policy!.facts))return {kind:"reject",next:rowToStateValue(row,questions),actions:[],failure:{id:"policy",guard:rule.id},policy:{ruleId:rule.id,guidance:rule.effect.guidance}};
     }
     if(guard && !guard.allowed) return {kind:"reject",next:rowToStateValue(row,questions),actions:[],failure:{id:"policy",guard:guard.ruleId},policy:{ruleId:guard.ruleId,guidance:guard.guidance}};
   }
 }
 return result;
}
function baseDecision(row:Record<string,any>|null,questions:readonly Record<string,any>[],evidence:CardDecisionEvidence,command:CardCommand,actor:Record<string,any>,checkedAt:number):CardDecision {
 const facts=deriveCardDecisionFacts(row,questions,evidence,command,actor,checkedAt);
 const snapshot=cardDecisionMachine.resolveState({value:rowToStateValue(row,questions),context:{}});
 const [next,actions]=transition(cardDecisionMachine,snapshot,{type:command.type,actor:deriveCardActor(row,questions,command,actor),facts});
 const selected=actions as DecisionAction[];
 const verdict=selected.find(a=>['needsEvidence','apply','noop','reject'].includes(a.type))!;
 if(verdict.type==='needsEvidence')return {kind:'needsEvidence',stage:verdict.params!.evidenceStage!,next:next.value as CardStateValue,actions:selected};
 if(verdict.type==='reject')return {kind:'reject',next:next.value as CardStateValue,actions:selected,failure:{id:verdict.params!.failure!,guard:verdict.params!.guard!}};
 return {kind:verdict.type as 'apply'|'noop',next:next.value as CardStateValue,actions:selected};
}
