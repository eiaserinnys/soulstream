import { useTranslation } from "react-i18next";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { SessionFilesPane } from "./SessionFilesPanel";
import { useSessionFilesToggle } from "./use-session-files-toggle";
import { CardDetailPane } from "./CardDetailPane";
import type { CardEscapeLayer } from "./CardDecideState";
import { WorkspaceSessionColumn } from "./WorkspaceSessionColumn";
import { attentionCardIds, nextAttentionCardId } from "@seosoyoung/soul-ui/cards/card-rail-groups";
import { CardRail, CardRailDrawer, CardRailToggle, focusCardRail, readCollapsed, useCardRailColumnFits, type CardListControl } from "./CardRail";
import { nextCardAfterCompletion } from "./card-complete-advance";
import { DashboardIconCap, useDashboardStore, type SessionSummary } from "@seosoyoung/soul-ui";
import { orchestratorSessionProvider } from "../providers";
import { resolveSessionForOpen } from "./v3-session-workspace";
import { EdgeResizer } from "./EdgeResizer";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { cardWorkspaceLayout, cardWorkspaceLayoutForKey, resizeCardWorkspace, cardRailWidth, cardSheetBounds, cardSheetWidth, CARD_LIST_KEY_STEP, CARD_RAIL_MIN_WIDTH, CARD_RAIL_MAX_WIDTH, CARD_DETAIL_MIN_WIDTH, type CardWorkspaceLayout } from "./card-workspace-layout";
import { readV3CardWorkspaceLayout, writeV3CardWorkspaceLayout, readV3CardRailWidth, writeV3CardRailWidth, readV3CardSheetWidth, writeV3CardSheetWidth } from "./v3-session-panel-width";
import { V3_PANEL_GAP_PX } from "./v3-layout-metrics";
import { MessageSquare } from "lucide-react";
import { CARD_CHAT_COVER_BELOW, CARD_CHAT_DEFAULT_WIDTH, useCardChatColumn, useStoredPreference } from "./useCardChatColumn";

function focusNearRemovedOpener(openerTrail:readonly HTMLElement[]){
 if(document.activeElement!==document.body)return;
 for(const container of openerTrail.filter(node=>node.isConnected)){
  for(const target of container.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')){
   const box=target.getBoundingClientRect();
   const hit=document.elementFromPoint?.(box.x+box.width/2,box.y+box.height/2);
   if(hit!==undefined&&!target.contains(hit))continue;
   target.focus({preventScroll:true});
   if(document.activeElement===target)return;
  }
 }
}

