import { stateValueToColumns } from './card_state_value.js';
import { createCardBindingResolver, decodeCardWriteIntent, type CardBindingValues, type CardWriteStep } from './card_write_intent.js';
import type { CardDecision } from './card_decision.js';
import { CARD_DECISION_SPREAD_KEYS } from './card_columns.js';
declare const decoded:unique symbol;
/** Only decodeCardDecision creates one; the brand keeps hand-built writes out of the decision patch. */
export interface DecodedCardWrite {readonly [decoded]:true;stage:string;kind:CardWriteStep['kind'];fields:Record<string,unknown>}
function spread(name:'control'|'assignment',value:unknown):Record<string,unknown>|undefined {
 if(value===undefined)return undefined;
 const allowed:readonly string[]=CARD_DECISION_SPREAD_KEYS[name];
 for(const key of Object.keys(value as Record<string,unknown>))if(!allowed.includes(key))throw new Error(`Card decision ${name} spread cannot carry ${key}`);
 return value as Record<string,unknown>;
}
const STAGES=['claim','question','move','item','state','questions'] as const;
/** Field serialization and binding only. Region/command policy is selected by the machine. */
export function decodeCardDecision(decision:CardDecision,values:CardBindingValues):DecodedCardWrite[] {
 if(decision.kind!=='apply')return [];
 const columns=stateValueToColumns(decision.next);
 const resolve=createCardBindingResolver(values);
 const groups=new Map<string,DecodedCardWrite>();
 for(const action of decision.actions){
 const p=action.params;
 if(!p)continue;
 let fields:Record<string,unknown>|undefined;
 switch(action.type){
 case 'write':fields=decodeCardWriteIntent([{kind:p.kind!,fields:p.fields!}],values,resolve)[0];break;
 case 'writeStatus':fields={status:columns.status,blocked_kind:columns.blocked_kind};break;
 case 'writeAssignee':fields={assignee_kind:columns.assignee_kind};break;
 case 'writeArchive':fields={archived:columns.archived};break;
 case 'clearLimit':fields={limit_resume_session_id:null,limit_resume_at:null};break;
 case 'spreadControl':fields=spread('control',resolve('command.control'));break;
 case 'spreadCreateAssignment':fields=spread('assignment',resolve('command.assignment'));break;
 }
 if(!fields)continue;
 const stage=p.stage!,kind=p.kind??'card',key=`${stage}:${kind}`;
 const group=groups.get(key)??{stage,kind,fields:{}} as DecodedCardWrite;
 Object.assign(group.fields,fields);groups.set(key,group);
 }
 return [...groups.values()].sort((a,b)=>STAGES.indexOf(a.stage as any)-STAGES.indexOf(b.stage as any));
}
