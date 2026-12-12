import { useTranslation } from "react-i18next";
import { resolveLanguage } from "@soulstream/i18n";
import type {CardExecutionState} from "@seosoyoung/soul-ui/cards/card-execution-state";
import { accessibleShortLabel } from "../lib/accessible-short-label";
import {dialoguesAssignment} from "./dialogues-api";
import {CardExecutionSettings} from "./CardExecutionSettings";
import {useLocalDialogueUpload} from "./use-local-dialogue-upload";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from "react";
import { useFileUpload } from "@seosoyoung/soul-ui/hooks/useFileUpload";
import { CardDecideBar } from "./CardDecideBar";
import { cardDecideMode } from "../../../packages/soul-ui/src/cards/card-decide-mode";
import { useCardComposerFold, useCardDecision, type CardEscapeLayer } from "./CardDecideState";
import { Button, DashboardIconCap, FrameLoading, LinkSessionProvider, StatusChip, useAuth, useAgentPortraitUrlResolver, useDashboardStore, useGlassSurface, type CatalogFolder, type SessionSummary } from "@seosoyoung/soul-ui";
import { ArrowLeft, Check, Play, LoaderCircle, RotateCw, ChevronRight } from "lucide-react";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { cardMutationKey, cardQuestionChoiceAnswer, cardQuestionTextAnswer } from "@seosoyoung/soul-ui/cards/card-api";
import {cardExecutionState,subscribeCardExecution} from "@seosoyoung/soul-ui/cards/card-execution";
import { CardStatusPicker, type CardStatusControl, type CardStatusHandle } from "./CardStatusPicker";
import { FolderTitleEditor } from "./FolderTitleEditor";
import { PanelHeaderLayout } from "./WorkspacePanelHeaders";
import { CardSessionHistory, type CardSessionSelection } from "./CardSessionHistory";
import { DetailTabs } from "./DetailTabs";
import { CardTimeline } from "./CardTimeline";
import { CardProgressError } from "./CardProgressError";
import { CardQuestionNotice, cardQuestionDetailView, isOpenCardQuestion } from "./CardQuestionBlock";
import { cardDetailTargetScope, cardQuestionTargetGeneration, clearCardQuestionTarget, setCardQuestionTarget, useCardQuestionTarget } from "./card-question-target";
import { CardCommentInput } from "./CardCommentInput";
import { ScrollArea } from "@seosoyoung/soul-ui/components/ui/scroll-area";
import "./v3-cards.css";
import type { CardColor } from "../../../packages/wire-schema/src/card_colors";
import type { CardComment, CardDetail } from "@seosoyoung/soul-ui/cards/card-types";
import { CardCheckItems } from "./CardCheckItems";
import { CardEvidenceStrip } from "./CardEvidenceStrip";
import { CardNotes } from "./CardNotes";
import { summarizeCardItems } from "./card-item-summary";
import { cardDependencyStatus } from "./CardActions";
import { cardDependencyStopReason } from "../../../packages/wire-schema/src/card_dependency_display";
const EMPTY_PENDING_CONFIRMATIONS:Readonly<Record<number,boolean>>={};
export { cardRequestMarkdown } from "./card-request-markdown";
export type CardDetailPaneProps={cardId:string;folders:readonly CatalogFolder[];onClose():void;onOpenSession(session:SessionSummary,selection?:CardSessionSelection):void;onOpenSessionById?(sessionId:string):void;onOpenCard?(cardId:string):void;focus?:string|null;initialSessionId?:string|null;sampleDetail?:CardDetail;sampleExecution?:CardExecutionState;onSampleChange?(update:(current:CardDetail)=>CardDetail):void;escapeRef?:Ref<CardEscapeLayer>;leadingAction?:ReactNode;trailingAction?:ReactNode;
 /** 처리를 시작할 때 부른다. 처리 뒤에 넘어갈 카드가 있을 수 있으면 넘어가는 함수를 낸다. */
 planAdvance?(cardId:string):(()=>void)|null;
 planCompleteAdvance?(cardId:string):((written:Promise<unknown>)=>void)|null};