/** Card overlay uses the folder workspace's panel, split and mobile classes. */
export function CardWorkspace({cardId,cardList,folders,onClose,onCloseChat,onOpenSession,onExpandSession,mobileMode,mobileTab,focus,initialSessionId,sampleDetail,sampleExecution,onSampleChange,hideCardList=false,chatLayout,columnWidth,columnMax,onChatWidth,...chat}: {
 chatLayout?:"cover"|"column";columnWidth?:number;columnMax?:number;onChatWidth?(width:number|null):void;
 cardId:string;folders:ComponentProps<typeof CardDetailPane>["folders"];onClose():void;onCloseChat?():void;
 cardList:CardListControl;
 hideCardList?:boolean;
 onOpenSession:ComponentProps<typeof CardDetailPane>["onOpenSession"];mobileMode:boolean;mobileTab:string;
 onExpandSession?(session:SessionSummary):void;
 focus?:string|null;
 initialSessionId?:ComponentProps<typeof CardDetailPane>["initialSessionId"];
 sampleExecution?:ComponentProps<typeof CardDetailPane>["sampleExecution"];
 sampleDetail?:ComponentProps<typeof CardDetailPane>["sampleDetail"];
 onSampleChange?:ComponentProps<typeof CardDetailPane>["onSampleChange"];
} & Omit<ComponentProps<typeof WorkspaceSessionColumn>,"chatClassName"|"chatTestId"|"resizeClassName"|"resizeTestId"|"onResize"|"onResizeKeyDown"|"cardSessionCount">) {
 const {t}=useTranslation();
 const detailCallbacks=useRef({onClose,onOpenSession,onSampleChange,cardId});
 detailCallbacks.current={onClose,onOpenSession,onSampleChange,cardId};
 const [sessionError,setSessionError]=useState<{cardId:string;message:string}|null>(null);
 const openSequence=useRef(0);
 const closeDetail=useCallback(()=>detailCallbacks.current.onClose(),[]);
 const activateSession=useCallback<ComponentProps<typeof CardDetailPane>["onOpenSession"]>((session,selection)=>detailCallbacks.current.onOpenSession(session,selection),[]);
 const changeSample=useCallback<NonNullable<ComponentProps<typeof CardDetailPane>["onSampleChange"]>>(update=>detailCallbacks.current.onSampleChange?.(update),[]);
 const composerLayer=useRef<CardEscapeLayer>(null);
 const files=useSessionFilesToggle();
 const storedDetail=useCardStore(s=>s.details[cardId]);
 const cardDetail=sampleDetail??storedDetail;
 const cardSessionCount=cardDetail?new Set([initialSessionId,cardDetail.card.assigneeSessionId,...cardDetail.sessions.map(session=>session.sessionId)].filter(Boolean)).size:undefined;
 const workspace=useRef<HTMLDivElement>(null);
 const chatColumn=useCardChatColumn({cardId,assigneeId:cardDetail?.card.assigneeSessionId,initialSessionId,activeSession:chat.activeSession,mobileMode,onOpenSession:activateSession,workspace,focusSelection:!!chatLayout});
 const activeCardSession=chatColumn.active;
 const selectSession=chatColumn.select;
 const openDetailSessionById=useCallback((sessionId:string)=>{
  const cardId=detailCallbacks.current.cardId,sequence=++openSequence.current;
  setSessionError(null);
  const knownSession=useDashboardStore.getState().catalog?.sessionList?.find(session=>session.agentSessionId===sessionId);
  void resolveSessionForOpen({sessionId,knownSession,fetchSessions:orchestratorSessionProvider.fetchSessions}).then(session=>{
   if(sequence!==openSequence.current||cardId!==detailCallbacks.current.cardId)return;
   if(!session){setSessionError({cardId,message:t("sessions.selectedSessionMissing")});return;}
   selectSession(session);
  }).catch(error=>{if(sequence===openSequence.current&&cardId===detailCallbacks.current.cardId)setSessionError({cardId,message:t("sessions.openSessionError",{detail:error instanceof Error?error.message:String(error)})});});
 },[t,selectSession]);
 const workspaceWidthRef=useRef(0);
 const [workspaceWidth,setWorkspaceWidth]=useState(0);
 const [layout,latestLayout,update]=useStoredPreference<CardWorkspaceLayout|null>(readV3CardWorkspaceLayout,writeV3CardWorkspaceLayout);
 const [railPreference,latestRail,setRail]=useStoredPreference<number|null>(readV3CardRailWidth,writeV3CardRailWidth);
 const [sheetPreference,latestSheet,setSheet]=useStoredPreference<number|null>(readV3CardSheetWidth,writeV3CardSheetWidth);
 const columnFits=useCardRailColumnFits();
 const detailOnly=!chatColumn.open;
 useLayoutEffect(()=>{
  onChatWidth?.(detailOnly?null:chatColumn.preference??CARD_CHAT_DEFAULT_WIDTH);
 },[onChatWidth,detailOnly,chatColumn.preference]);
 useLayoutEffect(()=>()=>onChatWidth?.(null),[onChatWidth]);
 const clientWidthNow=chatColumn.viewport;
 const cover=!detailOnly&&!mobileMode&&(chatLayout?chatLayout==="cover":clientWidthNow<CARD_CHAT_COVER_BELOW);
 const three=!detailOnly&&!mobileMode&&!cover;
 const available=Math.max(0,clientWidthNow-2*V3_PANEL_GAP_PX);
 const requestedChatWidth=(preference:number|null)=>Math.max(CARD_DETAIL_MIN_WIDTH,Math.min(preference??CARD_CHAT_DEFAULT_WIDTH,available-V3_PANEL_GAP_PX-CARD_DETAIL_MIN_WIDTH));
 const requestedChatPx=requestedChatWidth(chatColumn.preference);
 const railFor3=cardRailWidth(railPreference,cardSheetWidth(sheetPreference,clientWidthNow,workspaceWidth,railPreference));
 const railFits3=available>=railFor3+CARD_DETAIL_MIN_WIDTH+requestedChatPx+2*V3_PANEL_GAP_PX;
 const showList=!hideCardList&&columnFits&&(detailOnly||cover||(three&&railFits3));
 const showToggle=!hideCardList&&!showList;
 const [drawerRequested,setDrawerRequested]=useState(false);
 if(drawerRequested&&!showToggle)setDrawerRequested(false);
 const drawerOpen=drawerRequested&&showToggle;
 const drawer=useRef<HTMLDivElement>(null);
 const returnFromDrawer=useRef(false);
 const openDrawer=useCallback(()=>setDrawerRequested(true),[]);
 const closeDrawer=(returnFocus:boolean)=>{returnFromDrawer.current=returnFocus;setDrawerRequested(false);};
 const unreadListed=Boolean(cardList.unreadIds.size);
 const listToggle=useMemo(()=>showToggle?<CardRailToggle unread={unreadListed} expanded={drawerOpen} onOpen={openDrawer}/>:undefined,[showToggle,unreadListed,drawerOpen,openDrawer]);
 const liveList=useRef<CardListControl|null>(cardList);
 useLayoutEffect(()=>{liveList.current=cardList;return()=>{liveList.current=null;};});
 const advancingTo=useRef<{cardId:string;completed?:boolean}|null>(null);
 const planCompleteAdvance=useCallback((completedId:string)=>{
  const list=liveList.current;
  if(list?.selectedCardId!==completedId)return null;
  const nextCardId=nextCardAfterCompletion(list.cards,readCollapsed(),completedId);
  if(nextCardId===undefined)return null;
  return (written:Promise<unknown>)=>{
   const markSeen=()=>list.onMarkSeen(completedId);
   markSeen();
   void written.then(markSeen,()=>undefined);
   if(nextCardId===null){detailCallbacks.current.onClose();return;}
   advancingTo.current={cardId:nextCardId,completed:true};
   list.onOpenCard(nextCardId);
  };
 },[]);
 const planAdvance=useCallback((processedId:string)=>{
  const startOrder=attentionCardIds(liveList.current?.cards??[]);
  if(!startOrder.includes(processedId))return null;
  return ()=>{
   const list=liveList.current;
   if(list?.selectedCardId!==processedId)return;
   const nextCardId=nextAttentionCardId(startOrder,list.cards,processedId);
   if(!nextCardId)return;
   advancingTo.current={cardId:nextCardId};
   list.onMarkSeen(processedId);
   list.onOpenCard(nextCardId);
  };
 },[]);
 useLayoutEffect(()=>{
  const advanced=advancingTo.current;
  if(advanced?.cardId!==cardId)return;
  advancingTo.current=null;
  if(showList)focusCardRail(workspace.current?.querySelector<HTMLElement>(".v3-card-rail-groups")??null);
  else if(advanced.completed)workspace.current?.querySelector<HTMLButtonElement>("[data-card-close]")?.focus({preventScroll:true});
 },[cardId,showList]);
 const [host,setHost]=useState<Element|null>(null);
 const [openerTrail]=useState(()=>{
  const trail:HTMLElement[]=[];
  for(let node=document.activeElement as HTMLElement|null;node&&node!==document.body;node=node.parentElement)trail.push(node);
  return trail;
 });
 useLayoutEffect(()=>{
  setHost(workspace.current?.closest('.v3-shell')??null);
  return ()=>{
   requestAnimationFrame(()=>focusNearRemovedOpener(openerTrail));
   const opener=openerTrail[0];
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
 const clientWidth=document.documentElement.clientWidth;
 const sheetBounds=cardSheetBounds(clientWidth,railPreference);
 const sheetWidth=cardSheetWidth(sheetPreference,clientWidth,workspaceWidth,railPreference);
 const railWidth=cardRailWidth(railPreference,sheetWidth);
 const threeWidth=showList?Math.min(available,sheetWidth+V3_PANEL_GAP_PX+CARD_CHAT_DEFAULT_WIDTH):available;
 const chatMaximum=columnMax??threeWidth-CARD_DETAIL_MIN_WIDTH-V3_PANEL_GAP_PX-(showList?railWidth+V3_PANEL_GAP_PX:0);
 const fitChatWidth=(width:number)=>Math.max(CARD_DETAIL_MIN_WIDTH,Math.min(width,chatMaximum));
 const chatPx=columnWidth??fitChatWidth(requestedChatPx);
 const moveRailEdge=(deltaPx:number)=>{
  const sheet=cardSheetWidth(latestSheet.current,clientWidth,workspaceWidth,latestRail.current);
  setRail(cardRailWidth(cardRailWidth(latestRail.current,sheet)+deltaPx,sheet));
 };
 const moveSheetEdge=(deltaPx:number)=>{
  const sheet=cardSheetWidth(latestSheet.current,clientWidth,workspaceWidth,latestRail.current);
  const shownSheet=three&&showList?Math.min(sheet,available-V3_PANEL_GAP_PX-CARD_CHAT_DEFAULT_WIDTH):sheet;
  setSheet(cardSheetWidth(shownSheet-deltaPx,clientWidth,workspaceWidth,latestRail.current));
 };
 const listEdgeKey=(event:import("react").KeyboardEvent<HTMLDivElement>,move:(deltaPx:number)=>void,reset:()=>void)=>{
  if(event.key==="Home"){event.preventDefault();reset();}
  else if(event.key==="ArrowLeft"||event.key==="ArrowRight"){event.preventDefault();move(event.key==="ArrowLeft"?-CARD_LIST_KEY_STEP:CARD_LIST_KEY_STEP);}
 };
 const drag=(delta:number,edge:"left"|"middle")=>{
  const width=workspaceWidthRef.current;
  if(width<=0)return;
  const next=resizeCardWorkspace(width,latestLayout.current,delta*clientWidth/100,edge);
  if(next!==undefined)update(next);
 };
 const key=(event:import("react").KeyboardEvent<HTMLDivElement>,edge:"left"|"middle")=>{
  if(!["Home","ArrowLeft","ArrowRight"].includes(event.key))return;
  event.preventDefault();
  const next=cardWorkspaceLayoutForKey(workspaceWidthRef.current,latestLayout.current,event.key,edge);
  if(next!==undefined)update(next);
 };
 const resizeChat=(deltaPx:number)=>chatColumn.setWidth(fitChatWidth((columnWidth??fitChatWidth(requestedChatWidth(chatColumn.latestPreference.current)))-deltaPx));
 const trailingAction=useMemo(()=>!mobileMode&&chatColumn.availableId&&!chatColumn.open?<DashboardIconCap data-card-chat-toggle label={t("sessions.sessionChat")} onClick={chatColumn.show}><MessageSquare className="h-4 w-4" aria-hidden="true"/></DashboardIconCap>:undefined,[mobileMode,chatColumn.availableId,chatColumn.open,chatColumn.show,t]);
 const panes=<>
  <div inert={cover||undefined} className={files.open && activeCardSession ? "v3-files-detail-hidden" : "v3-files-detail-visible"}>{sessionError?.cardId===cardId?<p role="alert" className="v3-card-error">{sessionError.message}</p>:null}<CardDetailPane cardId={cardId} focus={focus} folders={folders} onClose={closeDetail} onOpenSession={chatColumn.select} onOpenSessionById={openDetailSessionById} initialSessionId={initialSessionId} sampleDetail={sampleDetail} sampleExecution={sampleExecution} onSampleChange={onSampleChange?changeSample:undefined} escapeRef={composerLayer} leadingAction={listToggle} trailingAction={trailingAction} planAdvance={planAdvance} planCompleteAdvance={planCompleteAdvance} onOpenCard={cardList.onOpenCard}/></div>
  {files.open && activeCardSession && <div className={cover?"v3-card-files-cover":"v3-files-detail-visible"}><SessionFilesPane sessionId={activeCardSession.agentSessionId} storeScope={chat.storeScope} onClose={files.close} scrollTop={files.readScroll(activeCardSession.agentSessionId)} onScroll={position=>files.saveScroll(activeCardSession.agentSessionId,position)} initiallyExpanded={files.readExpanded(activeCardSession.agentSessionId)} onExpandedChange={value=>files.saveExpanded(activeCardSession.agentSessionId,value)} initiallySessionOpen={files.readSection(activeCardSession.agentSessionId, "session")} initiallyOtherOpen={files.readSection(activeCardSession.agentSessionId, "other")} onSectionChange={(section,value)=>files.saveSection(activeCardSession.agentSessionId,section,value)}/></div>}
  {!detailOnly&&<WorkspaceSessionColumn cardChat cardSessionCount={cardSessionCount} filesOpen={files.open} onToggleFiles={files.toggle} {...chat} activeSession={activeCardSession} loading={!activeCardSession} inert={cover&&files.open} onClose={mobileMode?onCloseChat:chatColumn.close} onExpand={!mobileMode&&onExpandSession&&activeCardSession?()=>onExpandSession(activeCardSession):undefined} chatClassName="" chatTestId="v3-card-session-chat" resizeClassName="v3-workspace-divider" resizeTestId="v3-card-workspace-divider" onResize={delta=>three?resizeChat(delta*clientWidth/100):drag(delta,"middle")} onResizeKeyDown={event=>three?listEdgeKey(event,resizeChat,()=>chatColumn.setWidth(null)):key(event,"middle")} onResizeReset={()=>three?chatColumn.setWidth(null):update(null)}
   separatorAria={three?{"aria-valuenow":chatPx,"aria-valuemin":CARD_DETAIL_MIN_WIDTH,"aria-valuemax":chatMaximum,"aria-valuetext":t("cards.pixels",{width:Math.round(chatPx)})}:{"aria-valuenow":resolved.cardWidth,"aria-valuemin":resolved.minimum,"aria-valuemax":resolved.totalWidth-resolved.gap-resolved.minimum,"aria-valuetext":t("cards.splitWidths", {card:Math.round(resolved.cardWidth),chat:Math.round(resolved.chatWidth)})}}/>}
  {drawerOpen&&<CardRailDrawer {...cardList} drawerRef={drawer} onDismiss={()=>closeDrawer(true)} onOpenCard={nextCardId=>{closeDrawer(true);cardList.onOpenCard(nextCardId);}}/>}
 </>;
 const content=<div className="v3-workspace-scrim is-chat-open" role="presentation" onMouseDown={dismissOutside}
  onKeyDown={event=>{
   if(event.defaultPrevented)return;
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(composerLayer.current?.dismiss())return;if(drawerOpen)closeDrawer(true);else if(cover&&files.open)files.close();else if(!detailOnly&&!mobileMode)chatColumn.close();else onClose();}
   if(event.key==='Tab'){
    const nodes=[...(drawerOpen?drawer:workspace).current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]')].filter(node=>node.getClientRects().length&&!node.closest('[inert]'));
    const first=nodes[0],last=nodes.at(-1);
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
   }
  }}>
  <div ref={workspace} className="v3-workspace is-chat-open" data-testid="v3-card-workspace" data-placement="overlay" data-mobile-view={mobileMode?mobileTab:undefined} data-mobile-files={mobileMode && mobileTab === "chat" && files.open ? "true" : undefined} onMouseDown={dismissOutside}
   data-card-width-px={Math.round(resolved.cardWidth)} data-pair-width-px={Math.round(resolved.totalWidth)}>
   <div className="v3-card-workspace-pair" data-card-list={showList||undefined} data-card-chat={three?"column":cover?"cover":undefined} style={mobileMode?{display:"contents"}:workspaceWidth<=0?undefined:three?{"--v3-card-sheet-width":`${threeWidth}px`,"--v3-card-rail-width":`${railWidth}px`,gridTemplateColumns:showList?`${railWidth}px minmax(0,1fr) ${chatPx}px`:`minmax(0,1fr) ${chatPx}px`,"--v3-card-chat-edge":chatLayout?`calc(100% - ${chatPx+V3_PANEL_GAP_PX}px)`:`${threeWidth-chatPx-V3_PANEL_GAP_PX}px`} as CSSProperties:showList?{"--v3-card-sheet-width":`${sheetWidth}px`,"--v3-card-rail-width":`${railWidth}px`} as CSSProperties:{width:resolved.totalWidth,gridTemplateColumns:detailOnly?"minmax(0,1fr)":`${resolved.cardWidth}px ${resolved.gap}px minmax(0,1fr)`,"--v3-card-chat-edge":`${resolved.cardWidth}px`} as CSSProperties}
    onMouseDownCapture={event=>{if(drawerOpen&&!(event.target as Element).closest(".v3-card-rail-drawer-layer"))closeDrawer(false);}}>
    {!cover&&<EdgeResizer className="v3-card-workspace-left-divider" testId="v3-card-workspace-left-divider" label={t("cards.cardAndChatWidth")} values={{"aria-valuenow":showList?sheetWidth:resolved.totalWidth,"aria-valuemin":showList?sheetBounds.minimum:resolved.totalMinimum,"aria-valuemax":showList?sheetBounds.maximum:workspaceWidth,"aria-valuetext":t("cards.pixels",{width:Math.round(showList?sheetWidth:resolved.totalWidth)})}}
     onDrag={delta=>showList?moveSheetEdge(delta*clientWidth/100):drag(delta,"left")} onKeyDown={event=>showList?listEdgeKey(event,moveSheetEdge,()=>setSheet(null)):key(event,"left")} onReset={()=>showList?setSheet(null):update(null)}/>}
    {showList&&!cover&&<EdgeResizer className="v3-card-rail-resizer" testId="v3-card-rail-resizer" label={t("cards.rail.title")} values={{"aria-valuenow":railWidth,"aria-valuemin":CARD_RAIL_MIN_WIDTH,"aria-valuemax":Math.min(CARD_RAIL_MAX_WIDTH,sheetWidth-V3_PANEL_GAP_PX-CARD_DETAIL_MIN_WIDTH)}} onDrag={delta=>moveRailEdge(delta*clientWidth/100)} onKeyDown={event=>listEdgeKey(event,moveRailEdge,()=>setRail(null))} onReset={()=>setRail(null)}/>}
    {showList&&<CardRail {...cardList} inert={cover}/>}
    {panes}
   </div>
  </div>
 </div>;
 return host?createPortal(content,host):content;
}
