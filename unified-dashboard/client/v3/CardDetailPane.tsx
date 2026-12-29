import { memo, type ReactNode, type Ref } from "react";
import { Button, DashboardIconCap, FrameLoading, StatusChip, type CatalogFolder, type SessionSummary } from "@seosoyoung/soul-ui";
import { ArrowLeft, Check, Play, LoaderCircle, RotateCw, ChevronDown, ChevronRight } from "lucide-react";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { CardStatusPicker } from "./CardStatusPicker";
import { CardExecutionSettings } from "./CardExecutionSettings";
import { dialoguesAssignment } from "./dialogues-api";
import { CardTimeline } from "./CardTimeline";
import { CardCheckItems } from "./CardCheckItems";
import { CardDecideBar } from "./CardDecideBar";
import { CardCommentInput } from "./CardCommentInput";
import { CardProgressError } from "./CardProgressError";
import { QuestionDockHeader } from "./chronicle/question/QuestionDockHeader";
import { QuestionInputTargetChip } from "./chronicle/question/QuestionInputTargetChip";
import { cardDecideMode } from "@seosoyoung/soul-ui/cards/card-decide-mode";
import { accessibleShortLabel } from "../lib/accessible-short-label";
import { cardDependencyStatus } from "./CardActions";
import { cardDependencyStopReason } from "../../../packages/wire-schema/src/card_dependency_display";
import { useCardDetailController } from "./chronicle/useCardDetailController";
import { ChronicleNow } from "./chronicle/ChronicleNow";
import { CardDecisionBanner } from "./CardDecisionBanner";
import { ChronicleJumpBar } from "./chronicle/ChronicleJumpBar";
import { ChronicleMenu } from "./chronicle/ChronicleMenu";
import { ChronicleTitle } from "./chronicle/ChronicleTitle";
import type { CardDetail } from "@seosoyoung/soul-ui/cards/card-types";
import type { CardExecutionState } from "@seosoyoung/soul-ui/cards/card-execution-state";
import type { CardEscapeLayer } from "./CardDecideState";
import type { CardSessionSelection } from "./CardSessionHistory";
import "./v3-cards.css";
import "./v3-card-chronicle.css";
import "./v3-card-chronicle-stream.css";
export { cardRequestMarkdown } from "./card-request-markdown";
export type CardDetailPaneProps={cardId:string;folders:readonly CatalogFolder[];onClose():void;onOpenSession(session:SessionSummary,selection?:CardSessionSelection):void;onOpenSessionById?(sessionId:string):void;onOpenCard?(cardId:string):void;focus?:string|null;initialSessionId?:string|null;sampleDetail?:CardDetail;sampleDetachRefused?:boolean;sampleExecution?:CardExecutionState;onSampleChange?(update:(current:CardDetail)=>CardDetail):void;escapeRef?:Ref<CardEscapeLayer>;leadingAction?:ReactNode;trailingAction?:ReactNode;
 /** 처리를 시작할 때 부른다. 처리 뒤에 넘어갈 카드가 있을 수 있으면 넘어가는 함수를 낸다. */
 planAdvance?(cardId:string):(()=>void)|null;
 planCompleteAdvance?(cardId:string):((written:Promise<unknown>)=>void)|null};
