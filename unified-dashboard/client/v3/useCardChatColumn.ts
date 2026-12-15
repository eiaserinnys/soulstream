import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useDashboardStore, type SessionSummary } from "@seosoyoung/soul-ui";
import type { CardSessionSelection } from "./CardSessionHistory";
import { useCardSessionPages } from "./useCardSessionPages";
import { readV3CardChatWidth, writeV3CardChatWidth } from "./v3-session-panel-width";

export const CARD_CHAT_DEFAULT_WIDTH = 460;
export const CARD_CHAT_COVER_BELOW = 1024;

export function useStoredPreference<T>(read:()=>T,write:(value:T)=>void){
 const [value,setValue]=useState(read);
 const latest=useRef(value);
 const set=(next:T)=>{latest.current=next;setValue(next);write(next);};
 return [value,latest,set] as const;
}

export function useCardChatColumn({cardId,assigneeId,initialSessionId,activeSession,mobileMode,onOpenSession,workspace,focusSelection}: {
 focusSelection?:boolean;
 cardId:string;assigneeId:string|null|undefined;initialSessionId?:string|null;activeSession?:SessionSummary;
 mobileMode:boolean;onOpenSession(session:SessionSummary,selection?:CardSessionSelection):void;workspace:RefObject<HTMLDivElement|null>;
}) {
 const [intent,setIntent]=useState(Boolean(initialSessionId));
 const [currentCard,setCurrentCard]=useState(cardId);
 const [choice,setChoice]=useState<{cardId:string;id:string}|null>(()=>initialSessionId?{cardId,id:initialSessionId}:null);
 if(currentCard!==cardId){setCurrentCard(cardId);setChoice(null);}
 const [preference,latestPreference,setWidth]=useStoredPreference<number|null>(readV3CardChatWidth,writeV3CardChatWidth);
 const [viewport,setViewport]=useState(()=>document.documentElement.clientWidth);
 const last=useRef(new Map<string,SessionSummary>());
 const focus=useRef<"input"|"toggle"|null>(null);
 const ids=useMemo(()=>assigneeId?[assigneeId]:[],[assigneeId]);
 const targeted=useCardSessionPages(ids);
 const owner=useDashboardStore(state=>state.catalog?.sessionList?.find(session=>session.agentSessionId===assigneeId))??targeted.sessions.find(session=>session.agentSessionId===assigneeId);
 const chosenId=choice?.cardId===cardId?choice.id:(intent?assigneeId:undefined);
 const active=activeSession?.agentSessionId===chosenId?activeSession:undefined;
 const target=choice?.cardId===cardId?(last.current.get(cardId)??owner):owner;
 const availableId=choice?.cardId===cardId?choice.id:(last.current.get(cardId)?.agentSessionId??assigneeId);
 const open=mobileMode?Boolean(intent&&active):Boolean(intent&&(chosenId||assigneeId===undefined));
 useEffect(()=>{
  const resize=()=>setViewport(document.documentElement.clientWidth);
  window.addEventListener("resize",resize);
  return ()=>window.removeEventListener("resize",resize);
 },[]);
 useEffect(()=>{
  if(mobileMode||!intent||!chosenId||active||!target||target.agentSessionId!==chosenId)return;
  onOpenSession(target,{source:"automatic"});
 },[mobileMode,intent,chosenId,active,target,onOpenSession]);
 useLayoutEffect(()=>{
  if(focus.current==="input"&&open){
   const element=workspace.current;
   if(!element)return;
   const focusInput=()=>{
    const input=element.querySelector<HTMLTextAreaElement>('[data-testid="v3-card-session-chat"] textarea:not(:disabled)');
    if(!input)return false;
    input.focus({preventScroll:true});
    if(document.activeElement!==input)return false;
    focus.current=null;
    return true;
   };
   if(focusInput())return;
   const observer=new MutationObserver(()=>{if(focusInput())observer.disconnect();});
   observer.observe(element,{childList:true,subtree:true,attributes:true,attributeFilter:["disabled"]});
   return ()=>observer.disconnect();
  } else if(focus.current==="toggle"&&!open){
   const row=focusSelection&&choice?.cardId===cardId
    ? Array.from(workspace.current?.querySelectorAll<HTMLButtonElement>("[data-chronicle-session]")??[]).find(button=>button.dataset.chronicleSession===choice.id)
    : undefined;
   const toggle=row??workspace.current?.querySelector<HTMLButtonElement>("[data-card-chat-toggle]");
   if(toggle){toggle.focus({preventScroll:true});focus.current=null;}
  }
 },[open,workspace,cardId,active,choice,focusSelection]);
 const select=useCallback((session:SessionSummary,selection?:CardSessionSelection)=>{
  if(focusSelection)focus.current="input";
  last.current.set(cardId,session);
  setChoice({cardId,id:session.agentSessionId});
  setIntent(true);
  onOpenSession(session,selection);
 },[cardId,onOpenSession,focusSelection]);
 const show=useCallback(()=>{
  const session=last.current.get(cardId)??owner;
  const id=session?.agentSessionId??assigneeId;
  if(!id)return;
  if(session)last.current.set(cardId,session);
  setChoice({cardId,id});
  focus.current="input";
  setIntent(true);
  if(session&&activeSession?.agentSessionId!==id)onOpenSession(session,{source:"automatic"});
 },[cardId,owner,assigneeId,activeSession,onOpenSession]);
 const close=()=>{focus.current="toggle";setIntent(false);};
 return {open,active,availableId,viewport,preference,latestPreference,select,show,close,setWidth};
}
