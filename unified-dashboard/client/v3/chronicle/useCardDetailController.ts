import { useTranslation } from "react-i18next";
import { resolveLanguage } from "@soulstream/i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useFileUpload } from "@seosoyoung/soul-ui/hooks/useFileUpload";
import { useCardComposerFold, useCardDecision } from "../CardDecideState";
import { useAuth, useAgentPortraitUrlResolver, useDashboardStore, useGlassSurface } from "@seosoyoung/soul-ui";
import { selectCardNowHistory, useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { detachCardAgents, cardMutationKey, cardQuestionChoiceAnswer, cardQuestionTextAnswer } from "@seosoyoung/soul-ui/cards/card-api";
import { cardExecutionState, subscribeCardExecution } from "@seosoyoung/soul-ui/cards/card-execution";
import type { CardStatusControl, CardStatusHandle } from "../CardStatusPicker";
import { cardQuestionDetailView } from "../CardQuestionBlock";
import { cardCommentDraftKey } from "../CardCommentInput";
import { openQuestionsInOrder } from "./question/question-view";
import { collectItemReports } from "./stream/item-report-model";
import { cardDetailTargetScope, cardQuestionTargetGeneration, clearCardQuestionTarget, setCardQuestionTarget, useCardQuestionTarget } from "../card-question-target";
import type { CardColor } from "../../../../packages/wire-schema/src/card_colors";
import type { CardComment, CardDetail } from "@seosoyoung/soul-ui/cards/card-types";
import { summarizeCardItems } from "../card-item-summary";
import { dialoguesAssignment } from "../dialogues-api";
import { useLocalDialogueUpload } from "../use-local-dialogue-upload";
import { useCardCatalogSessions, useCardSessionPages, projectCardSessionHistory } from "../useCardSessionPages";
import type { CardDetailPaneProps } from "../CardDetailPane";

const FOLLOW_DISTANCE = 40;
const EMPTY_PENDING_CONFIRMATIONS:Readonly<Record<number,boolean>>={};
export function useCardDetailController(props:CardDetailPaneProps){
 const {t,i18n}=useTranslation();
 const {cardId,folders,onOpenSession,initialSessionId,sampleDetail,sampleExecution,onSampleChange}=props;
 const storedCard=useCardStore(s=>s.byId[cardId]);const storedDetail=useCardStore(s=>s.details[cardId]);const error=useCardStore(s=>s.errors[cardId]);
 const olderNowHistory=useCardStore(s=>s.olderNowHistory[cardId]);
 const storedNowHistory=useCardStore(s=>selectCardNowHistory(s,cardId));
 const pendingConfirmations=useCardStore(s=>s.pendingItemConfirmations[cardId]??EMPTY_PENDING_CONFIRMATIONS);
 const drafts=useDashboardStore(s=>s.drafts);
 const [localSample,setLocalSample]=useState(sampleDetail);
 const sampleUpload=useLocalDialogueUpload();
 useEffect(()=>setLocalSample(sampleDetail),[sampleDetail]);
 const activeSample=onSampleChange?sampleDetail:localSample?.card.id===cardId?localSample:sampleDetail;
 const updateSample=(update:(current:CardDetail)=>CardDetail)=>{
  if(onSampleChange)onSampleChange(update);
  else setLocalSample(current=>current?update(current):current);
 };
 const detail=activeSample??(storedDetail&&storedNowHistory!==storedDetail.nowHistory?{...storedDetail,nowHistory:storedNowHistory}:storedDetail),card=activeSample?.card??storedCard;
 const catalogAssignee=useDashboardStore(s=>s.catalog?.sessionList?.find(session=>session.agentSessionId===card?.assigneeSessionId));
 const {user}=useAuth();
 const scroll=useRef<HTMLDivElement>(null);
 const followTimeline=useRef(true);
 const scrollGeometry=useRef({height:0,viewport:0});
 const previousTimeline=useRef<{cardId:string;questions:number;reports:number;comments:number}|null>(null);
 const dock=useRef<HTMLDivElement>(null);
 const surface=useRef<HTMLElement>(null);
 const webglActive=useGlassSurface(surface,{enabled:true});
 const [targetItemId,setTargetItemId]=useState<number|null>(null);
 const [selectedQuestionId,setSelectedQuestionId]=useState<string|null>(null);
 const [jumpRequest,setJumpRequest]=useState<{id:string;token:number}|null>(null);
 const [newReports,setNewReports]=useState(0);
 const [sessionsOpen,setSessionsOpen]=useState(false);
 const [revealItemRequest,setRevealItemRequest]=useState<{id:number;token:number}|null>(null);
 const [sentNotice,setSentNotice]=useState(false);
 const [noticeVersion,setNoticeVersion]=useState(0);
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
 const sessionIds=useMemo(()=>[...new Set([...(initialSessionId?[initialSessionId]:[]),...(card?.assigneeSessionId ? [card.assigneeSessionId]:[]),...(detail?.sessions.map(session=>session.sessionId)??[]),...(detail?.descendantSessions?.map(session=>session.sessionId)??[])])],[card?.assigneeSessionId,detail?.sessions,detail?.descendantSessions,initialSessionId]);
 const linkedSessions=useMemo(()=>[...(detail?.sessions??[]),...(detail?.descendantSessions??[])],[detail?.sessions,detail?.descendantSessions]);
 const catalogSessions=useCardCatalogSessions(sessionIds);
 const targeted=useCardSessionPages(sessionIds,linkedSessions);
 const initialChosen=useRef<{cardId:string;sessionId:string}|null>(null);
 useEffect(()=>{initialChosen.current=null;},[cardId]);
 useEffect(()=>{
  if(!initialSessionId||(initialChosen.current?.cardId===cardId&&initialChosen.current.sessionId===initialSessionId))return;
  const resolved=projectCardSessionHistory(sessionIds,linkedSessions,catalogSessions,targeted);
  const session=resolved.sessions.find(value=>value.agentSessionId===initialSessionId);
  if(session){initialChosen.current={cardId,sessionId:initialSessionId};onOpenSession(session,{source:"automatic"});}
 },[cardId,initialSessionId,sessionIds,linkedSessions,catalogSessions,targeted.sessions,targeted.loading,targeted.hasMore,onOpenSession]);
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
 useEffect(()=>()=>clearCardQuestionTarget(questionScope),[questionScope]);
 useEffect(()=>{if(questionTarget.target&&detail&&!detail.questions.some(question=>question.id===questionTarget.target!.questionId))clearCardQuestionTarget(questionScope);},[detail,questionScope,questionTarget.target]);
 useEffect(()=>{setTargetItemId(null);setSelectedQuestionId(null);setJumpRequest(null);setSentNotice(false);setNewReports(0);setSessionsOpen(false);setRevealItemRequest(null);setFocusRequest({cardId,value:0});},[cardId]);
 const cardAvailable=Boolean(card),questionCount=detail?.questions.length??0,reportCount=detail?.reports.length??0,commentCount=detail?.comments?.filter(comment=>comment.kind!=="note").length??0;
 const agentCommentCount=detail?.comments?.filter(comment=>comment.kind!=="note"&&comment.authorKind==="agent").length??0;
 const itemReportCount=collectItemReports(card?.items).length;
 const reportCounters=useRef<{cardId:string;reports:number;comments:number;items:number}|null>(null);
 useEffect(()=>{
  if(!scroll.current)return;
  const previous=previousTimeline.current;
  const entering=!previous||previous.cardId!==cardId;
  if(entering)followTimeline.current=true;
  if(entering||followTimeline.current&&(questionCount>previous!.questions||reportCount>previous!.reports||commentCount>previous!.comments))scroll.current.scrollTop=scroll.current.scrollHeight;
  previousTimeline.current={cardId,questions:questionCount,reports:reportCount,comments:commentCount};
 },[cardId,cardAvailable,questionCount,reportCount,commentCount]);
 useEffect(()=>{
  const previous=reportCounters.current;
  reportCounters.current={cardId,reports:reportCount,comments:agentCommentCount,items:itemReportCount};
  if(!previous||previous.cardId!==cardId||followTimeline.current)return;
  const added=Math.max(0,reportCount-previous.reports)+Math.max(0,agentCommentCount-previous.comments)+Math.max(0,itemReportCount-previous.items);
  if(added>0)setNewReports(current=>current+added);
 },[cardId,reportCount,agentCommentCount,itemReportCount]);
 useLayoutEffect(()=>{
  const element=scroll.current;
  if(!element||typeof ResizeObserver==="undefined")return;
  const follow=()=>{if(followTimeline.current)element.scrollTop=element.scrollHeight;};
  const observer=new ResizeObserver(follow);
  observer.observe(element);
  if(element.firstElementChild)observer.observe(element.firstElementChild);
  follow();
  return()=>observer.disconnect();
 },[cardId,cardAvailable]);
 useLayoutEffect(()=>{
  if(followTimeline.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;
 },[dockHeight,noticeVersion]);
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
 const trackScroll=(element:HTMLElement)=>{
  const {scrollTop:top,scrollHeight:height,clientHeight:viewport}=element;
  const previous=scrollGeometry.current;
  if(height-viewport-top<=1){followTimeline.current=true;setNewReports(current=>current===0?current:0);}
  else if(previous.height===height&&previous.viewport===viewport&&height-viewport-top>FOLLOW_DISTANCE)followTimeline.current=false;
  scrollGeometry.current={height,viewport};
 };
 const stopFollowingOnInteraction=(target:EventTarget)=>{
  const element=scroll.current;
  if(!element)return;
  if(element.scrollHeight-element.clientHeight-element.scrollTop>FOLLOW_DISTANCE||
    target instanceof Element&&target.closest("a,button,input,iframe,[aria-expanded]")?.hasAttribute("aria-expanded"))followTimeline.current=false;
 };
 const stopFollowing=useCallback(()=>{
  followTimeline.current=false;
 },[]);
 const followSent=()=>{
  followTimeline.current=true;
  setNewReports(0);
  if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;
 };
 const jumpToStart=()=>{
  followTimeline.current=false;
  if(scroll.current)scroll.current.scrollTop=0;
 };
 const jumpToNow=(expandSessions:boolean)=>{
  followTimeline.current=false;
  if(expandSessions)setSessionsOpen(true);
  const element=scroll.current;
  const target=element?.querySelector<HTMLElement>('[data-testid="chronicle-now"]');
  if(!element||!target)return;
  element.scrollTop=Math.max(0,element.scrollTop+target.getBoundingClientRect().top-element.getBoundingClientRect().top);
 };
 const followLatest=followSent;
 const revealItem=useCallback((itemId:number)=>setRevealItemRequest(current=>({id:itemId,token:(current?.token??0)+1})),[]);
 const openQuestions=useMemo(()=>openQuestionsInOrder(detail?.questions),[detail?.questions]);
 const openQuestion=openQuestions.find(question=>question.id===selectedQuestionId)??openQuestions[0];
 useEffect(()=>{
  if(!openQuestion){if(selectedQuestionId!==null)setSelectedQuestionId(null);return;}
  if(openQuestion.id!==selectedQuestionId)setSelectedQuestionId(openQuestion.id);
 },[openQuestion,selectedQuestionId]);
 const planAnswerAdvance=(questionId:string)=>openQuestions.some(question=>question.id!==questionId)?null:planAdvance();
 const advanceAfterAnswer=async(advance:(()=>void)|null|undefined)=>{
  if(!advance)return;
  const refreshed=await useCardStore.getState().loadCard(cardId,t).catch(()=>null);
  if(refreshed && openQuestionsInOrder(refreshed.questions).length===0)advance();
 };
 const answer=async(questionId:string,text:string)=>{
  const generation=cardQuestionTargetGeneration(questionScope),advance=planAnswerAdvance(questionId);
  decision.clear();setPending(true);
  try {await useCardStore.getState().mutate(cardId,`/questions/${encodeURIComponent(questionId)}/answer`,cardQuestionChoiceAnswer(text),"POST",t);if(text!=="했어"&&cardQuestionTargetGeneration(questionScope)===generation)setCardQuestionTarget(questionScope,{kind:"append",questionId,label:text});await advanceAfterAnswer(advance);} // i18n-ignore: 부탁을 마쳤음을 나타내는 응답 값.
  catch {setSelectedQuestionId(questionId);decision.report(t("cards.answerFailed"));} finally {setPending(false);}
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
   followSent();setTargetItemId(null);composer.fold(cardId);setSentNotice(true);setNoticeVersion(value=>value+1);return true;
  }
  setPending(true);
  const advance=itemId===null&&!qTarget&&openQuestion?planAnswerAdvance(openQuestion.id):null;
  try {
   if(itemId===null&&qTarget)await useCardStore.getState().addComment(cardId,comment.trim(),cardMutationKey(),undefined,qTarget.questionId,t);
   else if(itemId===null&&openQuestion)await useCardStore.getState().mutate(cardId,`/questions/${encodeURIComponent(openQuestion.id)}/answer`,cardQuestionTextAnswer(comment.trim()),"POST",t);
   else await useCardStore.getState().addComment(cardId,comment.trim(),cardMutationKey(),itemId??undefined,undefined,t);
   decision.clear();followSent();setTargetItemId(null);composer.fold(cardId);clearCardQuestionTarget(questionScope);setSentNotice(true);setNoticeVersion(value=>value+1);
   await advanceAfterAnswer(advance);
   return true;
  } catch {
   if(itemId===null&&!qTarget&&openQuestion){setSelectedQuestionId(openQuestion.id);decision.report(t("cards.answerFailed"));}
   return false;
  } finally {setPending(false);}
 };
  const focusRequestForCard=focusRequest.cardId===cardId?focusRequest.value:0;
 const chooseTargetItem=(itemId:number)=>{
  setTargetItemId(itemId);setSentNotice(false);composer.unfold(`[data-item-id="${itemId}"] .v3-card-check-item-target`);requestFocus();
 };
 const clearQuestionTarget=()=>{
  composer.unfold();requestFocus(questionTarget.focus+1);clearCardQuestionTarget(questionScope);
 };
 const selectQuestion=(questionId:string)=>{
  setTargetItemId(null);setSentNotice(false);setSelectedQuestionId(questionId);clearCardQuestionTarget(questionScope);
 };
 const appendQuestionRef=useRef<(questionId:string)=>void>(()=>{});
 appendQuestionRef.current=(questionId:string)=>{
  const target=detail?.questions.find(question=>question.id===questionId);
  if(!target)return;
  setTargetItemId(null);setSentNotice(false);
  composer.unfold(`[data-question-card="${questionId}"] [data-card-question-append]`);
  setCardQuestionTarget(questionScope,{kind:"append",questionId,label:target.answer??""},true);
 };
 const appendQuestion=useCallback((questionId:string)=>appendQuestionRef.current(questionId),[]);
 const jumpToQuestion=(questionId:string)=>{
  setSelectedQuestionId(questionId);
  followTimeline.current=false;
  setJumpRequest(current=>({id:questionId,token:(current?.token??0)+1}));
 };
 const focusedQuestion=props.focus && detail?.questions.some(q=>q.id===props.focus)?props.focus:null;
 useEffect(()=>{
  if(focusedQuestion)jumpToQuestion(focusedQuestion);
 },[cardId,focusedQuestion]);
 const hasQuestionDraft=useCallback((questionId:string)=>Boolean(drafts[cardCommentDraftKey(cardId,questionId)]),[drafts,cardId]);
 const openQuestionEntries=useMemo(()=>openQuestions.map(question=>({id:question.id,title:question.title?.trim()||question.text,kind:question.kind==="request"?"request" as const:"choice" as const})),[openQuestions]);
 const confirmItem=async(itemId:number,confirmed:boolean)=>{
  if(sampleDetail){
   updateSample(current=>({...current,card:{...current.card,items:current.card.items?.map(item=>item.id===itemId
    ?confirmed?{...item,state:"done",confirmed:{at:new Date().toISOString(),rev:item.rev},display:"confirmed"}
     :{...item,state:"doing",confirmed:null,display:"changed",reopened:t("cards.sampleUnconfirmed")}:item)}}));
   return;
  }
  await useCardStore.getState().confirmItem(cardId,itemId,confirmed,t);
 };
 const streamTotal=detail?.nowHistoryTotal??null;
 const streamCursor=olderNowHistory?.nextCursor??detail?.nowHistoryCursor??null;
 const streamStatus=olderNowHistory?.status==="loading"?"loading" as const:olderNowHistory?.status==="error"?"error" as const:"idle" as const;
 const loadOlderHistory=useCallback(()=>{
  stopFollowing();
  void useCardStore.getState().loadOlderNowHistory(cardId,t);
 },[cardId,t,stopFollowing]);
 const olderHistory=useMemo(()=>activeSample||streamTotal==null?undefined:{total:streamTotal,cursor:streamCursor,status:streamStatus,onLoad:loadOlderHistory},[activeSample,streamTotal,streamCursor,streamStatus,loadOlderHistory]);
 if(!card)return {ready:false as const,error,t,cardId};
 const decideQuestion=openQuestion?{
  view:cardQuestionDetailView(openQuestion,detail?.comments??[],card.title,Boolean(card.assigneeSessionId ?? openQuestion.sessionId)),
  onChoose:(text:string)=>void answer(openQuestion.id,text),
  onAskBack:()=>{setTargetItemId(null);composer.unfold("[data-card-ask-back]");setCardQuestionTarget(questionScope,{kind:"ask",questionId:openQuestion.id},true);},
  onAnswerFreely:()=>{setTargetItemId(null);composer.unfold("[data-card-answer-freely]");setCardQuestionTarget(questionScope,null,true);},
 }:null;
 const changeStatus=async(...[latest,status,reason]:Parameters<CardStatusControl["change"]>)=>{if(sampleDetail)updateSample(current=>({...current,card:{...current.card,...latest,status,...(status==="running"?{assigneeKind:"session",assigneeSessionId:current.sessions[0]?.sessionId??"sample-session"}: {})}}));else if(status==="running")await useCardStore.getState().execute(cardId,latest.version,t,resolveLanguage(i18n.resolvedLanguage,[i18n.language]));else await useCardStore.getState().mutate(cardId,"/status",{status,...(reason?{reason}:{})},"POST",t);};
 const statusControl:CardStatusControl={pending,
  detach:sampleDetail?async()=>{
   await new Promise(resolve=>setTimeout(resolve,600));
   if(props.sampleDetachRefused)throw Object.assign(new Error("Refused"),{status:403});
   const pending=activeSample?.detachAgents?.attached ? ["sample-session"] : [];
   updateSample(current=>({...current,card:{...current.card,assigneeSessionId:null,assigneeAgentId:null,assigneeKind:null,status:"todo",version:current.card.version+1},
     detachAgents:{attached:0,toStop:0,stopUnconfirmed:pending.length},detachedSessions:[...(current.detachedSessions??[]),...current.sessions],sessions:[]}));
   return {card:{version:card.version+1},stopUnconfirmed:pending};
  }:async()=>{
   const result=await detachCardAgents(cardId);
   useCardStore.getState().putCards([result.card]);
   useCardStore.getState().markLocalChange(cardId);
   return result;
  },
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

 return {ready:true as const,t,cardId,card,detail,olderHistory,error,execution,scroll,trackScroll,stopFollowing,dock,surface,webglActive,stopFollowingOnInteraction,sampleDetail,sampleUpload,uploadUrl,upload,nodeId,portrait,user,sessionIds,initialSessionId,onOpenSession,openQuestions,openQuestion,openQuestionEntries,hasQuestionDraft,selectQuestion,appendQuestion,jumpToQuestion,jumpRequest,newReports,sessionsOpen,setSessionsOpen,revealItemRequest,jumpToStart,jumpToNow,followLatest,revealItem,decideQuestion,folders,statusPicker,statusControl,decision,pending,allChecked,startable,actionLabel,confirmItem,chooseTargetItem,updateSample,decide,snooze,composer,targetItemId,setTargetItemId,targetItem,validTarget,clearQuestionTarget,questionTarget,focusRequestForCard,requestFocus,sentNotice,followSent,submit,pendingConfirmations,dockHeight};
}
