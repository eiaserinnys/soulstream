import { useTranslation } from "react-i18next";
import type {CardExecutionState} from "@seosoyoung/soul-ui/cards/card-execution-state";
import {cardExecutionState,subscribeCardExecution} from "@seosoyoung/soul-ui/cards/card-execution";
import {detachPrompt,type DetachPrompt} from "@seosoyoung/soul-ui/cards/detach-agents";
import {CardApiError} from "@seosoyoung/soul-ui/cards/card-api";
import {CardExecutionSettingsDialog} from "./CardExecutionSettings";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo, useImperativeHandle, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { Check, MoreHorizontal } from "lucide-react";
import { CARD_COLOR_KEYS, type CardColor } from "../../../packages/wire-schema/src/card_colors";
import type { CardStatus } from "../../../packages/wire-schema/generated/typescript/index";
import { type CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { Button, DashboardIconCap, FrameLoading, StatusChip, useDashboardStore, Popover, PopoverPopup, PopoverTrigger, AlertDialog, AlertDialogPopup, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter } from "@seosoyoung/soul-ui";
import type { CardQueueStatusActivator } from "@seosoyoung/soul-ui/cards/CardQueue";
import { cardStatusLabel, isCardWaitingForSignIn } from "@seosoyoung/soul-ui/cards/card-display";
import { cardDependencyStatus } from "./CardActions";
import "./v3-card-status-picker.css";

export type { CardStatusControl } from "./card-status-coordinator";
import { cardStatusChoices, useCardStatusCoordinator, type CardStatusControl } from "./card-status-coordinator";
import { useCardBoardLayer } from "./card-board-layer";
export interface CardStatusHandle { request(status?:CardStatus):void; requestColor():void; }

function keepFocusOnMovedCard(cardId:string){
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    if(document.activeElement&&document.activeElement!==document.body)return;
    document.querySelector<HTMLElement>(`[data-card-id="${cardId}"] .v3-postit-status-trigger`)?.focus();
  }));
}

