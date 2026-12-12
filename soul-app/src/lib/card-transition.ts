import type { CardExecutionState } from '../../../packages/soul-ui/src/cards/card-execution-state';
import {ApiHttpError} from '../api/clientCore';
import type { ApiClient } from '../api/client';
import type { CardStatus } from '../../../packages/wire-schema/generated/typescript/index';
import type { CardDetail, CardDto, CardExecutionResult, CardMutationResult } from '../api/cardTypes';
import { captureAuthScope, subscribeAuthScope } from './auth-scope';
import { useCardStore } from '../store/cardStore';
import { mutateCard } from './optimistic/card-mutations';
import { cardBoardStatusLabel } from '../../../packages/soul-ui/src/lib/card-board-status-labels';
import { getAppLanguage, translate, translateShared } from '../i18n/appI18n';
import { cardExecutionRefusalMessage } from '../../../packages/soul-ui/src/cards/card-execution-refusal';
import { cardDependencyStopReason, type CardDependency } from '../../../packages/wire-schema/src/card_dependency_display';

type Attempt={key:string;version:number;requestId?:string;timer?:ReturnType<typeof setTimeout>;deadline?:number;timeout?:ReturnType<typeof setTimeout>};
const executionAttempts=new Map<string,Attempt>();
const states=new Map<string,CardExecutionState>();
export const cardExecutionState=(id:string)=>states.get(id);
/** 선행 카드 한 장의 상태 칩 글. 웹 cardDependencyStatus처럼 todo는 「드래프트」, 충족되지 않은 채 보관된 선행은 「보관됨」이다. */
export function cardDependencyStatus(dep: CardDependency): { label: string; tone: 'error' | 'neutral' } {
  return cardDependencyStopReason(dep) === 'archived' ? { label: translate('cards:archived'), tone: 'error' } : { label: cardBoardStatusLabel(dep.status, translateShared), tone: 'neutral' };
}
export const cardDependencyLabel = (dep: CardDependency) => dep.number == null ? dep.title : `#${dep.number}`;
export const unmetCardDependencies = (card: Pick<CardDto, 'dependsOn'>) => card.dependsOn?.filter(dep => !dep.met) ?? [];
export const cardDependencyStartTitle = () => translate('cards:dependenciesIncomplete');
export function cardDependencyStartMessage(card: Pick<CardDto, 'dependsOn'>) {
  const names = unmetCardDependencies(card).map(dep => `${cardDependencyLabel(dep)}(${cardDependencyStatus(dep).label})`).join(', ');
  return translate('cards:dependenciesStartPrompt', { dependencies: names });
}
/** 사용자가 시작 확인에서 취소했다. 실패가 아니므로 안내를 띄우지 않는다. */
export class CardTransitionDeclined extends Error { constructor() { super('Card start declined by the user.'); } }
export class CardExecutionSettingsRequired extends Error {constructor(readonly card:CardDto){super(translate('app-cards:error.executionSettingsRequired'));}}
const writes = new Map<string,{next:CardStatus;promise:Promise<CardMutationResult>}>();
const listeners = new Set<() => void>();
export const cardWritePending = (id: string) => writes.has(id);
export const subscribeCardWrites = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const notify = () => listeners.forEach((listener) => listener());
subscribeAuthScope(()=>{for(const attempt of executionAttempts.values()){clearTimeout(attempt.timer);clearTimeout(attempt.timeout);}executionAttempts.clear();states.clear();writes.clear();notify();});
function serverError(error:unknown):{code?:string;reason?:string;params?:Record<string,unknown>;message?:string}|undefined{
  if(!(error instanceof ApiHttpError))return undefined;
  try{return JSON.parse(error.body)?.detail?.error;}catch{return undefined;}
}
export function cardExecutionProblem(error:unknown){
  const failure=serverError(error);
  return cardExecutionRefusalMessage({status:Number((error as {status?:number})?.status),reason:failure?.reason,params:failure?.params,detail:failure?.message},translateShared,getAppLanguage());
}
function apply(result:CardExecutionResult){
  const store=useCardStore.getState(),detail=store.details[result.card.id];
  if(detail)store.putDetail({...detail,card:result.card});else store.putCard(result.card);
}
const sameStatusOnly=(source:CardDto)=>(current:CardDto)=>current.status===source.status?null:new Error(translate('app-cards:error.statusChanged'));
function latestCard(source:CardDto):CardDto{
  const {rows,details}=useCardStore.getState();
  return [rows[source.id],details[source.id]?.card].reduce<CardDto>((latest,card)=>card&&card.version>=latest.version?card:latest,source);
}
function start(api:ApiClient,card:CardDto,attempt:Attempt){
  if(attempt.requestId)return api.getCardExecution(card.id,attempt.requestId);
  return mutateCard(card,{operationId:attempt.key,patch:{status:'running'},conflictError:sameStatusOnly(card),
    send:version=>{attempt.version=version;return api.executeCard(card.id,version,attempt.key);}});
}
async function execute(api:ApiClient,card:CardDto,attempt:Attempt,scope:string):Promise<CardExecutionResult>{
  const id=card.id;
  try{
    const result=await start(api,card,attempt);
    if(captureAuthScope().generation!==scope)throw new Error(translate('cards:executionCheckCancelled'));
    attempt.requestId=result.execution.requestId;apply(result);
    if(result.execution.state==='pending'){
      if(!attempt.deadline){
        attempt.deadline=Date.now()+30000;
        attempt.timeout=setTimeout(()=>{
          clearTimeout(attempt.timer);
          states.set(id,{phase:'delayed',message:translate('cards:executionDelayed')});notify();
        },30000);
      }
      const delayed=Date.now()>=attempt.deadline;
      states.set(id,{phase:delayed?'delayed':'pending',message:translate(delayed?'cards:executionDelayed':'cards:starting')});
      if(!delayed)attempt.timer=setTimeout(()=>{
        if(captureAuthScope().generation!==scope||executionAttempts.get(id)!==attempt)return;
        void tracked(id,()=>execute(api,card,attempt,scope)).catch(()=>undefined);
      },1000);
    }else{clearTimeout(attempt.timeout);executionAttempts.delete(id);states.delete(id);}
    notify();return result;
  }catch(error){
    if(captureAuthScope().generation===scope){
      clearTimeout(attempt.timeout);clearTimeout(attempt.timer);
      if([400,403,404,409,422].includes(Number((error as {status?:number}).status)))executionAttempts.delete(id);
      if(serverError(error)?.code==='CARD_EXECUTION_SETTINGS_REQUIRED'){states.delete(id);notify();throw new CardExecutionSettingsRequired(useCardStore.getState().rows[id]);}
      const message=cardExecutionProblem(error);states.set(id,{phase:'error',message});notify();throw new Error(message);
    }
    throw error;
  }
}
function tracked(id:string,operation:()=>Promise<CardMutationResult>,next:CardStatus='running'){
  const work=operation();writes.set(id,{next,promise:work});notify();
  return work.finally(()=>{if(writes.get(id)?.promise===work)writes.delete(id);notify();});
}
/** Only an unchanged selection is a no-op; workflow state does not restrict moves. */
export function cardTransitionProblem(detail: Pick<CardDetail, 'card'>, next: CardStatus): string | null {
  if (next !== 'running' && detail.card.status === next) return translate('app-cards:error.sameStage');
  return null;
}
export function performCardTransition(api: ApiClient, source: CardDto, next: CardStatus, operationId: string,
  reason?: string, isActive: () => boolean = () => true, confirmStart?: (card: CardDto) => Promise<boolean>):Promise<CardMutationResult> {
  const existing=writes.get(source.id);
  if(existing)return next==='running'&&existing.next==='running'?existing.promise:Promise.reject(new Error(translate('app-cards:error.saving')));
  const scope = captureAuthScope().generation;
  return tracked(source.id,async()=>{
    if (!isActive()) throw new Error(translate('app-cards:error.moveCancelled'));
    const card = latestCard(source);
    if (next !== 'running' && card.status !== source.status) throw new Error(translate('app-cards:error.statusChanged'));
    const problem = cardTransitionProblem({ card }, next);
    if (problem) throw new Error(problem);
    if(next==='running'){
      const prior=executionAttempts.get(card.id);
      if(!prior&&confirmStart&&unmetCardDependencies(card).length){
        const accepted=await confirmStart(card);
        if(!accepted)throw new CardTransitionDeclined();
        if(!isActive()||captureAuthScope().generation!==scope)throw new Error(translate('app-cards:error.moveCancelled'));
      }
      if(!prior&&!card.assigneeSessionId&&(!card.nodeId||!card.assigneeAgentId||!card.modelPreset))throw new CardExecutionSettingsRequired(card);
      const attempt=prior??{key:operationId,version:card.version};
      clearTimeout(attempt.timer);clearTimeout(attempt.timeout);attempt.deadline=undefined;executionAttempts.set(card.id,attempt);
      states.set(card.id,{phase:'pending',message:translate('cards:starting')});notify();
      return execute(api,card,attempt,scope);
    }
    const result = await mutateCard(card, {
      operationId, patch: { status: next }, conflictError: sameStatusOnly(card),
      send: (version) => api.setCardStatus(source.id, next, version, operationId, reason?.trim() || undefined),
    });
    if (!result.card) throw new Error(translate('app-cards:error.missingCard'));
    return result;
  },next);
}
