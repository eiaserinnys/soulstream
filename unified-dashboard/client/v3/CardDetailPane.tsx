import { memo } from "react";
import { Button, DashboardIconCap, FrameLoading, StatusChip } from "@seosoyoung/soul-ui";
import { ArrowLeft, Check, Play, LoaderCircle, RotateCw, ChevronRight } from "lucide-react";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { CardStatusPicker } from "./CardStatusPicker";
import { FolderTitleEditor } from "./FolderTitleEditor";
import { CardExecutionSettings } from "./CardExecutionSettings";
import { dialoguesAssignment } from "./dialogues-api";
import { CardTimeline } from "./CardTimeline";
import { CardCheckItems } from "./CardCheckItems";
import { CardEvidenceStrip } from "./CardEvidenceStrip";
import { CardDecideBar } from "./CardDecideBar";
import { CardCommentInput } from "./CardCommentInput";
import { CardQuestionNotice } from "./CardQuestionBlock";
import { CardProgressError } from "./CardProgressError";
import { cardDecideMode } from "@seosoyoung/soul-ui/cards/card-decide-mode";
import { accessibleShortLabel } from "../lib/accessible-short-label";
import { cardDependencyStatus } from "./CardActions";
import { cardDependencyStopReason } from "../../../packages/wire-schema/src/card_dependency_display";
import { useCardDetailController } from "./chronicle/useCardDetailController";
import { ChronicleNow } from "./chronicle/ChronicleNow";
import { ChronicleMenu } from "./chronicle/ChronicleMenu";
import type { CatalogFolder, SessionSummary } from "@seosoyoung/soul-ui";
import type { CardDetail } from "@seosoyoung/soul-ui/cards/card-types";
import type { CardExecutionState } from "@seosoyoung/soul-ui/cards/card-execution-state";
import type { CardEscapeLayer } from "./CardDecideState";
import type { CardSessionSelection } from "./CardSessionHistory";
import type { ReactNode, Ref } from "react";
import "./v3-cards.css";
import "./v3-card-chronicle.css";
export { cardRequestMarkdown } from "./card-request-markdown";
export type CardDetailPaneProps={cardId:string;folders:readonly CatalogFolder[];onClose():void;onOpenSession(session:SessionSummary,selection?:CardSessionSelection):void;onOpenSessionById?(sessionId:string):void;onOpenCard?(cardId:string):void;focus?:string|null;initialSessionId?:string|null;sampleDetail?:CardDetail;sampleExecution?:CardExecutionState;onSampleChange?(update:(current:CardDetail)=>CardDetail):void;escapeRef?:Ref<CardEscapeLayer>;leadingAction?:ReactNode;trailingAction?:ReactNode;
 /** 처리를 시작할 때 부른다. 처리 뒤에 넘어갈 카드가 있을 수 있으면 넘어가는 함수를 낸다. */
 planAdvance?(cardId:string):(()=>void)|null;
 planCompleteAdvance?(cardId:string):((written:Promise<unknown>)=>void)|null};