/** The existing status popup hosts all transition entry points. */
export function CardStatusPicker({card,control,onOpen,ref,sampleExecution,activator,trigger="chip",triggerSize="small",menuItems,menuFooter,menuTriggerRef,onDetach}: {
  card:CardRow;control:CardStatusControl;onOpen():void;ref?:Ref<CardStatusHandle>;sampleExecution?:CardExecutionState;activator?:CardQueueStatusActivator;trigger?:"chip"|"more";triggerSize?:"small"|"default";menuItems?:{key:string;label:string;disabled?:boolean;onSelect():void}[];menuFooter?:ReactNode;onDetach?(prompt:DetachPrompt):void;menuTriggerRef?:Ref<HTMLButtonElement>;
}) {
 const {t}=useTranslation();
  const observedExecution=useSyncExternalStore(subscribeCardExecution,()=>cardExecutionState(card.id),()=>undefined);
  const execution=sampleExecution??observedExecution;
  const catalogFolders=useDashboardStore(s=>s.catalog?.folders);
  const folders=control.folders??catalogFolders??[];
  const [settingsCard,setSettingsCard]=useState<CardRow|null>(null);
  const [confirmation,setConfirmation]=useState<{card:CardRow;resolve:(value:boolean)=>void}|null>(null);
  const colorButtonRefs=useRef(new Map<CardColor,HTMLButtonElement>());
  const colorButtonRefCallbacks=useRef(new Map<CardColor,(node:HTMLButtonElement|null)=>void>());
  const pendingColorFocus=useRef(false);
  const pendingStatusFocus=useRef(false);
  const statusList=useRef<HTMLDivElement>(null);
  const extraList=useRef<HTMLDivElement>(null);
  const previousView=useRef<"status"|"color">("status");
  const state=useCardStatusCoordinator(card,{...control,change:async(latest,status,reason)=>{
    if(status==='running' && latest.dependsOn?.some(dependency=>!dependency.met)) {
      const accepted=await new Promise<boolean>(resolve=>setConfirmation({card:latest,resolve}));
      if(!accepted)return;
    }
    const openSettings=()=>{state.close();setSettingsCard(latest);};
    if(status==='running'&&!latest.assigneeSessionId&&(!latest.nodeId||!latest.assigneeAgentId||!latest.modelPreset)){
      openSettings();return;
    }
    try{return await control.change(latest,status,reason);}
    catch(error){if(status==='running'&&!latest.assigneeSessionId&&error instanceof CardApiError&&error.code==='CARD_EXECUTION_SETTINGS_REQUIRED'){openSettings();return;}throw error;}
  }});
  const {open,view,changeOpen,detail,loaded,loading,busy,error,refresh,unavailable,change,changeColor,showColors,showStatuses}=state;
  const detach=trigger==="more" && detail && onDetach ? detachPrompt(detail) : null;
  const currentColor=detail?.card.color??card.color??"yellow";
  const currentCard=detail?.card??card;
  const currentStatus=currentCard.status;
  const statusOutsideChoices=(cardStatusChoices as readonly CardStatus[]).includes(currentStatus)?null:currentStatus;
  const colorButtonRef=(color:CardColor)=>{
    let callback=colorButtonRefCallbacks.current.get(color);
    if(!callback){callback=node=>{if(node)colorButtonRefs.current.set(color,node);else colorButtonRefs.current.delete(color);};colorButtonRefCallbacks.current.set(color,callback);}
    return callback;
  };
  const initialColorFocus=useCallback(()=>{
    const selected=colorButtonRefs.current.get(currentColor);
    const target=selected&&!selected.disabled?selected:CARD_COLOR_KEYS.map(color=>colorButtonRefs.current.get(color)).find(button=>button&&!button.disabled);
    if(target)pendingColorFocus.current=false;
    return target??false;
  },[currentColor]);
  const statusFocusTarget=useCallback(()=>statusList.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:not(:disabled)')
    ?? statusList.current?.querySelector<HTMLButtonElement>('button:not(:disabled)'),[]);
  const initialStatusFocus=useCallback((interaction:"mouse"|"touch"|"pen"|"keyboard"|"")=>{
    if(interaction!=="keyboard")return;
    const target=extraList.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")??statusFocusTarget();
    pendingStatusFocus.current=!target;
    return target;
  },[statusFocusTarget]);
  useLayoutEffect(()=>{
    if(!open){pendingStatusFocus.current=false;return;}
    if(!pendingStatusFocus.current||view!=="status"||unavailable)return;
    const target=statusFocusTarget();
    if(!target)return;
    target.focus();pendingStatusFocus.current=false;
  },[open,view,unavailable,currentStatus,statusFocusTarget]);
  useLayoutEffect(()=>{
    const enteringColor=previousView.current!=="color"&&view==="color";
    previousView.current=view;
    if(view!=="color")pendingColorFocus.current=false;
    if(enteringColor)pendingColorFocus.current=true;
    if(!pendingColorFocus.current||!open||view!=="color"||unavailable)return;
    const selected=colorButtonRefs.current.get(currentColor);
    const target=selected&&!selected.disabled?selected:CARD_COLOR_KEYS.map(color=>colorButtonRefs.current.get(color)).find(button=>button&&!button.disabled);
    if(!target||!target.isConnected)return;
    target.focus();pendingColorFocus.current=false;
  },[open,view,detail,loading,unavailable,currentColor]);
  // Base UI's Viewport remeasures content when the active trigger payload changes.
  const popupContent=useMemo(()=>({error,execution,loading,detail,view}),[error,execution,loading,detail,view]);
  const layer=useCardBoardLayer();
  useEffect(()=>{if(open)return layer?.claim();},[layer,open]);
  useImperativeHandle(ref,()=>({request:status=>{void state.request(status);},requestColor:()=>{void state.requestColor();}}));
  useEffect(()=>{activator?.onPopupOpenChange(open);},[activator?.onPopupOpenChange,open]);
  const tone = card.status === "blocked" && card.blockedKind === "question" ? "question" : card.status;
  const answerConfirmation=(value:boolean)=>{confirmation?.resolve(value);setConfirmation(null);};
  return <>{settingsCard?<CardExecutionSettingsDialog card={settingsCard} folders={folders} startAfterSave assignment={control.assignment} onSave={control.saveSettings} onStart={saved=>control.change(saved,"running")} onClose={()=>setSettingsCard(null)}/>:null}
  <AlertDialog open={Boolean(confirmation)} onOpenChange={next=>{if(!next)answerConfirmation(false);}}><AlertDialogPopup>
    <AlertDialogHeader><AlertDialogTitle>{t("cards.dependenciesIncomplete")}</AlertDialogTitle><AlertDialogDescription className="v3-card-start-confirm-description">
      {t("cards.dependenciesStartPrompt", {dependencies:confirmation?.card.dependsOn?.filter(dep=>!dep.met).map(dep=>`${dep.number==null?dep.title:`#${dep.number}`}(${cardDependencyStatus(dep,t).label})`).join(", ")})}
    </AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><Button variant="outline" onClick={()=>answerConfirmation(false)}>{t("cards.cancel")}</Button><Button onClick={()=>answerConfirmation(true)}>{t("cards.startNow")}</Button></AlertDialogFooter>
  </AlertDialogPopup></AlertDialog><Popover open={open&&!confirmation} onOpenChange={(next,details)=>{
    if(details.reason==="escape-key")details.event.preventDefault();
    changeOpen(next);
  }}>
    <PopoverTrigger ref={activator?.setActivatorNodeRef} {...activator?.attributes} {...activator?.listeners}
      render={trigger==="more"?<DashboardIconCap ref={menuTriggerRef} data-chronicle-menu={menuItems?"":undefined} size={triggerSize} label={t("cards.statusMenu")}><MoreHorizontal className="h-4 w-4" aria-hidden="true"/></DashboardIconCap>:undefined}
      payload={popupContent}
      {...(trigger==="chip"?{className:"v3-postit-status-trigger","aria-label":t("cards.changeStatus")}:{})}
      aria-disabled={control.pending||activator?.disabled||false}
      disabled={control.pending||activator?.disabled||false} style={activator?{touchAction:"none"}:undefined}
      onClick={event => event.stopPropagation()}
      >
      {trigger==="chip"?<StatusChip label={execution?.phase==="pending"?t("cards.starting"):cardStatusLabel(card,t)} tone={tone}/>:null}
    </PopoverTrigger>
    <PopoverPopup align={trigger==="more"?"end":"start"} className="v3-surface v3-card-status-picker glass-strong glass-chrome min-w-32 max-w-(--available-width)" data-card-status-picker onClick={event => event.stopPropagation()} initialFocus={view==="color"?initialColorFocus:initialStatusFocus}>
      <div className="v3-card-status-picker-content">
        {execution && execution.phase!=='pending'?<><p data-v3-selectable-content="true" role={execution.phase==='error'?'alert':'status'}>{execution.phase==="delayed"&&!sampleExecution?t("cards.executionDelayed"):execution.message}</p><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void state.request('running')}>{execution.phase==='delayed'?t("cards.checkAgain"):t("cards.retry")}</Button></>:null}
        {loading ? <FrameLoading inline label={t("cards.loading")} /> : null}
        {error ? <><p data-v3-selectable-content="true" role={error.startsWith("실행 결과" /* i18n-ignore: 실행 결과 안내 접두사로 알림 역할을 판별합니다. */)?"status":"alert"}>{error}</p><Button size="sm" variant="ghost" disabled={busy} onClick={() => void refresh()}>{loaded ? t("cards.refreshAndRetry") : t("cards.reload")}</Button></> : null}
        {view==="status"?<>{menuItems?<div ref={extraList}>{menuItems.map(item=><Button key={item.key} variant="menu" disabled={item.disabled} {...{[`data-chronicle-${item.key}`]:""}} onClick={()=>{state.close();item.onSelect();}}>{item.label}</Button>)}</div>:null}
          {statusOutsideChoices?<p data-v3-selectable-content="true">{t("cards.statusOutsideChoices", {status:t(`cards.status.${statusOutsideChoices}`)})}</p>:null}
          <div ref={statusList} className="v3-card-picker-options" aria-label={t("cards.statusList")}>{cardStatusChoices.map(status => {
            const entry=detail?.allowedTransitions?.find(item=>item.command==="set_card_status"&&item.to===status);
            return <Button key={status} variant="menu"
            aria-pressed={status === currentStatus} disabled={unavailable||entry?.allowed===false}
            onClick={() => { void change(status); keepFocusOnMovedCard(card.id); }}>{status === "blocked" && isCardWaitingForSignIn(currentCard) ? t("cards.authWait") : cardStatusLabel({...card, status,blockedKind:null,blockedDetail:null},t)}
            {entry?.deniedBy && <span className="v3-rule-guidance">{entry.deniedBy} · {entry.guidance}</span>}</Button>;
          })}</div>
          {control.changeColor?<Button variant="menu" aria-pressed="false" disabled={unavailable} onClick={showColors}>
            {t("cards.cardColor", {color:t(`cards.color.${currentColor}`)})}
          </Button>:null}
          {menuFooter}
          {detach && onDetach ? <Button variant="menu" disabled={unavailable} data-chronicle-detach="" onClick={()=>{state.close();onDetach(detach);}}>{t("cards.detachMenu")}</Button> : null}
        </>:<>
          <div className="v3-card-picker-options" aria-label={t("cards.colorList")}>{CARD_COLOR_KEYS.map(color=>{
            const selected=color===currentColor;
            return <Button key={color} ref={colorButtonRef(color)} variant="menu"
              aria-pressed={selected} disabled={unavailable}
              onClick={()=>void changeColor(color)}>
              <span className="inline-flex size-4 shrink-0 items-center justify-center">{selected?<Check className="size-4" aria-hidden="true"/>:null}</span>
              <span>{t(`cards.color.${color}`)}</span>
            </Button>;
          })}</div>
          <Button variant="ghost" disabled={busy} onClick={showStatuses}>{t("cards.back")}</Button>
        </>}
      </div>
    </PopoverPopup>
  </Popover></>;
}
