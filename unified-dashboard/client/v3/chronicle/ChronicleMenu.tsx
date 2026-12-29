import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {detachCopy,submitDetach,type DetachPrompt} from "@seosoyoung/soul-ui/cards/detach-agents";
import { AlertDialog, AlertDialogPopup, AlertDialogTitle, AlertDialogHeader, AlertDialogDescription, AlertDialogFooter, Button, Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel, LinkSessionProvider, type SessionSummary } from "@seosoyoung/soul-ui";
import type {CardDetail, CardRow} from "@seosoyoung/soul-ui/cards/card-types";
import type {CardExecutionState} from "@seosoyoung/soul-ui/cards/card-execution-state";
import { CardStatusPicker, type CardStatusControl } from "../CardStatusPicker";
import { CardSessionHistory, type CardSessionSelection } from "../CardSessionHistory";
import { CardNotes } from "../CardNotes";
import { CardDecideSnooze } from "../CardDecideSnooze";

export function ChronicleMenu({card,detail,control,sampleExecution,sessionIds,initialSessionId,onOpenSession,onSnooze,portrait,userPortrait}:{
 card:CardRow;detail?:CardDetail;control:CardStatusControl;sampleExecution?:CardExecutionState;sessionIds:string[];initialSessionId?:string|null;
 onOpenSession(session:SessionSummary,selection?:CardSessionSelection):void;onSnooze(until:string|null):void;portrait?:string|null;userPortrait?:string|null;
}) {
 const {t}=useTranslation();
 const [sheet,setSheet]=useState<"sessions"|"notes"|null>(null);
 const trigger=useRef<HTMLButtonElement>(null);
 const [prompt,setPrompt]=useState<DetachPrompt|null>(null);
 const [working,setWorking]=useState(false);
 const writing=useRef(false);
 const cancel=useRef<HTMLButtonElement>(null);
 const copy=prompt && detachCopy(prompt);
 const submit=async()=>{
   if(!prompt || writing.current || !control.detach)return;
   writing.current=true;
   setWorking(true);
   try {setPrompt(await submitDetach(prompt,control.load,control.detach));}
   finally {writing.current=false;setWorking(false);}
 };
 const detached=detail?.detachedSessions??[];
 return <>
  <AlertDialog open={!!prompt} onOpenChange={open=>{if(!open&&!writing.current)setPrompt(null);}}>
   <AlertDialogPopup initialFocus={cancel} finalFocus={trigger} onKeyDown={event=>{if(event.key==="Escape")event.stopPropagation();}}>
    {copy && <>
     <AlertDialogHeader>
      <AlertDialogTitle>{t("cards."+copy.title)}</AlertDialogTitle>
      <AlertDialogDescription>{t("cards."+copy.body,{count:copy.count})}</AlertDialogDescription>
     </AlertDialogHeader>
     <AlertDialogFooter>
      <Button ref={cancel} variant="outline" disabled={working} onClick={()=>setPrompt(null)}>{t("cards."+copy.cancel)}</Button>
      <Button aria-busy={working} disabled={working} onClick={()=>void submit()}>{working?t("cards.loading"):t("cards."+copy.action)}</Button>
     </AlertDialogFooter>
    </>}
   </AlertDialogPopup>
  </AlertDialog>
  <CardStatusPicker card={card} onOpen={()=>{}} control={{...control,refreshOnOpen:!!detail}} sampleExecution={sampleExecution} trigger="more" onDetach={control.detach?setPrompt:undefined} triggerSize="default" menuTriggerRef={trigger}
   menuFooter={<CardDecideSnooze busy={control.pending} snooze={{until:card.snoozedUntil,onChange:onSnooze}}/>} menuItems={[
   {key:"sessions",label:t("cards.session"),disabled:!detail,onSelect:()=>setSheet("sessions")},
   {key:"notes",label:t("cards.notes"),disabled:!detail,onSelect:()=>setSheet("notes")},
  ]}/>
  <Dialog open={sheet!==null && !!detail} onOpenChange={open=>{if(!open)setSheet(null);}}>
   <DialogPopup className="v3-surface v3-chronicle-dialog" data-session-sheet={sheet==="sessions"||undefined} bottomStickOnMobile onKeyDown={event=>{if(event.key==="Escape")event.stopPropagation();}} finalFocus={()=>trigger.current}>
    <DialogHeader><DialogTitle>{t(sheet==="sessions"?"cards.session":"cards.notes")}</DialogTitle></DialogHeader>
    <DialogPanel className="v3-chronicle-dialog-body" scrollable={sheet!=="sessions"}>
     {detail&&sheet==="sessions"?<section className="v3-card-session-history" data-card-section="sessions"><CardSessionHistory key={`${card.id}:${initialSessionId??""}`} sessionIds={[...new Set([...sessionIds,...detached.map(s=>s.sessionId)])]} detachedSessions={detached} linkedSessions={[...detail.sessions,...(detail.descendantSessions??[]),...detached]} assigneeSessionId={card.assigneeSessionId} onOpenSession={(session,selection)=>{setSheet(null);onOpenSession(session,selection);}}/></section>:null}
     {detail&&sheet==="notes"?<LinkSessionProvider sessionId={card.assigneeSessionId}><CardNotes key={card.id} brief={card.brief} notes={detail.notes} sessions={detail.sessions} portraitUrl={portrait} userPortraitUrl={userPortrait}/></LinkSessionProvider>:null}
    </DialogPanel>
   </DialogPopup>
  </Dialog>
 </>;
}