export const CardDetailPane = memo(function CardDetailPane(props:CardDetailPaneProps) {
 const {t,i18n}=useTranslation();
 const {cardId,folders,onClose,onOpenSession,initialSessionId,sampleDetail,sampleExecution,onSampleChange}=props;
 const storedCard=useCardStore(s=>s.byId[cardId]);const storedDetail=useCardStore(s=>s.details[cardId]);const error=useCardStore(s=>s.errors[cardId]);
 const pendingConfirmations=useCardStore(s=>s.pendingItemConfirmations[cardId]??EMPTY_PENDING_CONFIRMATIONS);
 const [localSample,setLocalSample]=useState(sampleDetail);
 const sampleUpload=useLocalDialogueUpload();
 useEffect(()=>setLocalSample(sampleDetail),[sampleDetail]);
 const activeSample=onSampleChange?sampleDetail:localSample?.card.id===cardId?localSample:sampleDetail;
 const updateSample=(update:(current:CardDetail)=>CardDetail)=>{
  if(onSampleChange)onSampleChange(update);
  else setLocalSample(current=>current?update(current):current);
 };
 const detail=activeSample??storedDetail,card=activeSample?.card??storedCard;
 const catalogAssignee=useDashboardStore(s=>s.catalog?.sessionList?.find(session=>session.agentSessionId===card?.assigneeSessionId));
 const {user}=useAuth();
 const scroll=useRef<HTMLDivElement>(null);
 const followTimeline=useRef(true);
 const userScrolling=useRef(false);
 const scrollGeometry=useRef({top:0,height:0,viewport:0});
 const previousTimeline=useRef<{cardId:string;tab:string;questions:number;reports:number;comments:number}|null>(null);
 const dock=useRef<HTMLDivElement>(null);
 const surface=useRef<HTMLElement>(null);
 const webglActive=useGlassSurface(surface,{enabled:true});
 const tabId=useId();
 const [tab,setTab]=useState<"items"|"comments"|"sessions"|"notes">("comments");
 const initializedTabForCard=useRef<string|null>(null);
 const [targetItemId,setTargetItemId]=useState<number|null>(null);
 const [sentNotice,setSentNotice]=useState(false);
 const [noticeVersion,setNoticeVersion]=useState(0);
 const [unreadComments,setUnreadComments]=useState(false);
 const [focusRequest,setFocusRequest]=useState(()=>({cardId,value:0}));
 const [dockHeight,setDockHeight]=useState(0);
 const [pending,setPending]=useState(false);
 const statusPicker=useRef<CardStatusHandle>(null);
 const questionScope=cardDetailTargetScope(cardId);
 const questionTarget=useCardQuestionTarget(questionScope);
 const validTarget=questionTarget.target&&(!detail||detail.questions.some(question=>question.id===questionTarget.target!.questionId))?questionTarget.target:null;
 const observedExecution=useSyncExternalStore(subscribeCardExecution,()=>cardExecutionState(cardId),()=>undefined);
 const execution=sampleExecution??observedExecution;
 const itemSummary=summarizeCardItems(card?.items,pendingConfirmations);
 const hasCheckItems=Boolean(card?.items?.length);
 const allChecked=hasCheckItems&&itemSummary.activeCount===0&&card?.status!=='done';
 const targetItem=targetItemId===null?undefined:card?.items?.find(item=>item.id===targetItemId);
 const startable=card?.status==='todo'||card?.status==='queued'||card?.status==='on_hold';
 const actionLabel=allChecked?t("cards.complete"):execution?.phase==='pending'?t("cards.starting"):execution?(execution.phase==='delayed'?t("cards.checkAgain"):t("cards.retry")):startable?t("cards.start"):t("cards.complete");
 const sessionIds=useMemo(()=>[...new Set([...(initialSessionId?[initialSessionId]:[]),...(card?.assigneeSessionId ? [card.assigneeSessionId]:[]),...(detail?.sessions.map(session=>session.sessionId)??[])])],[card?.assigneeSessionId,detail?.sessions,initialSessionId]);
 const assignee=catalogAssignee ?? detail?.sessions.find(session=>session.sessionId===card?.assigneeSessionId);
 const nodeId=assignee?.nodeId ?? card?.nodeId;
 const agentId=assignee?.agentId ?? card?.assigneeAgentId;
 const resolvePortrait=useAgentPortraitUrlResolver();
 const portrait=resolvePortrait(agentId);
 const requestFocus=(amount=1)=>setFocusRequest(current=>current.cardId===cardId?{cardId,value:current.value+amount}:{cardId,value:amount});
 const composer=useCardComposerFold({cardId,surface,dock,escapeRef:props.escapeRef,focus:()=>requestFocus()});
 const decision=useCardDecision(cardId,card,sampleDetail?patch=>updateSample(current=>({...current,card:{...current.card,...patch}})):undefined);
 const composing=useRef(composer.open);composing.current=composer.open;
 const planAdvance=()=>props.planAdvance?.(cardId);
 const planCompletion=()=>composing.current?null:props.planCompleteAdvance?.(cardId);
 const decide=(target:"done"|"on_hold")=>{
  if(target==="done"){
   const advance=planCompletion();
   const written=decision.decide(target);
   advance?.(written);
   return;
  }
  const advance=planAdvance();
  void decision.decide(target,advance?()=>{if(!composing.current)advance();}:undefined);
 };
 const snooze=async(until:string|null)=>{
  const advance=until===null?null:planAdvance();
  if(await decision.snooze(until))advance?.();
 };
 const uploadUrl=nodeId&&card?.assigneeSessionId?`/api/attachments/sessions?nodeId=${encodeURIComponent(nodeId)}`:"";
 const upload=useFileUpload({uploadUrl,sessionId:card?.assigneeSessionId??""});
 useEffect(()=>sampleDetail?undefined:useCardStore.getState().watchCard(cardId),[cardId,sampleDetail]);
 useEffect(()=>{if(!sampleDetail)void useCardStore.getState().loadCard(cardId,t).catch(()=>undefined);},[cardId,sampleDetail,t]);
 // 되묻기·덧붙이기 대상은 이 카드 상세가 살아 있는 동안만 산다.
 useEffect(()=>()=>clearCardQuestionTarget(questionScope),[questionScope]);
 useEffect(()=>{if(questionTarget.target&&detail&&!detail.questions.some(question=>question.id===questionTarget.target!.questionId))clearCardQuestionTarget(questionScope);},[detail,questionScope,questionTarget.target]);
 useEffect(()=>{initializedTabForCard.current=null;setTargetItemId(null);setSentNotice(false);setUnreadComments(false);setFocusRequest({cardId,value:0});},[cardId]);
 useEffect(()=>{
  if(!card||initializedTabForCard.current===cardId)return;
  initializedTabForCard.current=cardId;
  setTab("comments");setTargetItemId(null);setSentNotice(false);setUnreadComments(false);
 },[cardId,card]);
 const cardAvailable=Boolean(card),questionCount=detail?.questions.length??0,reportCount=detail?.reports.length??0,commentCount=detail?.comments?.filter(comment=>comment.kind!=="note").length??0;
 useEffect(()=>{
  if(!scroll.current)return;
  const previous=previousTimeline.current;
  const entering=tab==="comments"&&(!previous||previous.cardId!==cardId||previous.tab!==tab);
  if(entering)followTimeline.current=true;
  if(tab==="comments"&&(entering||followTimeline.current&&(questionCount>previous!.questions||reportCount>previous!.reports||commentCount>previous!.comments)))scroll.current.scrollTop=scroll.current.scrollHeight;
  previousTimeline.current={cardId,tab,questions:questionCount,reports:reportCount,comments:commentCount};
 },[cardId,tab,cardAvailable,questionCount,reportCount,commentCount]);
 useLayoutEffect(()=>{
  const element=scroll.current;
  if(!element||tab!=="comments"||typeof ResizeObserver==="undefined")return;
  const follow=()=>{if(followTimeline.current)element.scrollTop=element.scrollHeight;};
  const observer=new ResizeObserver(follow);
  observer.observe(element);
  if(element.firstElementChild)observer.observe(element.firstElementChild);
  follow();
  return()=>observer.disconnect();
 },[cardId,tab,cardAvailable]);
 useLayoutEffect(()=>{
  if(tab==="comments"&&followTimeline.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;
 },[tab,dockHeight,noticeVersion]);
 useEffect(()=>{
  if(!sentNotice)return;
  const timer=window.setTimeout(()=>setSentNotice(false),6000);
  return ()=>window.clearTimeout(timer);
 },[sentNotice,noticeVersion]);
 useLayoutEffect(()=>{
  const element=dock.current;
  if(!element||typeof ResizeObserver==="undefined")return;
  const observer=new ResizeObserver(()=>setDockHeight(element.getBoundingClientRect().height));
  observer.observe(element);setDockHeight(element.getBoundingClientRect().height);
  return ()=>observer.disconnect();
 },[cardId,cardAvailable,targetItemId,sentNotice]);
 const stopFollowingOnToggle=(target:EventTarget)=>{
  if(target instanceof Element&&target.closest("a,button,input,iframe,[aria-expanded]")?.hasAttribute("aria-expanded"))followTimeline.current=false;
 };
 const followSent=()=>{
  if(tab!=="comments")return;
  followTimeline.current=true;userScrolling.current=false;
  if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;
 };
 const openQuestions=detail?.questions.filter(isOpenCardQuestion)??[],openQuestion=openQuestions[0];
 const planAnswerAdvance=(questionId:string)=>openQuestions.some(question=>question.id!==questionId)?null:planAdvance();
 const answer=async(questionId:string,text:string)=>{
  const generation=cardQuestionTargetGeneration(questionScope),advance=planAnswerAdvance(questionId);
  decision.clear();setPending(true);
  try {await useCardStore.getState().mutate(cardId,`/questions/${encodeURIComponent(questionId)}/answer`,cardQuestionChoiceAnswer(text),"POST",t);if(text!=="했어"&&cardQuestionTargetGeneration(questionScope)===generation)setCardQuestionTarget(questionScope,{kind:"append",questionId,label:text});advance?.();} // i18n-ignore: 부탁을 마쳤음을 나타내는 응답 값.
  catch {decision.report(t("cards.answerFailed"));} finally {setPending(false);}
 };
 const submitRef=useRef<(comment:string)=>Promise<boolean>>(async()=>false);
 const submit=useCallback((comment:string)=>submitRef.current(comment),[]);
 submitRef.current=async(comment:string)=>{
  if(!comment.trim()||pending)return false;
  const itemId=targetItemId;
  const qTarget=validTarget;
  if(sampleDetail){
   const saved:CardComment={id:crypto.randomUUID(),cardId,authorKind:"user",authorId:"sample",sessionId:null,kind:"comment",...(itemId===null?{}:{itemId}),body:comment.trim(),createdAt:new Date().toISOString()};
   updateSample(current=>({...current,card:{...current.card,items:itemId===null?current.card.items:current.card.items?.map(item=>item.id===itemId?{...item,state:"doing",confirmed:null,fixOpen:item.fixOpen+1,display:"fix"}:item)},
    comments:[...(current.comments??[]),saved]}));
   followSent();setTargetItemId(null);composer.fold(cardId);setSentNotice(true);setNoticeVersion(value=>value+1);if(tab!=="comments")setUnreadComments(true);return true;
  }
  setPending(true);
  const advance=itemId===null&&!qTarget&&openQuestion?planAnswerAdvance(openQuestion.id):null;
  try {
   if(itemId===null&&qTarget)await useCardStore.getState().addComment(cardId,comment.trim(),cardMutationKey(),undefined,qTarget.questionId,t);
   else if(itemId===null&&openQuestion)await useCardStore.getState().mutate(cardId,`/questions/${encodeURIComponent(openQuestion.id)}/answer`,cardQuestionTextAnswer(comment.trim()),"POST",t);
   else await useCardStore.getState().addComment(cardId,comment.trim(),cardMutationKey(),itemId??undefined,undefined,t);
   decision.clear();followSent();setTargetItemId(null);composer.fold(cardId);clearCardQuestionTarget(questionScope);setSentNotice(true);setNoticeVersion(value=>value+1);if(tab!=="comments")setUnreadComments(true);
   advance?.();
   return true;
  } catch {return false;} finally {setPending(false);}
 };
  const focusRequestForCard=focusRequest.cardId===cardId?focusRequest.value:0;
 const chooseTargetItem=(itemId:number)=>{
  setTargetItemId(itemId);setSentNotice(false);composer.unfold();requestFocus();
 };
 const clearQuestionTarget=()=>{
  composer.unfold();requestFocus(questionTarget.focus+1);clearCardQuestionTarget(questionScope);
 };
 const changeTab=(next:"items"|"comments"|"sessions"|"notes")=>{
  setTab(next);
  if(next==="comments")setUnreadComments(false);
 };
 const confirmItem=async(itemId:number,confirmed:boolean)=>{
  if(sampleDetail){
   updateSample(current=>({...current,card:{...current.card,items:current.card.items?.map(item=>item.id===itemId
    ?confirmed?{...item,state:"done",confirmed:{at:new Date().toISOString(),rev:item.rev},display:"confirmed"}
     :{...item,state:"doing",confirmed:null,display:"changed",reopened:t("cards.sampleUnconfirmed")}:item)}}));
   return;
  }
  await useCardStore.getState().confirmItem(cardId,itemId,confirmed,t);
 };
 if(!card)return error ? <div className="v3-detail-section v3-card-detail-error" role="alert">{error}<Button variant="outline" onClick={()=>void useCardStore.getState().loadCard(cardId,t).catch(()=>undefined)}>{t("cards.retry")}</Button></div>
  : <div className="v3-detail-pane v3-card-detail border border-glass-border glass-strong glass-chrome lg-rim"><FrameLoading label={t("cards.loadingCards")}/></div>;
 const decideQuestion=openQuestion?{
  view:cardQuestionDetailView(openQuestion,detail?.comments??[],card.title),
  onChoose:(text:string)=>void answer(openQuestion.id,text),
  onAskBack:()=>{setTargetItemId(null);composer.unfold("[data-card-ask-back]");setCardQuestionTarget(questionScope,{kind:"ask",questionId:openQuestion.id},true);},
  onAnswerFreely:()=>{setTargetItemId(null);composer.unfold("[data-card-answer-freely]");setCardQuestionTarget(questionScope,null,true);},
 }:null;
 const changeStatus=async(...[latest,status,reason]:Parameters<CardStatusControl["change"]>)=>{if(sampleDetail)updateSample(current=>({...current,card:{...current.card,...latest,status,...(status==="running"?{assigneeKind:"session",assigneeSessionId:current.sessions[0]?.sessionId??"sample-session"}: {})}}));else if(status==="running")await useCardStore.getState().execute(cardId,latest.version,t,resolveLanguage(i18n.resolvedLanguage,[i18n.language]));else await useCardStore.getState().mutate(cardId,"/status",{status,...(reason?{reason}:{})},"POST",t);};
 const statusControl:CardStatusControl={pending,
  assignment:sampleDetail?dialoguesAssignment:undefined,folders,
  saveSettings:sampleDetail?async(value)=>{const saved={...card,folderId:value.folderId,nodeId:value.nodeId,assigneeAgentId:value.agentId,modelPreset:value.modelPreset,version:card.version+1};updateSample(current=>({...current,card:saved}));return saved;}:undefined,
  load:()=>sampleDetail ? Promise.resolve(activeSample!) : useCardStore.getState().loadCard(cardId,t),
  change:async(latest,status,reason)=>{
   const advance=status==="done"?planCompletion():null;
   const written=changeStatus(latest,status,reason);
   advance?.(written);
   await written;
  },
  changeColor:async(latest,color:CardColor)=>{if(sampleDetail)updateSample(current=>({...current,card:{...current.card,color,version:latest.version+1}}));else await useCardStore.getState().mutate(cardId,"",{color},"PATCH",t);},
 };
 const dockStyle={"--v3-card-dock-height":`${dockHeight}px`} as CSSProperties;
 const tabLabel=(short:string, full:string)=>{
  const accessibleLabel=accessibleShortLabel(t,short,full);
  return accessibleLabel?<><span aria-hidden="true">{short}</span><span className="sr-only">{accessibleLabel}</span></>:short;
 };
 const tabs=[
  ["comments",<span className="v3-card-tab-label">{t("cards.commentTab")}{unreadComments?<span className="v3-card-tab-dot" aria-label={t("cards.newComment")}/>:null}</span>],
  ["items",<span className="v3-card-tab-label">{tabLabel(t("cards.checkItemsTab"),t("cards.checkItems"))}{itemSummary.toReviewCount>0?<span className="v3-card-tab-count">{itemSummary.toReviewCount}</span>:null}</span>],
  ["sessions",<span className="v3-card-tab-label">{tabLabel(t("cards.sessionTab"),t("cards.session"))}{detail?.sessions.length?<span className="v3-card-tab-total">{detail.sessions.length}</span>:null}</span>],
  ["notes",<span className="v3-card-tab-label">{t("cards.notes")}{detail?.notes?.length?<span className="v3-card-tab-total">{detail.notes.length}</span>:null}</span>],
 ] as const;
 const dependencyList=card.dependsOn?.length?<div className="v3-card-dependency-list">{card.dependsOn.map(dep=><Button key={dep.id} variant="outline" className="v3-card-dependency-row" data-stopped={cardDependencyStopReason(dep)!==null||undefined} onClick={()=>props.onOpenCard?.(dep.id)}>
    <span className="v3-card-dependency-number">{dep.number==null?"":`#${dep.number}`}</span><span className="v3-card-dependency-title">{dep.title}</span><StatusChip tone={cardDependencyStatus(dep,t).tone} label={cardDependencyStatus(dep,t).label}/><ChevronRight className="h-4 w-4" aria-hidden="true"/>
   </Button>)}</div>:null;
 return <article ref={surface} className="v3-detail-pane v3-card-detail border border-glass-border glass-strong glass-chrome lg-rim" data-liquid-glass-webgl={webglActive?"true":undefined} data-testid="card-detail">
  <header className="v3-panel-header v3-panel-head v3-panel-head--card v3-folder-header v3-workspace-toolbar v3-detail-gutter">
   <PanelHeaderLayout leading={<>{props.leadingAction}<DashboardIconCap data-card-close label={t("cards.closeCard")} onClick={onClose}><ArrowLeft className="h-4 w-4"/></DashboardIconCap></>}
    chips={<CardStatusPicker key={card.id} sampleExecution={sampleExecution} ref={statusPicker} card={card} onOpen={()=>{}} control={statusControl}/>}
    title={<FolderTitleEditor variant="card" title={card.title} headingLevel={1} onRename={async title=>{if(sampleDetail)updateSample(current=>({...current,card:{...current.card,title}}));else await useCardStore.getState().mutate(cardId,"",{title},"PATCH",t);}}/>}
    actions={<><div className="v3-folder-header-actions" data-complete-emphasis={allChecked||undefined}>
    <CardStatusPicker key={card.id} trigger="more" triggerSize="default" card={card} onOpen={()=>{}} control={statusControl} sampleExecution={sampleExecution}/>
    <DashboardIconCap label={actionLabel} disabled={pending||decision.busy||execution?.phase==='pending'||card.status==='done'&&!execution} onClick={()=>{if(!allChecked&&(execution||startable))statusPicker.current?.request('running');else decide('done');}}>{execution?.phase==='pending'?<LoaderCircle className="h-4 w-4 animate-spin"/>:allChecked?<Check className="h-4 w-4"/>:execution?<RotateCw className="h-4 w-4"/>:startable?<Play className="h-4 w-4"/>:<Check className="h-4 w-4"/>}</DashboardIconCap>
   </div>
   {props.trailingAction}</>}/>
  </header>
  {!card.assigneeSessionId?<div className="v3-detail-gutter v3-task-detail-content v3-card-context">
   <section className="v3-detail-section"><CardExecutionSettings assignment={sampleDetail?dialoguesAssignment:undefined} card={card} folders={folders} onSave={sampleDetail?async(value)=>{const saved={...card,folderId:value.folderId,nodeId:value.nodeId,assigneeAgentId:value.agentId,modelPreset:value.modelPreset,version:card.version+1};updateSample(current=>({...current,card:saved}));return saved;}:undefined}/></section>
  </div>:null}
  {card.dependsOn?.length?<div className="v3-detail-gutter v3-task-detail-content v3-card-dependencies"><section className="v3-detail-section">
   <div className="v3-detail-section-head"><h3>{t("cards.dependencies")}</h3><span>{card.dependsOn.filter(dep=>dep.met).length}/{card.dependsOn.length}</span></div>
   {card.dependsOn.length>3?<ScrollArea className="v3-card-dependency-scroll" viewportClassName="v3-card-dependency-viewport">{dependencyList}</ScrollArea>:dependencyList}</section></div>:null}
  <div className="v3-detail-gutter v3-card-tabs"><DetailTabs id={tabId} label={t("cards.viewCard")} panelId={`${tabId}-panel`} variant="card" tabs={tabs} value={tab} onChange={changeTab}/></div>
  {execution && execution.phase!=="pending"?<p role={execution.phase==="error"?"alert":"status"} className="v3-card-error" data-v3-selectable-content="true">{execution.message}</p>:null}
  {error?<div role="alert" className="v3-card-error v3-card-detail-error" data-v3-selectable-content="true">{error}{!detail?<Button variant="outline" onClick={()=>void useCardStore.getState().loadCard(cardId,t).catch(()=>undefined)}>{t("cards.retry")}</Button>:null}</div>:null}
  <div className="v3-detail-scroll v3-card-panel-scroll v3-detail-gutter" data-card-active-tab={tab} ref={scroll} style={dockStyle} role="tabpanel" id={`${tabId}-panel`} aria-labelledby={`${tabId}-${tab}`} onScroll={event=>{
   if(tab!=="comments")return;
   const el=event.currentTarget,previous=scrollGeometry.current;
   if(el.scrollHeight-el.clientHeight-el.scrollTop<=1){followTimeline.current=true;userScrolling.current=false;}
   else if(userScrolling.current&&el.scrollHeight===previous.height&&el.clientHeight===previous.viewport&&el.scrollTop<previous.top-1)followTimeline.current=false;
   scrollGeometry.current={top:el.scrollTop,height:el.scrollHeight,viewport:el.clientHeight};
  }} onWheel={event=>{userScrolling.current=true;if(event.deltaY<0)followTimeline.current=false;}}
   onTouchStart={()=>{userScrolling.current=true;}} onPointerDown={event=>{if(event.target===event.currentTarget)userScrolling.current=true;}}
   onClickCapture={event=>stopFollowingOnToggle(event.target)}
   onKeyDown={event=>{if(["ArrowUp","PageUp","Home"].includes(event.key)){userScrolling.current=true;followTimeline.current=false;}else if(event.key==="Enter"||event.key===" ")stopFollowingOnToggle(event.target);}}>
   <div className="v3-task-detail-content">
    <section className="v3-detail-section" data-card-tab-panel="items" hidden={tab!=="items"}>
     <CardCheckItems key={cardId} items={card.items} pendingConfirmations={pendingConfirmations} onConfirmChange={confirmItem} onTargetItem={chooseTargetItem}/>
    </section>
    <section className="v3-detail-section" data-card-tab-panel="comments" hidden={tab!=="comments"}>
     {detail?.progressLoading?<FrameLoading label={t("cards.loadingCards")}/>:<CardTimeline key={cardId} card={card} detail={detail} portraitUrl={portrait} userPortraitUrl={user?.picture??""} onOpenSessionById={props.onOpenSessionById} detailQuestions/>}
    </section>
    <section className="v3-detail-section v3-card-session-history" data-card-section="sessions" data-card-tab-panel="sessions" hidden={tab!=="sessions"}>
     <CardSessionHistory key={`${cardId}:${initialSessionId??""}`} sessionIds={sessionIds} linkedSessions={detail?.sessions} assigneeSessionId={card.assigneeKind==="session"?card.assigneeSessionId:null} initialSessionId={initialSessionId} onOpenSession={onOpenSession}/>
    </section>
    <section className="v3-detail-section v3-description-content" data-card-tab-panel="notes" hidden={tab!=="notes"}>
     <LinkSessionProvider sessionId={card.assigneeSessionId}><CardNotes key={cardId} brief={card.brief??""} notes={detail?.notes??[]} sessions={detail?.sessions??[]} portraitUrl={portrait} userPortraitUrl={user?.picture??""}/></LinkSessionProvider>
    </section>
   </div>
  </div>
  <div className="v3-card-composer-slot" ref={dock}>
   {tab==="comments"&&detail?.progressError?<CardProgressError onRetry={()=>void useCardStore.getState().loadCard(cardId,t).catch(()=>undefined)}/>:null}
   {targetItemId!==null?<div className="v3-card-target-notice" role="status"><span>{t("cards.itemTarget", {number:targetItemId,title:targetItem?.title??t("cards.item")})}</span><button type="button" aria-label={t("cards.clearCommentTarget")} onClick={()=>{setTargetItemId(null);composer.unfold();requestFocus();}}>{t("cards.clear")}</button></div>:null}
   {targetItemId===null&&validTarget?<CardQuestionNotice label={validTarget.kind==="ask"?t("cards.askBack"):t("cards.appendTo", {answer:validTarget.label})} onClear={clearQuestionTarget}/>:null}
   {composer.open&&targetItemId===null&&!validTarget&&openQuestions.length>1&&openQuestion?<CardQuestionNotice label={t("cards.answerTarget", {title:openQuestion.title?.trim()||openQuestion.text})}/>:null}
   {sentNotice?<div className="v3-card-sent-notice" role="status">{t("cards.sent")} <button type="button" onClick={()=>{followSent();changeTab("comments");}}>{t("cards.viewInComments")}</button></div>:null}
   {tab==="comments"?<CardEvidenceStrip key={`evidence:${cardId}`} items={card.items} pendingConfirmations={pendingConfirmations}/>:null}
   {!composer.open||decision.recent||decision.failure?<CardDecideBar mode={cardDecideMode(card,detail?.sessions)} question={decideQuestion} snooze={{until:card.snoozedUntil,menuOpen:composer.menuOpen,onMenuOpenChange:composer.setMenuOpen,onChange:until=>void snooze(until)}} composing={composer.open} busy={pending||decision.busy} recent={decision.recent} error={decision.failure}
    onComplete={()=>decide("done")} onHold={()=>decide("on_hold")} onUndo={()=>void decision.undo()} onInstruct={()=>{composer.unfold();requestFocus();}}/>:null}
   {composer.open?<CardCommentInput uploadController={sampleDetail?sampleUpload:uploadUrl?upload:undefined} key={cardId} cardId={cardId} nodeId={nodeId} sessionId={card.assigneeSessionId} pending={pending} focusRequest={focusRequestForCard+questionTarget.focus} onSend={submit}
    kind={targetItemId===null&&(validTarget||openQuestion)?"answer":"comment"} placeholder={targetItemId!==null?t("cards.comment"):validTarget?.kind==="ask"?t("cards.followUpPlaceholder"):validTarget?.kind==="append"?t("cards.appendPlaceholder"):openQuestion?t("cards.answerPlaceholder"):t("cards.comment")}
    inputLabel={targetItemId===null&&!validTarget&&openQuestion?accessibleShortLabel(t,t("cards.answerPlaceholder"),t("cards.answerFreely")):undefined}/>:null}
  </div>
 </article>;
});
