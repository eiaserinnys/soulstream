import { useTranslation } from "react-i18next";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { SessionFilesPane } from "./SessionFilesPanel";
import { useSessionFilesToggle } from "./use-session-files-toggle";
import { CardDetailPane } from "./CardDetailPane";
import type { CardEscapeLayer } from "./CardDecideState";
import { WorkspaceSessionColumn } from "./WorkspaceSessionColumn";
import { attentionCardIds, nextAttentionCardId } from "./card-rail-groups";
import { CardRail, CardRailDrawer, CardRailToggle, focusCardRail, useCardRailColumnFits, type CardListControl } from "./CardRail";
import { DragHandle, useDashboardStore } from "@seosoyoung/soul-ui";
import { orchestratorSessionProvider } from "../providers";
import { resolveSessionForOpen } from "./v3-session-workspace";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { cardWorkspaceLayout, cardWorkspaceLayoutForKey, resizeCardWorkspace, type CardWorkspaceLayout } from "./card-workspace-layout";
import { readV3CardWorkspaceLayout, writeV3CardWorkspaceLayout } from "./v3-session-panel-width";
import { V3_PANEL_GAP_PX } from "./v3-layout-metrics";

/** Card overlay uses the folder workspace's panel, split and mobile classes. */
export function CardWorkspace({cardId,cardList,folders,onClose,onCloseChat,onOpenSession,onOpenSessionById,mobileMode,mobileTab,initialSessionId,sampleDetail,sampleExecution,onSampleChange,...chat}: {
 cardId:string;folders:ComponentProps<typeof CardDetailPane>["folders"];onClose():void;onCloseChat?():void;
 /** 넘기면 상세 왼쪽에 카드 목록을 둔다. 좁거나 세션 칸이 열리면 서랍 단추가 된다. */
 cardList?:CardListControl;
 onOpenSession:ComponentProps<typeof CardDetailPane>["onOpenSession"];onOpenSessionById?(sessionId:string):void;mobileMode:boolean;mobileTab:string;
 initialSessionId?:ComponentProps<typeof CardDetailPane>["initialSessionId"];
 sampleExecution?:ComponentProps<typeof CardDetailPane>["sampleExecution"];
 sampleDetail?:ComponentProps<typeof CardDetailPane>["sampleDetail"];
 onSampleChange?:ComponentProps<typeof CardDetailPane>["onSampleChange"];
} & Omit<ComponentProps<typeof WorkspaceSessionColumn>,"chatClassName"|"chatTestId"|"resizeClassName"|"resizeTestId"|"onResize"|"onResizeKeyDown"|"cardSessionCount">) {
 const {t}=useTranslation();
 const detailCallbacks=useRef({onClose,onOpenSession,onOpenSessionById,onSampleChange,cardId});
 detailCallbacks.current={onClose,onOpenSession,onOpenSessionById,onSampleChange,cardId};
 const [chosenSession,setChosenSession]=useState<{cardId:string;sessionId:string}|null>(null);
 const [sessionError,setSessionError]=useState<{cardId:string;message:string}|null>(null);
 const openSequence=useRef(0);
 const closeDetail=useCallback(()=>detailCallbacks.current.onClose(),[]);
 const openDetailSession=useCallback< ComponentProps<typeof CardDetailPane>["onOpenSession"]>((session,selection)=>{setChosenSession({cardId:detailCallbacks.current.cardId,sessionId:session.agentSessionId});detailCallbacks.current.onOpenSession(session,selection);},[]);
 const openDetailSessionById=useCallback((sessionId:string)=>{
  const cardId=detailCallbacks.current.cardId,sequence=++openSequence.current;
  setSessionError(null);
  const openById=detailCallbacks.current.onOpenSessionById;
  if(openById){setChosenSession({cardId,sessionId});openById(sessionId);return;}
  const knownSession=useDashboardStore.getState().catalog?.sessionList?.find(session=>session.agentSessionId===sessionId);
  void resolveSessionForOpen({sessionId,knownSession,fetchSessions:orchestratorSessionProvider.fetchSessions}).then(session=>{
   if(sequence!==openSequence.current||cardId!==detailCallbacks.current.cardId)return;
   if(!session){setSessionError({cardId,message:t("sessions.selectedSessionMissing")});return;}
   setChosenSession({cardId,sessionId});detailCallbacks.current.onOpenSession(session);
  }).catch(error=>{if(sequence===openSequence.current&&cardId===detailCallbacks.current.cardId)setSessionError({cardId,message:t("sessions.openSessionError",{detail:error instanceof Error?error.message:String(error)})});});
 },[t]);
 const changeSample=useCallback<NonNullable<ComponentProps<typeof CardDetailPane>["onSampleChange"]>>(update=>detailCallbacks.current.onSampleChange?.(update),[]);
 const composerLayer=useRef<CardEscapeLayer>(null);
 const files=useSessionFilesToggle();
 const storedDetail=useCardStore(s=>s.details[cardId]);
 const cardDetail=sampleDetail??storedDetail;
 const cardSessionCount=cardDetail?new Set([initialSessionId,cardDetail.card.assigneeSessionId,...cardDetail.sessions.map(session=>session.sessionId)].filter(Boolean)).size:undefined;
 const chosenId=chosenSession?.cardId===cardId?chosenSession.sessionId:initialSessionId;
 const activeCardSession=chat.activeSession?.agentSessionId===chosenId?chat.activeSession:undefined;
 const columnFits=useCardRailColumnFits();
 const detailOnly=Boolean(cardList)&&!mobileMode&&!activeCardSession;
 const showList=detailOnly&&columnFits;
 const showToggle=Boolean(cardList)&&!showList;
 const [drawerRequested,setDrawerRequested]=useState(false);
 if(drawerRequested&&!showToggle)setDrawerRequested(false);
 const drawerOpen=drawerRequested&&showToggle;
 const drawer=useRef<HTMLDivElement>(null);
 const returnFromDrawer=useRef(false);
 const openDrawer=useCallback(()=>setDrawerRequested(true),[]);
 const closeDrawer=(returnFocus:boolean)=>{returnFromDrawer.current=returnFocus;setDrawerRequested(false);};
 const unreadListed=Boolean(cardList?.unreadIds.size);
 const listToggle=useMemo(()=>showToggle?<CardRailToggle unread={unreadListed} expanded={drawerOpen} onOpen={openDrawer}/>:undefined,[showToggle,unreadListed,drawerOpen,openDrawer]);
 const workspace=useRef<HTMLDivElement>(null);
 const liveList=useRef(cardList);
 useLayoutEffect(()=>{liveList.current=cardList;return()=>{liveList.current=undefined;};});
 const advancingTo=useRef<string|null>(null);
 const planAdvance=useCallback((processedId:string)=>{
  const startOrder=attentionCardIds(liveList.current?.cards??[]);
  if(!startOrder.includes(processedId))return null;
  return ()=>{
   const list=liveList.current;
   if(list?.selectedCardId!==processedId)return;
   const nextCardId=nextAttentionCardId(startOrder,list.cards,processedId);
   if(!nextCardId)return;
   advancingTo.current=nextCardId;
   list.onMarkSeen(processedId);
   list.onOpenCard(nextCardId);
  };
 },[]);
 useLayoutEffect(()=>{
  if(advancingTo.current!==cardId)return;
  advancingTo.current=null;
  if(showList)focusCardRail(workspace.current?.querySelector<HTMLElement>(".v3-card-rail-groups")??null);
 },[cardId,showList]);
 const workspaceWidthRef=useRef(0);
 const [workspaceWidth,setWorkspaceWidth]=useState(0);
 const [layout,setLayout]=useState<CardWorkspaceLayout|null>(readV3CardWorkspaceLayout);
 const [host,setHost]=useState<Element|null>(null);
 const [opener]=useState(()=>document.activeElement as HTMLElement|null);
 useLayoutEffect(()=>{
  setHost(workspace.current?.closest('.v3-shell')??null);
  return ()=>{
   if(!opener?.isConnected)return;
   opener.focus({preventScroll:true});
   if(document.activeElement!==opener)queueMicrotask(()=>{if(document.activeElement===document.body)opener.focus({preventScroll:true});});
  };
 },[]);
 useLayoutEffect(()=>{workspace.current?.querySelector<HTMLButtonElement>("[data-card-close]")?.focus({preventScroll:true});},[host]);
 useLayoutEffect(()=>{
  const element=workspace.current;
  if(!element||typeof ResizeObserver==="undefined")return;
  const measure=()=>{
   const next=element.getBoundingClientRect().width;
   workspaceWidthRef.current=next;
   setWorkspaceWidth(next);
  };
  measure();
  const observer=new ResizeObserver(measure);
  observer.observe(element);
  return ()=>observer.disconnect();
 },[host]);
 useLayoutEffect(()=>{
  if(drawerOpen||!returnFromDrawer.current)return;
  returnFromDrawer.current=false;
  const toggle=workspace.current?.querySelector<HTMLButtonElement>("[data-card-list-toggle]");
  if(toggle)toggle.focus({preventScroll:true});
  else focusCardRail(workspace.current?.querySelector<HTMLElement>(".v3-card-rail-groups")??null);
 },[drawerOpen,cardId]);
 const dismissOutside=(event:MouseEvent)=>{
  if(event.target!==event.currentTarget)return;
  if(!drawerOpen){onClose();return;}
  event.preventDefault();
  closeDrawer(true);
 };
 const resolved=cardWorkspaceLayout(workspaceWidth,layout);
 const update=(next:CardWorkspaceLayout|null)=>{setLayout(next);writeV3CardWorkspaceLayout(next);};
 const drag=(delta:number,edge:"left"|"middle")=>{
  const width=workspaceWidthRef.current;
  if(width>0){const next=resizeCardWorkspace(width,layout,delta*document.documentElement.clientWidth/100,edge);if(next!==undefined)update(next);}
 };
 const key=(event:import("react").KeyboardEvent<HTMLDivElement>,edge:"left"|"middle")=>{
  if(!["Home","ArrowLeft","ArrowRight"].includes(event.key))return;
  event.preventDefault();
  const next=cardWorkspaceLayoutForKey(workspaceWidthRef.current,layout,event.key,edge);
  if(next!==undefined)update(next);
 };
 const panes=<>
  <div className={files.open && activeCardSession ? "v3-files-detail-hidden" : "v3-files-detail-visible"}>{sessionError?.cardId===cardId?<p role="alert" className="v3-card-error">{sessionError.message}</p>:null}<CardDetailPane cardId={cardId} folders={folders} onClose={closeDetail} onOpenSession={openDetailSession} onOpenSessionById={openDetailSessionById} initialSessionId={initialSessionId} sampleDetail={sampleDetail} sampleExecution={sampleExecution} onSampleChange={onSampleChange?changeSample:undefined} escapeRef={composerLayer} leadingAction={listToggle} planAdvance={cardList?planAdvance:undefined}/></div>
  {files.open && activeCardSession && <SessionFilesPane sessionId={activeCardSession.agentSessionId} storeScope={chat.storeScope} onClose={files.close} scrollTop={files.readScroll(activeCardSession.agentSessionId)} onScroll={position=>files.saveScroll(activeCardSession.agentSessionId,position)} initiallyExpanded={files.readExpanded(activeCardSession.agentSessionId)} onExpandedChange={value=>files.saveExpanded(activeCardSession.agentSessionId,value)} initiallySessionOpen={files.readSection(activeCardSession.agentSessionId, "session")} initiallyOtherOpen={files.readSection(activeCardSession.agentSessionId, "other")} onSectionChange={(section,value)=>files.saveSection(activeCardSession.agentSessionId,section,value)}/>}
  {!detailOnly&&<WorkspaceSessionColumn cardChat cardSessionCount={cardSessionCount} filesOpen={files.open} onToggleFiles={files.toggle} {...chat} activeSession={activeCardSession} onClose={mobileMode?onCloseChat:undefined} chatClassName="" chatTestId="v3-card-session-chat" resizeClassName="v3-workspace-divider" resizeTestId="v3-card-workspace-divider" onResize={delta=>drag(delta,"middle")} onResizeKeyDown={event=>key(event,"middle")}
   separatorAria={{"aria-valuenow":resolved.cardWidth,"aria-valuemin":resolved.minimum,"aria-valuemax":resolved.totalWidth-resolved.gap-resolved.minimum,"aria-valuetext":t("cards.splitWidths", {card:Math.round(resolved.cardWidth),chat:Math.round(resolved.chatWidth)})}}/>}
  {cardList&&drawerOpen&&<CardRailDrawer {...cardList} drawerRef={drawer} onDismiss={()=>closeDrawer(true)} onOpenCard={nextCardId=>{closeDrawer(true);cardList.onOpenCard(nextCardId);}}/>}
 </>;
 const content=<div className="v3-workspace-scrim is-chat-open" role="presentation" onMouseDown={dismissOutside}
  onKeyDown={event=>{
   if(event.defaultPrevented)return;
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(composerLayer.current?.dismiss())return;if(drawerOpen)closeDrawer(true);else onClose();}
   if(event.key==='Tab'){
    const nodes=[...(drawerOpen?drawer:workspace).current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]')].filter(node=>node.getClientRects().length);
    const first=nodes[0],last=nodes.at(-1);
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
   }
  }}>
  <div ref={workspace} className="v3-workspace is-chat-open" data-testid="v3-card-workspace" data-placement="overlay" data-mobile-view={mobileMode?mobileTab:undefined} data-mobile-files={mobileMode && mobileTab === "chat" && files.open ? "true" : undefined} onMouseDown={dismissOutside}
   data-card-width-px={Math.round(resolved.cardWidth)} data-pair-width-px={Math.round(resolved.totalWidth)}>
   <div className="v3-card-workspace-pair" data-card-list={showList||undefined} style={mobileMode?{display:"contents"}:workspaceWidth<=0?undefined:showList?{"--v3-card-detail-width":`max(${resolved.cardWidth}px, calc(var(--spacing) * 112))`} as CSSProperties:{width:resolved.totalWidth,gridTemplateColumns:detailOnly?"minmax(0,1fr)":`${resolved.cardWidth}px ${resolved.gap}px minmax(0,1fr)`}}
    onMouseDownCapture={event=>{if(drawerOpen&&!(event.target as Element).closest(".v3-card-rail-drawer-layer"))closeDrawer(false);}}>
    <div className="v3-workspace-divider v3-card-workspace-left-divider" data-testid="v3-card-workspace-left-divider" role="separator" aria-orientation="vertical" aria-label={t("cards.cardAndChatWidth")} aria-valuenow={resolved.totalWidth} aria-valuemin={resolved.totalMinimum} aria-valuemax={workspaceWidth} aria-valuetext={t("cards.pixels", {width:Math.round(resolved.totalWidth)})} tabIndex={0} onKeyDown={event=>key(event,"left")}>
     <DragHandle widthPx={V3_PANEL_GAP_PX} onDrag={delta=>drag(showList?delta/resolved.ratio:delta,"left")}/>
    </div>
    {cardList&&showList&&<CardRail {...cardList}/>}
    {panes}
   </div>
  </div>
 </div>;
 return host?createPortal(content,host):content;
}
