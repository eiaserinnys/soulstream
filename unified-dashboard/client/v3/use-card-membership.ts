import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useEffect, useRef, useState } from "react";
import { retainEqualValue } from "@seosoyoung/soul-ui/lib/structural-sharing";
import { useShallow } from "zustand/react/shallow";
import { cardRequest } from "@seosoyoung/soul-ui/cards/card-api";
import { restoreOmittedCardFields, useCardStore, wasCardDeltaApplied, type ListedCard } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { getV3InvalidationSnapshot, selectV3InvalidationKey, subscribeV3CardUpdates, useV3InvalidationKey } from "./v3-live-invalidation-plane";
import { errorText } from "./v3-dashboard-utils";
export type MembershipLoader=(folderId?:string)=>Promise<{cards:CardRow[]}>;
const immediateSources=["folder","catalog","replay"] as const;
const RECENT_DONE_MS=24*60*60*1000;
const currentImmediateRevision=()=>selectV3InvalidationKey(getV3InvalidationSnapshot(),immediateSources);
/** Authorized list membership is local to the web scope, independent of cached details. */
export function useCardMembership(folderId?:string,createdIds:readonly string[]=[],enabled=true,includeRecentDone=false,loader?:MembershipLoader) {
  const {t}=useTranslation();
  const cardRevision=useV3InvalidationKey(["card_stale"]);
  const immediateRevision=useV3InvalidationKey(immediateSources);
  const localRevision=useCardStore(state=>state.localRevision);
  const [membership,setMembership]=useState<{scope?:string;ids:string[]} | null>(null);
  const [error,setError]=useState<string|null>(null);
  const refresh=useRef<()=>void>(()=>{});
  const schedule=useRef<()=>void>(()=>{});
  useEffect(()=>{
    let active=true,running=false,dirty=false;
    let timer:ReturnType<typeof setTimeout>|undefined;
    // 견본처럼 목록을 따로 받는 호출은 서버에 묻지 않는다.
    if(!enabled){setMembership(null);setError(null);refresh.current=()=>{};schedule.current=()=>{};return;}
    const unregister=folderId ? undefined : useCardStore.getState().registerGlobalList();
    setMembership(null);setError(null);
    const scheduleLoad=()=>{
      dirty=true;
      if(timer===undefined)timer=setTimeout(()=>{timer=undefined;void load();},500);
    };
    const load=async()=>{
      useCardStore.getState().observeReplay(getV3InvalidationSnapshot().sources.replay);
      dirty=true;
      if(running)return;
      running=true;
      while(active&&dirty){
        dirty=false;
        const startedImmediate=currentImmediateRevision();
        const startedCard=getV3InvalidationSnapshot().sources.card;
        const { nextRequestSequence, getListUpdateSequence, localRevision: startedLocal } = useCardStore.getState();
        const startedRow = nextRequestSequence();
        const startedUpdateSeq = getListUpdateSequence();
        try {
          const path=`/api/cards?${new URLSearchParams({includeCompleted:"false",view:"summary",...(folderId?{folderId}:{})})}`;
          const [{cards},recent]=await Promise.all([
            loader?loader(folderId):cardRequest<{cards:ListedCard[]}>(path,"GET",undefined,undefined,t),
            includeRecentDone ? cardRequest<{cards:ListedCard[]}>(`/api/cards?${new URLSearchParams({status:"done",view:"summary",completedFrom:new Date(Date.now()-RECENT_DONE_MS).toISOString(),limit:"100",...(folderId?{folderId}:{})})}`,"GET",undefined,undefined,t) : {cards:[] as ListedCard[]},
          ]);
          if(!active)break;
          // Card events schedule a follow-up; structural changes invalidate this scope.
          if(startedImmediate!==currentImmediateRevision()){
            if(timer!==undefined){clearTimeout(timer);timer=undefined;}
            dirty=true;continue;
          }
          const store=useCardStore.getState();
          const restore=(card:ListedCard)=>restoreOmittedCardFields(card,store.byId[card.id]);
          const unfinished=cards.map(restore);
          const listed=[...unfinished,...recent.cards.map(restore)];
          store.putCards(listed,startedRow);
          if (!folderId) {
            const isSynced = startedCard === getV3InvalidationSnapshot().sources.card && startedLocal === store.localRevision;
            store.reconcileGlobalList(unfinished, {
              startedUpdateSeq,
              scopeRevision: isSynced ? startedImmediate : undefined,
            });
          }
          setMembership(current=>retainEqualValue(current,{scope:folderId,ids:[...new Set(listed.map(card=>card.id))]}));setError(null);
          if(startedCard!==getV3InvalidationSnapshot().sources.card&&!dirty)scheduleLoad();
          if(timer!==undefined)break;
        }catch(failure){
          if(!active)break;
          if(startedImmediate!==currentImmediateRevision()){
            if(timer!==undefined){clearTimeout(timer);timer=undefined;}
            dirty=true;continue;
          }
          if(!folderId&&!dirty&&startedCard===getV3InvalidationSnapshot().sources.card)useCardStore.getState().reconcileGlobalList([], { startedUpdateSeq });
          setError(errorText(failure));
          if(startedCard!==getV3InvalidationSnapshot().sources.card&&!dirty)scheduleLoad();
          if(timer!==undefined)break;
        }
      }
      running=false;
    };
    refresh.current=()=>{if(timer!==undefined){clearTimeout(timer);timer=undefined;}void load();};
    schedule.current=scheduleLoad;
    void load();
    return ()=>{active=false;if(timer!==undefined)clearTimeout(timer);unregister?.();};
  },[folderId,enabled,includeRecentDone,loader,t]);
  const previousRevision=useRef({cardRevision,immediateRevision,localRevision});
  useEffect(()=>{
    const previous=previousRevision.current;
    previousRevision.current={cardRevision,immediateRevision,localRevision};
    if(previous.immediateRevision!==immediateRevision||previous.localRevision!==localRevision)refresh.current();
    else if(previous.cardRevision!==cardRevision)schedule.current();
  },[cardRevision,immediateRevision,localRevision]);
  useEffect(()=>subscribeV3CardUpdates(event=>{
    const removed=event.removedFromScope||event.changeScopes?.includes("deleted");
    if(removed?Boolean(folderId)&&event.folderId!==folderId:!wasCardDeltaApplied(event))return;
    const card=useCardStore.getState().byId[event.cardId];
    const member=!removed&&card!==undefined&&(!folderId||card.folderId===folderId)&&!card.archived&&(includeRecentDone||card.status!=="done");
    setMembership(current=>{
      if(!current||current.scope!==folderId||current.ids.includes(event.cardId)===member)return current;
      return {...current,ids:member?[...current.ids,event.cardId]:current.ids.filter(id=>id!==event.cardId)};
    });
  }),[folderId,includeRecentDone]);
  const createdKey=createdIds.join("\0");
  useEffect(()=>{
    if(!createdKey)return;
    const ids=createdKey.split("\0");
    setMembership(current=>current&&current.scope===folderId?retainEqualValue(current,{...current,ids:[...new Set([...current.ids,...ids])]}):current);
    refresh.current();
  },[createdKey,folderId]);
  const ids=membership&&membership.scope===folderId?membership.ids:null;
  const cards=useCardStore(useShallow(state=>(ids??[]).map(id=>state.byId[id])));
  const retry=useCallback(()=>refresh.current(),[]);
  return useMemo(()=>({cards:cards.filter((card):card is CardRow=>Boolean(card)&&(includeRecentDone||card.status!=="done")&&(!folderId||card.folderId===folderId)),
    loading:ids===null,error,retry}),[cards,includeRecentDone,folderId,ids,error,retry]);
}