export const CardDetailPane = memo(function CardDetailPane(props:CardDetailPaneProps) {
 const model=useCardDetailController(props);
 if(!model.ready)return model.error?<div className="v3-detail-section v3-card-detail-error" role="alert">{model.error}<Button variant="outline" onClick={()=>void useCardStore.getState().loadCard(model.cardId,model.t).catch(()=>undefined)}>{model.t("cards.retry")}</Button></div>:<div className="v3-detail-pane v3-card-detail border border-glass-border glass-strong glass-chrome lg-rim"><FrameLoading label={model.t("cards.loadingCards")}/></div>;
 const {t,cardId,card,detail,error,execution,scroll,scrollGeometry,followTimeline,userScrolling,dock,surface,webglActive,stopFollowingOnToggle,sampleDetail,sampleUpload,uploadUrl,upload,nodeId,portrait,user,sessionIds,initialSessionId,onOpenSession,openQuestions,openQuestion,decideQuestion,folders,statusPicker,statusControl,decision,pending,allChecked,startable,actionLabel,confirmItem,chooseTargetItem,updateSample,decide,snooze,composer,targetItemId,setTargetItemId,targetItem,validTarget,clearQuestionTarget,questionTarget,focusRequestForCard,requestFocus,sentNotice,followSent,submit,pendingConfirmations}=model;
 const dependencies=card.dependsOn??[];
 const dependencyRows=(met:boolean)=>dependencies.filter(dep=>dep.met===met).map(dep=><Button key={dep.id} variant="outline" className="v3-card-dependency-row" data-unmet={!dep.met||undefined} data-stopped={cardDependencyStopReason(dep)!==null||undefined} onClick={()=>props.onOpenCard?.(dep.id)}><span className="v3-card-dependency-number">{dep.number==null?"":`#${dep.number}`}</span><span className="v3-card-dependency-title">{dep.title}</span><StatusChip tone={cardDependencyStatus(dep,t).tone} label={cardDependencyStatus(dep,t).label}/><ChevronRight className="h-4 w-4" aria-hidden="true"/></Button>);
 return <article ref={surface} className="v3-detail-pane v3-card-detail border border-glass-border glass-strong glass-chrome lg-rim" data-liquid-glass-webgl={webglActive?"true":undefined} data-testid="card-detail">
  <header className="v3-panel-header v3-chronicle-toolbar v3-detail-gutter">
   <div className="v3-chronicle-toolbar-leading">{props.leadingAction}<DashboardIconCap data-card-close label={t("cards.closeCard")} onClick={props.onClose}><ArrowLeft className="h-4 w-4"/></DashboardIconCap><span className="v3-chronicle-crumb">{folders.find(folder=>folder.id===card.folderId)?.name} {card.number==null?"":`#${card.number}`}</span></div>
   <div className="v3-folder-header-actions" data-complete-emphasis={allChecked||undefined}>{props.trailingAction}
    <DashboardIconCap label={actionLabel} disabled={pending||decision.busy||execution?.phase==='pending'||card.status==='done'&&!execution} onClick={()=>{if(!allChecked&&(execution||startable))statusPicker.current?.request('running');else decide('done');}}>{execution?.phase==='pending'?<LoaderCircle className="h-4 w-4 animate-spin"/>:allChecked?<Check className="h-4 w-4"/>:execution?<RotateCw className="h-4 w-4"/>:startable?<Play className="h-4 w-4"/>:<Check className="h-4 w-4"/>}</DashboardIconCap>
    {detail?<ChronicleMenu key={cardId} detail={detail} control={statusControl} sampleExecution={props.sampleExecution} sessionIds={sessionIds} initialSessionId={initialSessionId} onOpenSession={onOpenSession} portrait={portrait} userPortrait={user?.picture}/>:null}
   </div>
  </header>
  {execution&&execution.phase!=="pending"?<p role={execution.phase==="error"?"alert":"status"} className="v3-card-error" data-v3-selectable-content="true">{execution.message}</p>:null}
  {error?<div role="alert" className="v3-card-error v3-card-detail-error" data-v3-selectable-content="true">{error}{!detail?<Button variant="outline" onClick={()=>void useCardStore.getState().loadCard(cardId,t).catch(()=>undefined)}>{t("cards.retry")}</Button>:null}</div>:null}
  <div className="v3-detail-scroll v3-card-panel-scroll v3-detail-gutter" ref={scroll} onScroll={event=>{
   const el=event.currentTarget,previous=scrollGeometry.current;
   if(el.scrollHeight-el.clientHeight-el.scrollTop<=1){followTimeline.current=true;userScrolling.current=false;}
   else if(userScrolling.current&&el.scrollHeight===previous.height&&el.clientHeight===previous.viewport&&el.scrollTop<previous.top-1)followTimeline.current=false;
   scrollGeometry.current={top:el.scrollTop,height:el.scrollHeight,viewport:el.clientHeight};
  }} onWheel={event=>{userScrolling.current=true;if(event.deltaY<0)followTimeline.current=false;}} onTouchStart={()=>{userScrolling.current=true;}} onPointerDown={event=>{if(event.target===event.currentTarget)userScrolling.current=true;}} onClickCapture={event=>stopFollowingOnToggle(event.target)} onKeyDown={event=>{if(["ArrowUp","PageUp","Home"].includes(event.key)){userScrolling.current=true;followTimeline.current=false;}else if(event.key==="Enter"||event.key===" ")stopFollowingOnToggle(event.target);}}>
   <div className="v3-task-detail-content v3-chronicle-content">
    <header className="v3-chronicle-head"><div className="v3-chronicle-head-meta"><CardStatusPicker key={card.id} sampleExecution={props.sampleExecution} ref={statusPicker} card={card} onOpen={()=>{}} control={statusControl}/><span>{card.number==null?"":`#${card.number}`} {t("cards.chronicleStarted",{date:new Date(card.createdAt).toLocaleDateString()})}</span></div>
     <FolderTitleEditor variant="card" title={card.title} headingLevel={1} onRename={async title=>{if(sampleDetail)updateSample(current=>({...current,card:{...current.card,title}}));else await useCardStore.getState().mutate(cardId,"",{title},"PATCH",t);}}/>
     {dependencyRows(false)}{dependencies.some(dep=>dep.met)?<details><summary>{t("cards.chronicleDependenciesMet",{count:dependencies.filter(dep=>dep.met).length})}</summary>{dependencyRows(true)}</details>:null}
     {!card.assigneeSessionId?<CardExecutionSettings assignment={sampleDetail?dialoguesAssignment:undefined} card={card} folders={folders} onSave={statusControl.saveSettings}/>:null}
    </header>
    {detail?<ChronicleNow key={cardId} detail={detail} onOpenSession={props.onOpenSessionById}/>:<FrameLoading label={t("cards.loadingCards")}/>}
    <section className="v3-detail-section" data-chronicle-items><div className="v3-detail-section-head"><h2>{t("cards.checkItems")}</h2><span>{card.items?.length??0}</span></div><CardCheckItems key={cardId} items={card.items} pendingConfirmations={pendingConfirmations} onConfirmChange={confirmItem} onTargetItem={chooseTargetItem}/></section>
    <section className="v3-detail-section" data-chronicle-timeline><div className="v3-detail-section-head"><h2>{t("cards.chronicleProgress")}</h2></div>{detail?.progressLoading?<FrameLoading label={t("cards.loadingCards")}/>:<CardTimeline key={cardId} card={card} detail={detail} portraitUrl={portrait} userPortraitUrl={user?.picture??""} onOpenSessionById={props.onOpenSessionById} detailQuestions/>}</section>
   </div>
  </div>
  <div className="v3-card-composer-slot" ref={dock}>
   {detail?.progressError?<CardProgressError onRetry={()=>void useCardStore.getState().loadCard(cardId,t).catch(()=>undefined)}/>:null}
   {targetItemId!==null?<div className="v3-card-target-notice" role="status"><span>{t("cards.itemTarget", {number:targetItemId,title:targetItem?.title??t("cards.item")})}</span><button type="button" aria-label={t("cards.clearCommentTarget")} onClick={()=>{setTargetItemId(null);composer.unfold();requestFocus();}}>{t("cards.clear")}</button></div>:null}
   {targetItemId===null&&validTarget?<CardQuestionNotice label={validTarget.kind==="ask"?t("cards.askBack"):t("cards.appendTo", {answer:validTarget.label})} onClear={clearQuestionTarget}/>:null}
   {composer.open&&targetItemId===null&&!validTarget&&openQuestions.length>1&&openQuestion?<CardQuestionNotice label={t("cards.answerTarget", {title:openQuestion.title?.trim()||openQuestion.text})}/>:null}
   {sentNotice?<div className="v3-card-sent-notice" role="status">{t("cards.sent")} <button type="button" onClick={()=>{followSent();}}>{t("cards.viewInComments")}</button></div>:null}
   {<CardEvidenceStrip key={`evidence:${cardId}`} items={card.items} pendingConfirmations={pendingConfirmations}/>}
   {!composer.open||decision.recent||decision.failure?<CardDecideBar mode={cardDecideMode(card,detail?.sessions)} question={decideQuestion} snooze={{until:card.snoozedUntil,menuOpen:composer.menuOpen,onMenuOpenChange:composer.setMenuOpen,onChange:until=>void snooze(until)}} composing={composer.open} busy={pending||decision.busy} recent={decision.recent} error={decision.failure}
    onComplete={()=>decide("done")} onHold={()=>decide("on_hold")} onUndo={()=>void decision.undo()} onInstruct={()=>{composer.unfold();requestFocus();}}/>:null}
   {composer.open?<CardCommentInput uploadController={sampleDetail?sampleUpload:uploadUrl?upload:undefined} key={cardId} cardId={cardId} nodeId={nodeId} sessionId={card.assigneeSessionId} pending={pending} focusRequest={focusRequestForCard+questionTarget.focus} onSend={submit}
    kind={targetItemId===null&&(validTarget||openQuestion)?"answer":"comment"} placeholder={targetItemId!==null?t("cards.comment"):validTarget?.kind==="ask"?t("cards.followUpPlaceholder"):validTarget?.kind==="append"?t("cards.appendPlaceholder"):openQuestion?t("cards.answerPlaceholder"):t("cards.comment")}
    inputLabel={targetItemId===null&&!validTarget&&openQuestion?accessibleShortLabel(t,t("cards.answerPlaceholder"),t("cards.answerFreely")):undefined}/>:null}
  </div>
 </article>;
});
