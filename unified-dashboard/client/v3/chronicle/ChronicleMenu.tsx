import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel, LinkSessionProvider, type SessionSummary } from "@seosoyoung/soul-ui";
import type {CardDetail} from "@seosoyoung/soul-ui/cards/card-types";
import type {CardExecutionState} from "@seosoyoung/soul-ui/cards/card-execution-state";
import { CardStatusPicker, type CardStatusControl } from "../CardStatusPicker";
import { CardSessionHistory, type CardSessionSelection } from "../CardSessionHistory";
import { CardNotes } from "../CardNotes";

export function ChronicleMenu({detail,control,sampleExecution,sessionIds,initialSessionId,onOpenSession,portrait,userPortrait}:{
 detail:CardDetail;control:CardStatusControl;sampleExecution?:CardExecutionState;sessionIds:string[];initialSessionId?:string|null;
 onOpenSession(session:SessionSummary,selection?:CardSessionSelection):void;portrait?:string|null;userPortrait?:string|null;
}) {
 const {t}=useTranslation();
 const [sheet,setSheet]=useState<"sessions"|"notes"|null>(null);
 const trigger=useRef<HTMLButtonElement>(null);
 return <>
  <CardStatusPicker card={detail.card} onOpen={()=>{}} control={control} sampleExecution={sampleExecution} trigger="more" triggerSize="default" menuTriggerRef={trigger} menuItems={[
   {key:"sessions",label:t("cards.session"),onSelect:()=>setSheet("sessions")},
   {key:"notes",label:t("cards.notes"),onSelect:()=>setSheet("notes")},
  ]}/>
  <Dialog open={sheet!==null} onOpenChange={open=>{if(!open)setSheet(null);}}>
   <DialogPopup className="v3-surface v3-chronicle-dialog" bottomStickOnMobile onKeyDown={event=>{if(event.key==="Escape")event.stopPropagation();}} finalFocus={()=>trigger.current}>
    <DialogHeader><DialogTitle>{t(sheet==="sessions"?"cards.session":"cards.notes")}</DialogTitle></DialogHeader>
    <DialogPanel className="v3-chronicle-dialog-body">
     {sheet==="sessions"?<section className="v3-card-session-history" data-card-section="sessions"><CardSessionHistory key={`${detail.card.id}:${initialSessionId??""}`} sessionIds={sessionIds} linkedSessions={[...detail.sessions,...(detail.descendantSessions??[])]} assigneeSessionId={detail.card.assigneeSessionId} onOpenSession={(session,selection)=>{setSheet(null);onOpenSession(session,selection);}}/></section>:null}
     {sheet==="notes"?<LinkSessionProvider sessionId={detail.card.assigneeSessionId}><CardNotes key={detail.card.id} brief={detail.card.brief} notes={detail.notes} sessions={detail.sessions} portraitUrl={portrait} userPortraitUrl={userPortrait}/></LinkSessionProvider>:null}
    </DialogPanel>
   </DialogPopup>
  </Dialog>
 </>;
}
