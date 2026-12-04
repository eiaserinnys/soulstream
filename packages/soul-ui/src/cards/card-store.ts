import {executeCard,resetCardExecutions,type CardExecutionResult,type CardExecutionScreen} from "./card-execution";
import { create } from "zustand";
import { retainEqualValue } from "../lib/structural-sharing";
import { cardRequest, cardPath, cardMutationKey, confirmCardItem, fetchCards, type CardTranslate } from "./card-api";
import type { CardComment, CardDetail, CardRow } from "./card-types";
import { toSessionSummary } from "../shared/mappers";
import type { SessionCreatedStreamEvent, SessionUpdatedStreamEvent } from "../shared/stream-events";
import type { CardProgress } from "../lib/pas-report-thread-core";
const openCards=new Map<string,number>();
const sessionRefreshTimers=new Map<string,ReturnType<typeof setTimeout>>();
let globalLists=0;
const pendingListUpdates=new Map<string,number>();
const staleCards=new Map<string,number>();
let updateSequence=0;
let observedReplay=0;
let rowClock=0;
const rowSequences=new Map<string,number>();
let globalMembership:{ids:Set<string>;scopeRevision:number}|null=null;
const markRow=(id:string)=>{rowSequences.set(id,++rowClock);};
interface CardState {
  byId: Record<string, CardRow>; details: Record<string, CardDetail>; errors: Record<string, string>;
  pendingItemConfirmations: Record<string, Record<number, boolean>>;
  folderIds: Record<string, string[]>;
  localRevision: number;
  putCards(cards: readonly CardRow[], startedAt?: number): void;
  nextRequestSequence(): number;
  getListUpdateSequence(): number;
  markLocalChange(cardId?: string): void;
  loadFolder(folderId: string,t?:CardTranslate): Promise<void>;
  loadCard(id: string,t?:CardTranslate): Promise<CardDetail>;
  mutate(id: string, suffix: string, body: object, method?: string,t?:CardTranslate): Promise<CardDetail>;
  execute(id:string,version:number,...screen:CardExecutionScreen):Promise<CardExecutionResult>;
  confirmItem(id:string,itemId:number,confirmed:boolean,t?:CardTranslate):Promise<CardRow>;
  addComment(id: string, body: string, idempotencyKey: string, itemId?:number, questionId?: string,t?:CardTranslate): Promise<CardComment>;
  create(body: object,t?:CardTranslate): Promise<CardRow>;
  watchCard(id: string): () => void;
  handleSessionUpdated(event: SessionUpdatedStreamEvent): void;
  handleSessionCreated(event: SessionCreatedStreamEvent): void;
  handleCardUpdated(event: {cardId: string; folderId: string}): Promise<CardDetail | undefined>;
  registerGlobalList(): () => void;
  reconcileGlobalList(cards: readonly CardRow[], options?: { startedUpdateSeq?: number; scopeRevision?: number }): void;
  isCardCurrent(id: string): boolean;
  isCardInSyncedGlobalList(id: string, scopeRevision: number): boolean;
  observeReplay(revision: number): void;
  reset(): void;
}
export const useCardStore = create<CardState>((set,get) => ({
  byId: {}, details: {}, errors: {}, pendingItemConfirmations:{}, folderIds: {}, localRevision: 0,
  // 늦게 도착한 오래된 목록이 이미 최신인 행을 과거 상태로 되돌리지 않게 버전을 본다.
  putCards(cards, startedAt = ++rowClock) { set(s=>{
    let byId=s.byId,details=s.details;
    for(const card of cards){
      const current=byId[card.id];
      if(current!==undefined&&current.version>card.version)continue;
      const rowSequence = rowSequences.get(card.id) ?? 0;
      if (current?.version === card.version && rowSequence > startedAt) continue;
      rowSequences.set(card.id, Math.max(rowSequence, startedAt));
      const retained=retainEqualValue(current,card);
      if(current!==retained){if(byId===s.byId)byId={...byId};byId[card.id]=retained;}
      const detail=details[card.id];
      if(detail!==undefined&&detail.card.version<=card.version&&detail.card!==retained)
        {if(details===s.details)details={...details};details[card.id]={...detail,card:retained};}
    }
    return byId===s.byId&&details===s.details?s:{byId,details};
  }); },
  nextRequestSequence() { return ++rowClock; },
  getListUpdateSequence() { return updateSequence; },
  markLocalChange(cardId){if(cardId)markRow(cardId);globalMembership=null;set(s=>({localRevision:s.localRevision+1}));},
  async loadFolder(folderId,t) {
    const startedAt = get().nextRequestSequence();
    const cards=await fetchCards(folderId,t); get().putCards(cards, startedAt);
    set(s=>({folderIds:{...s.folderIds,[folderId]:cards.map(c=>c.id)}}));
  },
  async loadCard(id,t) {
    try {
      const [raw,progress]=await Promise.all([
        cardRequest<CardDetail>(cardPath(id),"GET",undefined,undefined,t),
        cardRequest<CardProgress>(cardPath(id)+"/progress","GET",undefined,undefined,t).then(value=>({value,error:false as const}),()=>({value:undefined,error:true as const})),
      ]);
      const detail:CardDetail={...raw,progress:progress.value??get().details[id]?.progress,progressError:progress.error};
      const currentCard=get().byId[id],currentDetail=get().details[id];
      if(currentCard&&currentCard.version>detail.card.version) {
        const latestDetail=currentDetail?.card===currentCard?currentDetail:{...(currentDetail??detail),card:currentCard};
        if(!currentDetail)set(s=>({details:{...s.details,[id]:latestDetail},errors:{...s.errors,[id]:""}}));
        return latestDetail;
      }
      markRow(id);
      let retainedDetail=detail;
      set(s=>{
        const card=retainEqualValue(s.byId[id],detail.card);
        retainedDetail=retainEqualValue(s.details[id],{...detail,card});
        if(retainedDetail.card!==card)retainedDetail={...retainedDetail,card};
        const byId=card===s.byId[id]?s.byId:{...s.byId,[id]:card};
        const details=retainedDetail===s.details[id]?s.details:{...s.details,[id]:retainedDetail};
        const errors=s.errors[id]===""?s.errors:{...s.errors,[id]:""};
        return byId===s.byId&&details===s.details&&errors===s.errors?s:{byId,details,errors};
      });
      return retainedDetail;
    } catch(error) {
      set(s=>({errors:{...s.errors,[id]:error instanceof Error ? error.message : String(error)}})); throw error;
    }
  },
  async mutate(id,suffix,body,method="POST",t) {
    try {
      await cardRequest(cardPath(id)+suffix,method,{...body,idempotencyKey:cardMutationKey()},undefined,t);
      const detail=await get().loadCard(id,t);
      get().markLocalChange();
      return detail;
    } catch(error) {
      set(state=>({errors:{...state.errors,[id]:error instanceof Error ? error.message : String(error)}}));
      throw error;
    }
  },
  async execute(id,version,...screen){
    const result=await executeCard(id,version,result=>set(state=>{
      if((state.byId[id]?.version??0)>result.card.version)return state;
      markRow(id);
      const card=retainEqualValue(state.byId[id],result.card);
      const detail=state.details[id];
      if(card===state.byId[id]&&(!detail||detail.card===card))return state;
      return {byId:card===state.byId[id]?state.byId:{...state.byId,[id]:card},details:detail&&detail.card!==card?{...state.details,[id]:{...detail,card}}:state.details};
    }),...screen);
    get().markLocalChange();
    return result;
  },
  async confirmItem(id,itemId,confirmed,t) {
    set(state=>({pendingItemConfirmations:{...state.pendingItemConfirmations,[id]:{...state.pendingItemConfirmations[id],[itemId]:confirmed}},errors:{...state.errors,[id]:""}}));
    try {
      const {card}=await confirmCardItem(id,itemId,confirmed,t);
      set(state=>{
        const pendingForCard={...state.pendingItemConfirmations[id]};delete pendingForCard[itemId];
        const pendingItemConfirmations={...state.pendingItemConfirmations};
        if(Object.keys(pendingForCard).length)pendingItemConfirmations[id]=pendingForCard;else delete pendingItemConfirmations[id];
        const currentCard=(state.byId[id]?.version??0)>card.version?state.byId[id]:retainEqualValue(state.byId[id],card);
        if(currentCard!==state.byId[id])markRow(id);
        return {byId:currentCard===state.byId[id]?state.byId:{...state.byId,[id]:currentCard},details:state.details[id]&&state.details[id].card!==currentCard?{...state.details,[id]:{...state.details[id],card:currentCard}}:state.details,pendingItemConfirmations,errors:{...state.errors,[id]:""}};
      });
      get().markLocalChange();
      return card;
    } catch(error) {
      set(state=>{
        const pendingForCard={...state.pendingItemConfirmations[id]};delete pendingForCard[itemId];
        const pendingItemConfirmations={...state.pendingItemConfirmations};
        if(Object.keys(pendingForCard).length)pendingItemConfirmations[id]=pendingForCard;else delete pendingItemConfirmations[id];
        return {pendingItemConfirmations,errors:{...state.errors,[id]:error instanceof Error?error.message:String(error)}};
      });
      throw error;
    }
  },
  async addComment(id, body, idempotencyKey, itemId, questionId,t) {
    const optimistic: CardComment = {id:idempotencyKey,cardId:id,authorKind:"user",authorId:"",sessionId:null,kind:"comment",...(itemId===undefined?{}:{itemId}),...(questionId===undefined?{}:{questionId}),body,createdAt:new Date().toISOString()};
    const patch = (comment: CardComment | null) => set(state => {
      const detail = state.details[id];
      if (!detail) return {};
      const comments = (detail.comments ?? []).filter(item => item.id !== idempotencyKey && item.id !== comment?.id);
      return {details:{...state.details,[id]:{...detail,comments:comment ? [...comments,comment] : comments}}};
    });
    patch(optimistic);
    try {
      const comment = await cardRequest<CardComment>(cardPath(id)+"/comments","POST",{body,idempotencyKey,...(itemId===undefined?{}:{itemId}),...(questionId===undefined?{}:{questionId})},undefined,t);
      patch(comment);
      set(state => ({errors:{...state.errors,[id]:""}}));
      if(itemId!==undefined)try{await get().loadCard(id,t);}catch{/* loadCard keeps the saved comment and exposes its refresh error */}
      get().markLocalChange();
      return comment;
    } catch (error) {
      patch(null);
      set(state => ({errors:{...state.errors,[id]:error instanceof Error ? error.message : String(error)}}));
      throw error;
    }
  },
  async create(body,t) {
    const result=await cardRequest<{card:CardRow}>("/api/cards","POST",body,undefined,t);
    get().putCards([result.card]);
    set(s=>({folderIds:{...s.folderIds,[result.card.folderId]:[...new Set([...(s.folderIds[result.card.folderId]??[]),result.card.id])]}}));
    get().markLocalChange(result.card.id);
    return result.card;
  },
  watchCard(id) {
    openCards.set(id,(openCards.get(id)??0)+1);
    return ()=>{const count=(openCards.get(id)??1)-1;if(count)openCards.set(id,count);else openCards.delete(id);};
  },
  handleSessionUpdated(event) {
    if(event.status===undefined&&event.last_activity===undefined)return;
    set(state=>{
      let details=state.details;
      for(const [id,detail] of Object.entries(state.details)) {
        const update=(sessions:typeof detail.sessions)=>retainEqualValue(sessions,sessions.map(session=>session.sessionId===event.agent_session_id
          ? {...session,...(event.status===undefined?{}:{status:event.status}),...(event.last_activity===undefined?{}:{lastActivity:event.last_activity})} : session));
        const sessions=update(detail.sessions),descendantSessions=detail.descendantSessions&&update(detail.descendantSessions);
        if(sessions===detail.sessions&&descendantSessions===detail.descendantSessions)continue;
        if(details===state.details)details={...details};
        details[id]={...detail,sessions,...(descendantSessions?{descendantSessions}:{})};
      }
      return details===state.details?state:{details};
    });
  },
  handleSessionCreated(event) {
    const session=toSessionSummary(event.session as unknown as Record<string,unknown>);
    if(!session.callerSessionId)return;
    for(const [id,detail] of Object.entries(get().details)) {
      const sessions=[...detail.sessions,...(detail.descendantSessions??[])];
      if(!openCards.has(id))continue;
      if(!sessions.some(item=>item.sessionId===session.callerSessionId)||sessions.some(item=>item.sessionId===session.agentSessionId)||sessionRefreshTimers.has(id))continue;
      sessionRefreshTimers.set(id,setTimeout(()=>{sessionRefreshTimers.delete(id);void get().loadCard(id).catch(()=>undefined);},100));
    }
  },
  async handleCardUpdated(event) {
    const revision=++updateSequence;
    globalMembership=null;
    staleCards.set(event.cardId,revision);
    // Only a mounted global list can reconcile every affected card. Scoped
    // lists may omit a moved, completed or otherwise out-of-scope card.
    if(globalLists>0&&get().byId[event.cardId]&&!get().details[event.cardId]){
      pendingListUpdates.set(event.cardId,revision);return;
    }
    pendingListUpdates.delete(event.cardId);
    const detail=await get().loadCard(event.cardId);
    if(staleCards.get(event.cardId)===revision)staleCards.delete(event.cardId);
    set(s=>{const folderIds=retainEqualValue(s.folderIds,Object.fromEntries(Object.entries(s.folderIds).map(([id,ids])=>[id,id===detail.card.folderId ? [...new Set([...ids,event.cardId])] : ids.filter(c=>c!==event.cardId)])));return folderIds===s.folderIds?s:{folderIds};});
    return detail;
  },
  registerGlobalList(){
    globalLists++;
    return ()=>{if(--globalLists===0){globalMembership=null;get().reconcileGlobalList([]);}};
  },
  reconcileGlobalList(cards, { startedUpdateSeq = updateSequence, scopeRevision } = {}) {
    const ids=new Set(cards.map(card=>card.id));
    if(scopeRevision!==undefined)globalMembership={ids,scopeRevision};
    for (const id of ids) {
      const revision = staleCards.get(id);
      if (revision !== undefined && revision <= startedUpdateSeq) staleCards.delete(id);
    }
    for(const [id,revision] of pendingListUpdates){
      if (revision > startedUpdateSeq) continue;
      pendingListUpdates.delete(id);
      if (ids.has(id)) continue;
      void get().loadCard(id).then(()=>{
        if(staleCards.get(id)===revision)staleCards.delete(id);
      }).catch(()=>undefined);
    }
  },
  isCardCurrent(id){return !staleCards.has(id);},
  isCardInSyncedGlobalList(id,scopeRevision){return globalLists>0&&globalMembership?.scopeRevision===scopeRevision&&globalMembership.ids.has(id)&&!staleCards.has(id);},
  observeReplay(revision){
    if(revision===observedReplay)return;
    observedReplay=revision;
    for(const id of Object.keys(get().byId))staleCards.set(id,++updateSequence);
  },
  reset(){openCards.clear();for(const timer of sessionRefreshTimers.values())clearTimeout(timer);sessionRefreshTimers.clear();resetCardExecutions();pendingListUpdates.clear();staleCards.clear();rowSequences.clear();rowClock=0;globalMembership=null;observedReplay=0;set({byId:{},details:{},errors:{},pendingItemConfirmations:{},folderIds:{},localRevision:0});},
}));