export const CardDetailPane = memo(function CardDetailPane(props:CardDetailPaneProps) {
 const model=useCardDetailController(props);
 if(!model.ready)return model.error?<div className="v3-detail-section v3-card-detail-error" role="alert">{model.error}<Button variant="outline" onClick={()=>void useCardStore.getState().loadCard(model.cardId,model.t).catch(()=>undefined)}>{model.t("cards.retry")}</Button></div>:<div className="v3-detail-pane v3-card-detail border border-glass-border glass-strong glass-chrome lg-rim"><FrameLoading label={model.t("cards.loadingCards")}/></div>;
 const {t,cardId,card,detail,olderHistory,error,execution,scroll,trackScroll,stopFollowing,dock,surface,webglActive,stopFollowingOnInteraction,sampleDetail,sampleUpload,uploadUrl,upload,nodeId,portrait,user,sessionIds,initialSessionId,onOpenSession,openQuestions,openQuestion,openQuestionEntries,hasQuestionDraft,selectQuestion,appendQuestion,jumpToQuestion,jumpRequest,newReports,sessionsOpen,setSessionsOpen,revealItemRequest,jumpToStart,jumpToNow,followLatest,revealItem,decideQuestion,folders,statusPicker,statusControl,decision,pending,allChecked,startable,actionLabel,confirmItem,chooseTargetItem,updateSample,decide,snooze,composer,targetItemId,setTargetItemId,targetItem,validTarget,clearQuestionTarget,questionTarget,focusRequestForCard,requestFocus,sentNotice,followSent,submit,pendingConfirmations}=model;
 const dependencies=card.dependsOn??[];
 const dependencyRows=(met:boolean)=>dependencies.filter(dep=>dep.met===met).map(dep=><Button key={dep.id} variant="outline" className="v3-card-dependency-row" data-unmet={!dep.met||undefined} data-stopped={cardDependencyStopReason(dep)!==null||undefined} onClick={()=>props.onOpenCard?.(dep.id)}><span className="v3-card-dependency-number">{dep.number==null?"":`#${dep.number}`}</span><span className="v3-card-dependency-title">{dep.title}</span><StatusChip tone={cardDependencyStatus(dep,t).tone} label={cardDependencyStatus(dep,t).label}/><ChevronRight className="h-4 w-4" aria-hidden="true"/></Button>);
 const targetPosition=validTarget?openQuestions.findIndex(question=>question.id===validTarget.questionId):-1;
 const targetChip=!composer.open?undefined:targetItemId!==null
  ?<QuestionInputTargetChip target={{kind:"item",number:targetItemId,title:targetItem?.title??t("cards.item")}} onClear={()=>{setTargetItemId(null);composer.unfold();requestFocus();}}/>
  :validTarget?<QuestionInputTargetChip target={validTarget.kind==="append"
   ?{kind:"append",title:detail?.questions.find(question=>question.id===validTarget.questionId)?.title?.trim()||validTarget.label}
   :{kind:"ask",index:targetPosition>=0?targetPosition+1:null,count:openQuestions.length}} onClear={clearQuestionTarget}/>
  :openQuestion?<QuestionInputTargetChip target={{kind:"free"}}/>:undefined;
 const draftQuestionId=targetItemId!==null?undefined:validTarget?.questionId??openQuestion?.id??undefined;
 return <article ref={surface} className="v3-detail-pane v3-card-detail border border-glass-border glass-strong glass-chrome lg-rim" data-liquid-glass-webgl={webglActive?"true":undefined} data-testid="card-detail">
  <header className="v3-panel-header v3-panel-head v3-panel-head--card v3-chronicle-toolbar v3-detail-gutter">
   <div className="v3-chronicle-toolbar-leading">{props.leadingAction}<DashboardIconCap data-card-close label={t("cards.closeCard")} onClick={props.onClose}><ArrowLeft className="h-4 w-4"/></DashboardIconCap><span className="v3-chronicle-crumb">{folders.find(folder=>folder.id===card.folderId)?.name} {card.number==null?"":`#${card.number}`}</span></div>
   <div className="v3-folder-header-actions" data-complete-emphasis={allChecked||undefined}>{props.trailingAction}
    <DashboardIconCap label={actionLabel} disabled={pending||decision.busy||execution?.phase==='pending'||card.status==='done'&&!execution} onClick={()=>{if(!allChecked&&(execution||startable))statusPicker.current?.request('running');else decide('done');}}>{execution?.phase==='pending'?<LoaderCircle className="h-4 w-4 animate-spin"/>:allChecked?<Check className="h-4 w-4"/>:execution?<RotateCw className="h-4 w-4"/>:startable?<Play className="h-4 w-4"/>:<Check className="h-4 w-4"/>}</DashboardIconCap>
    <ChronicleMenu key={cardId} card={card} detail={detail} control={statusControl} sampleExecution={props.sampleExecution} sessionIds={sessionIds} initialSessionId={initialSessionId} onOpenSession={onOpenSession} onSnooze={snooze} portrait={portrait} userPortrait={user?.picture}/>
   </div>
  </header>
  <ChronicleJumpBar card={card} detail={detail} newReports={newReports} sessionsOpen={sessionsOpen}
    onStatus={jumpToStart} onSessions={()=>jumpToNow(true)} onNow={()=>jumpToNow(false)} onLatest={followLatest}/>
  {execution&&execution.phase!=="pending"?<p role={execution.phase==="error"?"alert":"status"} className="v3-card-error" data-v3-selectable-content="true">{execution.message}</p>:null}
  {error&&detail?<div role="alert" className="v3-card-error v3-card-detail-error" data-v3-selectable-content="true">{error}</div>:null}
  <div className="v3-detail-scroll v3-card-panel-scroll v3-detail-gutter" ref={scroll} data-chronicle-scroll
   onScroll={event=>trackScroll(event.currentTarget)}
   onWheel={event=>{if(event.deltaY<0)stopFollowing();}}
   onClickCapture={event=>stopFollowingOnInteraction(event.target)}
   onKeyDownCapture={event=>{
    if(["ArrowUp","PageUp","Home"].includes(event.key))stopFollowing();
    else if(event.key==="Enter"||event.key===" ")stopFollowingOnInteraction(event.target);
   }}>
   <div className="v3-task-detail-content v3-chronicle-content">
    <header className="v3-chronicle-head"><div className="v3-chronicle-head-meta"><CardStatusPicker key={card.id} sampleExecution={props.sampleExecution} ref={statusPicker} card={card} onOpen={()=>{}} control={statusControl}/><span>{t("cards.chronicleStarted",{date:new Date(card.createdAt).toLocaleDateString()})}</span></div>
     <ChronicleTitle key={card.id} title={card.title} onRename={async title=>{if(sampleDetail)updateSample(current=>({...current,card:{...current.card,title}}));else await useCardStore.getState().mutate(cardId,"",{title},"PATCH",t);}}/>
     {dependencyRows(false)}{dependencies.some(dep=>dep.met)?<details className="v3-chronicle-prerequisites">
      <summary>{t("cards.chronicleDependenciesMet",{count:dependencies.filter(dep=>dep.met).length})}<ChevronDown className="size-4" aria-hidden="true"/></summary>
      {dependencyRows(true)}
     </details>:null}
     {!card.assigneeSessionId?<CardExecutionSettings assignment={sampleDetail?dialoguesAssignment:undefined} card={card} folders={folders} onSave={statusControl.saveSettings}/>:null}
    </header>
    <CardDecisionBanner card={card} detail={detail}/>
    {detail?<ChronicleNow key={cardId} detail={detail} onOpenSession={props.onOpenSessionById} expanded={sessionsOpen} onExpandedChange={setSessionsOpen}/>:<section className="v3-chronicle-now" data-testid="chronicle-now">
     {error?<div role="alert" className="v3-chronicle-load-error">
      <span data-v3-selectable-content="true">{error}</span>
      <Button variant="outline" onClick={()=>void useCardStore.getState().loadCard(cardId,t).catch(()=>undefined)}>{t("cards.retry")}</Button>
     </div>:<FrameLoading inline label={t("cards.loadingCards")}/>}
    </section>}
    <section className="v3-detail-section" data-chronicle-items><div className="v3-detail-section-head"><h2>{t("cards.checkItems")}</h2><span>{card.items?.length??0}</span></div><CardCheckItems key={cardId} items={card.items} pendingConfirmations={pendingConfirmations} onConfirmChange={confirmItem} onTargetItem={chooseTargetItem} revealRequest={revealItemRequest}/></section>
    <section className="v3-detail-section" data-chronicle-timeline><div className="v3-detail-section-head"><h2>{t("cards.chronicleProgress")}</h2></div>{detail?.progressLoading?<FrameLoading label={t("cards.loadingCards")}/>:<CardTimeline key={cardId} card={card} detail={detail} olderHistory={olderHistory} portraitUrl={portrait} userPortraitUrl={user?.picture??""} onOpenSessionById={props.onOpenSessionById} onRevealItem={revealItem} detailQuestions activeQuestionId={openQuestion?.id??null} onAppendQuestion={appendQuestion} jumpRequest={jumpRequest}/>}</section>
    <div className="v3-chronicle-floaters-slot" data-chronicle-floaters-slot/>
   </div>
  </div>
  <div className="v3-card-composer-slot" ref={dock}>
   {detail?.progressError?<CardProgressError onRetry={()=>void useCardStore.getState().loadCard(cardId,t).catch(()=>undefined)}/>:null}
   {openQuestionEntries.length?<QuestionDockHeader entries={openQuestionEntries} selectedId={openQuestion?.id??null} hasDraft={hasQuestionDraft} onSelect={selectQuestion} onJump={jumpToQuestion}/>:null}
   {sentNotice?<div className="v3-card-sent-notice" role="status">{t("cards.sent")} <button type="button" onClick={()=>{followSent();}}>{t("cards.viewInComments")}</button></div>:null}
   {!composer.open||decision.recent||decision.failure?<CardDecideBar mode={cardDecideMode(card,detail?.sessions)} question={decideQuestion} snooze={{until:card.snoozedUntil,menuOpen:composer.menuOpen,onMenuOpenChange:composer.setMenuOpen,onChange:until=>void snooze(until)}} composing={composer.open} busy={pending||decision.busy} recent={decision.recent} error={decision.failure}
    onComplete={()=>decide("done")} onHold={()=>decide("on_hold")} onUndo={()=>void decision.undo()} onInstruct={()=>{composer.unfold();requestFocus();}}/>:null}
   {composer.open?<CardCommentInput uploadController={sampleDetail?sampleUpload:uploadUrl?upload:undefined} key={cardId} cardId={cardId} nodeId={nodeId} sessionId={card.assigneeSessionId} pending={pending} focusRequest={focusRequestForCard+questionTarget.focus} onSend={submit} questionId={draftQuestionId} targetChip={targetChip}
    kind={targetItemId===null&&(validTarget||openQuestion)?"answer":"comment"} placeholder={targetItemId!==null?t("cards.comment"):validTarget?.kind==="ask"?t("cards.followUpPlaceholder"):validTarget?.kind==="append"?t("cards.appendPlaceholder"):openQuestion?t("cards.answerPlaceholder"):t("cards.comment")}
    inputLabel={targetItemId===null&&!validTarget&&openQuestion?accessibleShortLabel(t,t("cards.answerPlaceholder"),t("cards.answerFreely")):undefined}/>:null}
  </div>
 </article>;
});
