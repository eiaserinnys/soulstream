import { dictionaries } from "@soulstream/i18n";
import { formatTime } from "./CardCheckItemRow";
import { useTranslation } from "react-i18next";
import { useChatTypography } from "@seosoyoung/soul-ui/components/chat/useChatTypography";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, MarkdownContent, LinkSessionProvider, useInternalLinkClick } from "@seosoyoung/soul-ui";
import { UserMessage } from "@seosoyoung/soul-ui/components/chat/UserMessage";
import { AssistantMessage } from "@seosoyoung/soul-ui/components/chat/AssistantMessage";
import type { ChatMessage } from "@seosoyoung/soul-ui/lib/flatten-tree";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import type { CardDetail, CardLinkedSession, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { cardRequestMarkdown } from "./card-request-markdown";
import { cardQuestionDetailView, isOpenCardQuestion } from "./CardQuestionBlock";
import { ChronicleQuestionCard } from "./chronicle/question/ChronicleQuestionCard";
import { openQuestionsInOrder } from "./chronicle/question/question-view";
import { CardImageViewer, type CardAttachmentStatus } from "./CardImageViewer";
import { unavailableItem, type AttachmentLoadResult } from "./attachment-asset-loader";
import { buildThread } from "./card-thread-model";
import { CardProgress } from "./CardProgress";
import { CardSessionLine } from "./CardSessionLine";
import { activeSessionTree, groupTimelineWork } from "@seosoyoung/soul-ui/lib/pas-report-thread-core";
import { ChevronDown, ChevronUp } from "lucide-react";
import { buildChapters, htmlImageCount, markdownImageCount } from "./chronicle/stream/chapter-model";
import { ChapterSection, DateDivider, ErrorSessionRow, dayOf } from "./chronicle/stream/chapter-view";
import { StreamFloaters, StreamSeam } from "./chronicle/stream/stream-floaters";
import { RequestPreview, ReportPreview, contextualizeMarkdownAttachmentUrls, ensureReference, legacyAttachmentReference, loadCardAttachmentReference, markdownAttachmentReferences, occurrenceReference, placeholderReference, referenceFromUrl, sourceLinkComponent, type CardAttachmentReference } from "./chronicle/stream/entry-previews";
import "./v3-card-timeline.css";
import { isLongList, VirtualRows } from "./SessionRunList";

const timelineLabels = {
 request:"instructions",
 ask:"cardRequest",
 question:"question",
 answer:"answer",
 report:"report",
 comment:"comment",
} as const;
type TimelineEntry = {
 id:string;
 at:string;
 shownAt?:string;
 kind:keyof typeof timelineLabels;
 role:"user"|"assistant";
 spoken?:boolean;
 withdrawn?:boolean;
 collapsible?:boolean;
 body:ReactNode;
 text?:string;
 evidence?:number;
 sessions?:readonly string[];
 questionOpen?:boolean;
};
type SpecialEntry = { id:string; kind:"special"; at:string; body:ReactNode; sessions?:readonly string[] };
type ErrorEntry = { id:string; kind:"error-session"; at:string; session:CardLinkedSession };
type StreamEntry = TimelineEntry | SpecialEntry | ErrorEntry;

type CardTimelineProps = {
 commentsOnly?:boolean;
 detailQuestions?:boolean;
 initialImage?:{src:string;alt:string};
 card:CardRow;detail?:CardDetail;portraitUrl:string|null;userPortraitUrl?:string|null;
 onAnswer?(questionId:string,answer:string):boolean|void|Promise<boolean|void>;onOpenSessionById?(sessionId:string):void;pending?:boolean;
 activeQuestionId?:string|null;onAppendQuestion?(questionId:string):void;jumpRequest?:{id:string;token:number}|null;
 olderHistory?:{total:number|null|undefined;cursor:string|null|undefined;status:"idle"|"loading"|"error";onLoad():void};
};
export function CardTimeline(props:CardTimelineProps) {
 const linkClick=useInternalLinkClick();
 const callbacks=useRef({onAnswer:props.onAnswer,linkClick});
 callbacks.current={onAnswer:props.onAnswer,linkClick};
 const internalLinkClick=useCallback<React.MouseEventHandler<HTMLAnchorElement>>(event=>callbacks.current.linkClick(event),[]);
 const onAnswer=useCallback<NonNullable<CardTimelineProps["onAnswer"]>>((id,answer)=>callbacks.current.onAnswer?.(id,answer),[]);
 return <MemoTimeline {...props} onAnswer={onAnswer} internalLinkClick={internalLinkClick}/>;
}
const MemoTimeline=memo(CardTimelineBody,(a,b)=>{
 const x=a.card,y=b.card;
 const itemTitles=(items:CardRow["items"])=>JSON.stringify(items?.map(item=>[item.id,item.title]));
 const sameCard=x.id===y.id&&x.assigneeSessionId===y.assigneeSessionId&&x.title===y.title&&x.request===y.request&&x.createdAt===y.createdAt&&x.attachments===y.attachments&&x.now===y.now&&itemTitles(x.items)===itemTitles(y.items);
 const d=a.detail,e=b.detail;
 const sameDetail=d===e||Boolean(d&&e&&itemTitles(d.card.items)===itemTitles(e.card.items)&&d.reports===e.reports&&d.questions===e.questions&&d.sessions===e.sessions&&d.descendantSessions===e.descendantSessions&&d.comments===e.comments&&d.notes===e.notes&&d.nowHistory===e.nowHistory&&d.statusHistory===e.statusHistory&&d.progress===e.progress);
 const xo=a.olderHistory,yo=b.olderHistory;
 const sameOlder=xo===yo||Boolean(xo&&yo&&xo.total===yo.total&&xo.cursor===yo.cursor&&xo.status===yo.status);
 return sameCard&&sameDetail&&sameOlder&&a.portraitUrl===b.portraitUrl&&a.userPortraitUrl===b.userPortraitUrl&&a.pending===b.pending&&a.commentsOnly===b.commentsOnly&&a.initialImage===b.initialImage&&a.detailQuestions===b.detailQuestions&&a.activeQuestionId===b.activeQuestionId&&a.jumpRequest===b.jumpRequest&&a.onAppendQuestion===b.onAppendQuestion&&a.onOpenSessionById===b.onOpenSessionById;
});
function CardTimelineBody({card,detail,portraitUrl,userPortraitUrl,onAnswer,pending,initialImage,commentsOnly=false,detailQuestions=false,activeQuestionId,onAppendQuestion,jumpRequest,olderHistory,internalLinkClick,onOpenSessionById}:CardTimelineProps & {onAnswer:NonNullable<CardTimelineProps["onAnswer"]>;internalLinkClick:React.MouseEventHandler<HTMLAnchorElement>}) {
 const {t,i18n}=useTranslation();
 const {chatTypographyStyle}=useChatTypography();
 const timeline=useRef<HTMLDivElement>(null);
 const [overflowingPreviews,setOverflowingPreviews]=useState<ReadonlySet<string>>(()=>new Set());
 const [expanded,setExpanded]=useState<ReadonlySet<string>>(()=>new Set());
 const [image,setImage]=useState<{src:string;alt:string;attachment?:ChatAttachmentItem}|null>(initialImage??null);
 const [imageAttachments,setImageAttachments]=useState<readonly ChatAttachmentItem[]>([]);
 const [attachmentStates,setAttachmentStates]=useState<Record<string,AttachmentLoadResult["status"]>>({});
 const [renderedRange,setRenderedRange]=useState("");
 const [chapterOverrides,setChapterOverrides]=useState<ReadonlyMap<string,boolean>>(()=>new Map());
 const [latestVisible,setLatestVisible]=useState(false);
 const [newReports,setNewReports]=useState(0);
 const [floatersHost,setFloatersHost]=useState<HTMLElement|null>(null);
 const [openWorkGroups,setOpenWorkGroups]=useState<ReadonlySet<string>>(()=>new Set());
 const toggleWorkGroup=useCallback((id:string)=>setOpenWorkGroups(current=>{
  const next=new Set(current);
  if(next.has(id))next.delete(id);else next.add(id);
  return next;
 }),[]);
 const workGroupMembers=useRef(new Map<string,readonly string[]>());
 const openedReferences=useRef<readonly CardAttachmentReference[]>([]);
 const imageTrigger=useRef<HTMLElement|null>(null);
 const attachmentRequest=useRef<AbortController|null>(null);
 const scrollHost=useRef<HTMLElement|null>(null);
 const chapterScroll=useRef<{key:string;top:number}|null>(null);
 const releasePosition=useRef<(()=>void)|null>(null);
 useLayoutEffect(()=>()=>releasePosition.current?.(),[card.id]);
 const seamAnchor=useRef<{top:number;received:number;ids:ReadonlySet<string>}|null>(null);
 const reportsAndAnswers=(detail?.reports.length??0)+(detail?.comments??[]).filter(comment=>comment.kind!=="note"&&comment.authorKind==="agent").length;
 const lastActivity=useRef(reportsAndAnswers);
 const origin=typeof window==="undefined"?"http://localhost":window.location.origin;

 const openImage=useCallback((src:string,alt:string,trigger?:HTMLElement)=>{
  attachmentRequest.current?.abort();
  imageTrigger.current=trigger??(document.activeElement instanceof HTMLElement?document.activeElement:null);
  setImage({src,alt});
  setImageAttachments([]);
  setAttachmentStates({});
 },[]);
 const openReference=useCallback(async(reference:CardAttachmentReference,references:readonly CardAttachmentReference[],trigger?:HTMLElement)=>{
  attachmentRequest.current?.abort();
  const controller=new AbortController();
  attachmentRequest.current=controller;
  openedReferences.current=references;
  imageTrigger.current=trigger??(document.activeElement instanceof HTMLElement?document.activeElement:null);
  const placeholders=references.map(item=>unavailableItem(placeholderReference(item),"unavailable",item.kind==="image"?"image":"info"));
  const placeholder=placeholders.find(item=>item.key===reference.key)!;
  setImageAttachments(placeholders);
  setAttachmentStates(Object.fromEntries(references.map(item=>[item.key,{message:t("cards.previewLoading")}])));
  setImage({src:reference.url,alt:reference.label,attachment:placeholder});
  try{
   const results=await Promise.all(references.map(item=>loadCardAttachmentReference(item,controller.signal,t)));
   if(controller.signal.aborted)return;
   const items=results.map(result=>result.item);
   const selected=items.find(item=>item.key===reference.key);
   if(!selected)return;
   setImageAttachments(items);
   setAttachmentStates(Object.fromEntries(results.map(result=>[result.item.key,result.status])));
   setImage({src:selected.previewUrl??selected.originalUrl??reference.url,alt:reference.label,attachment:selected});
  }catch(error){
   if(!controller.signal.aborted)throw error;
  }
 },[t]);
 const retryReference=async(key:string)=>{
  const reference=openedReferences.current.find(item=>item.key===key);
  const controller=attachmentRequest.current;
  if(!reference||!controller||controller.signal.aborted)return;
  setAttachmentStates(current=>({...current,[key]:{message:t("cards.previewLoading")}}));
  try{
   const result=await loadCardAttachmentReference(reference,controller.signal,t);
   if(controller.signal.aborted)return;
   setImageAttachments(current=>current.map(item=>item.key===key?result.item:item));
   setAttachmentStates(current=>({...current,[key]:result.status}));
  }catch(error){if(!controller.signal.aborted)throw error;}
 };
 const closeImage=()=>{
  attachmentRequest.current?.abort();
  attachmentRequest.current=null;
  setImage(null);
  setImageAttachments([]);
  setAttachmentStates({});
  openedReferences.current=[];
  requestAnimationFrame(()=>imageTrigger.current?.focus({preventScroll:true}));
 };
 useEffect(()=>()=>attachmentRequest.current?.abort(),[]);

 // Opening the viewer must keep the original Markdown nodes mounted for focus restoration.
 const entries=useMemo(()=>{
 const openMarkdownImage=(src:string,alt:string,references:readonly CardAttachmentReference[],trigger?:HTMLElement)=>{
  const reference=referenceFromUrl(src,card.id,origin,alt,"image",references,t);
  if(!reference){openImage(src,alt,trigger);return;}
  void openReference(reference,ensureReference(references,reference),trigger);
 };
 const requestMarkdown=cardRequestMarkdown(card.request);
 const renderedRequestMarkdown=contextualizeMarkdownAttachmentUrls(requestMarkdown,card.id,origin);
 const requestAttachmentReferences=(card.attachments??[]).map((attachment,index)=>occurrenceReference(legacyAttachmentReference(card.id,attachment,t),`request:${index}`));
 const requestReferences=[...markdownAttachmentReferences(renderedRequestMarkdown,card.id,origin,t),...requestAttachmentReferences];
 const requestLink=sourceLinkComponent(card.id,origin,requestReferences,openReference,internalLinkClick,t,true);
 const entries:TimelineEntry[]=[
  {id:"request",at:card.createdAt,kind:"request",role:"user",collapsible:overflowingPreviews.has("request"),text:card.request,body:<RequestPreview markdown={renderedRequestMarkdown} attachments={requestAttachmentReferences} expanded={expanded.has("request")} overflowing={overflowingPreviews.has("request")} linkComponent={requestLink} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,requestReferences,trigger)} onOpenAttachment={(reference,trigger)=>void openReference(reference,requestReferences,trigger)}/>},
  ...(detail?.questions??[]).flatMap<TimelineEntry>(q=>{
   const questionMarkdown=contextualizeMarkdownAttachmentUrls(q.text,card.id,origin);
   const questionReferences=markdownAttachmentReferences(questionMarkdown,card.id,origin,t);
   const questionLink=sourceLinkComponent(card.id,origin,questionReferences,openReference,internalLinkClick,t);
   const withdrawn=Boolean(q.withdrawnAt);
   const questionOpen=isOpenCardQuestion(q);
   const answerMarkdown=q.answer?contextualizeMarkdownAttachmentUrls(q.answer,card.id,origin):"";
   const answerReferences=markdownAttachmentReferences(answerMarkdown,card.id,origin,t);
   const answerLink=sourceLinkComponent(card.id,origin,answerReferences,openReference,internalLinkClick,t,true);
   if(detailQuestions){
    const view=cardQuestionDetailView(q,detail?.comments??[],card.title);
    const openOrder=openQuestionsInOrder(detail?.questions);
    const sequence=openOrder.findIndex(question=>question.id===q.id);
    return [
     {id:`q-${q.id}`,at:view.revisedAt??q.askedAt,shownAt:view.revisedAt??q.askedAt,kind:q.kind==="request"?"ask" as const:"question" as const,role:"assistant" as const,withdrawn,questionOpen,decision:Boolean(q.answer),body:<ChronicleQuestionCard question={q} view={view} portraitUrl={portraitUrl} userPortraitUrl={userPortraitUrl}
      sequence={sequence>=0?sequence+1:undefined} count={openOrder.length} active={activeQuestionId===q.id} onAppend={onAppendQuestion}/>},
     ...(q.answer?[{id:`a-${q.id}`,at:q.answeredAt??q.askedAt,kind:"answer" as const,role:"user" as const,text:q.answer,body:<MarkdownContent content={answerMarkdown} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,answerReferences,trigger)} sourceLinkComponent={answerLink}/>}]:[]),
    ];
   }
   return [
    {id:`q-${q.id}`,at:q.askedAt,kind:"question" as const,role:"assistant" as const,withdrawn,questionOpen,decision:Boolean(q.answer),body:<><MarkdownContent content={questionMarkdown} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,questionReferences,trigger)} sourceLinkComponent={questionLink}/>{withdrawn&&q.withdrawalReason?<p className="v3-card-question-withdrawal">{q.withdrawalReason}</p>:null}{!withdrawn&&!q.answer&&q.options?.length?<div className="v3-card-answer-options">{q.options.map(option=><Button key={option} variant="outline" disabled={pending} onClick={()=>onAnswer(q.id,option)}>{option}</Button>)}</div>:null}</>},
    ...(q.answer?[{id:`a-${q.id}`,at:q.answeredAt??q.askedAt,kind:"answer" as const,role:"user" as const,text:q.answer,body:<MarkdownContent content={answerMarkdown} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,answerReferences,trigger)} sourceLinkComponent={answerLink}/>}]:[]),
   ];
  }),
  ...(detail?.reports??[]).map(report=>{
   const markdownBody=report.format==="markdown"?contextualizeMarkdownAttachmentUrls(report.body,card.id,origin):report.body;
   const references=markdownAttachmentReferences(markdownBody,card.id,origin,t);
   const linkComponent=sourceLinkComponent(card.id,origin,references,openReference,internalLinkClick,t);
   return {id:report.id,at:report.createdAt,kind:"report" as const,role:"assistant" as const,collapsible:true,evidence:report.format==="html"?htmlImageCount(report.body):markdownImageCount(markdownBody),sessions:report.sessionId?[report.sessionId]:[],body:<LinkSessionProvider sessionId={report.sessionId}><ReportPreview report={report} markdownBody={markdownBody} expanded={expanded.has(report.id)} references={references} linkComponent={linkComponent} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,references,trigger)}/></LinkSessionProvider>};
  }),
  ...(detail?.comments??[]).filter(comment=>comment.kind!=="note"&&comment.questionId==null).map(comment=>{
   const target=comment.itemId===undefined||comment.itemId===null?undefined:(detail?.card.items??card.items)?.find(item=>item.id===comment.itemId);
   const commentMarkdown=contextualizeMarkdownAttachmentUrls(comment.body,card.id,origin);
   const references=markdownAttachmentReferences(commentMarkdown,card.id,origin,t);
   const linkComponent=sourceLinkComponent(card.id,origin,references,openReference,internalLinkClick,t,comment.authorKind!=="agent");
   return {id:comment.id,at:comment.createdAt,kind:"comment" as const,spoken:comment.kind==="spoken",collapsible:overflowingPreviews.has(comment.id),role:comment.authorKind==="agent"?"assistant" as const:"user" as const,text:comment.body,evidence:markdownImageCount(commentMarkdown),sessions:comment.sessionId?[comment.sessionId]:[],
    body:<>{comment.itemId!==undefined&&comment.itemId!==null?<p className="v3-card-comment-target">{t("cards.itemTarget", {number:comment.itemId,title:target?.title??t("cards.item")})}</p>:null}<div data-fold-preview={comment.id} className={!expanded.has(comment.id)?"v3-card-three-lines":undefined}><LinkSessionProvider sessionId={comment.sessionId}><MarkdownContent content={commentMarkdown} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,references,trigger)} sourceLinkComponent={linkComponent}/></LinkSessionProvider></div>{overflowingPreviews.has(comment.id)?<span className="v3-card-collapse-hint">{expanded.has(comment.id)?t("cards.collapse"):t("cards.showMore")}</span>:null}</>};
  }),
 ];
 if(commentsOnly)return entries.filter(entry=>entry.kind==="comment").sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 const byId=new Map(entries.map(entry=>[entry.id,entry]));
 const model=buildThread(detail?{...detail,card}:{card,reports:[],questions:[],sessions:[]},t);
 const sessions=[...(detail?.sessions??[]),...(detail?.descendantSessions??[])];
 const activeIds=new Set(activeSessionTree(sessions,card.assigneeSessionId).filter(({session})=>session.status==="running").map(({session})=>`session:${session.sessionId}`));
 const expandedModel=model.flatMap<(typeof model)[number]>(item=>item.kind==="progress"?item.entries.map(entry=>({...item,id:`${item.id}:${entry.sessionId}:${entry.eventId}`,at:Date.parse(entry.at)||0,entries:[entry]})):item.kind==="comments"?item.comments.map(comment=>({...item,id:`comments:${comment.id}`,at:Date.parse(comment.createdAt)||0,comments:[comment]})):[item]).sort((a,b)=>a.at-b.at);
 const streamModel=expandedModel.map(item=>{
  if(item.kind!=="milestone")return item;
  const delegated=sessions.find(session=>item.id===`session:${session.sessionId}`);
  return delegated?.status==="error"?{...item,kind:"error-session" as const,session:delegated}:item;
 });
 const grouped=groupTimelineWork(streamModel,activeIds);
 const renderItem=(item:typeof streamModel[number]):StreamEntry[]=>{
  if(item.kind==="error-session")return [{id:item.id,kind:"error-session" as const,at:new Date(item.at).toISOString(),session:item.session}];
  if(item.kind==="milestone"){
   const delegated=sessions.find(session=>item.id===`session:${session.sessionId}`);
   return [{id:item.id,kind:"special",at:new Date(item.at).toISOString(),body:delegated?<CardSessionLine session={delegated} onOpen={onOpenSessionById}/>:<p className="pas-rt-milestone" data-tone={item.tone} data-now-id={item.id}><span className="pas-rt-milestone-dot"/><span className="pas-rt-milestone-text">{item.text}</span></p>}];
  }
  if(item.kind==="progress"){
   const markdownForEntry=(text:string)=>{
    const content=contextualizeMarkdownAttachmentUrls(text,card.id,origin);
    const references=markdownAttachmentReferences(content,card.id,origin,t);
    return {content,sourceLinkComponent:sourceLinkComponent(card.id,origin,references,openReference,internalLinkClick,t),
     onImageClick:(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,references,trigger)};
   };
   return [{id:item.id,kind:"special" as const,at:new Date(item.at).toISOString(),sessions:[...new Set(item.entries.map(entry=>entry.sessionId))],body:<CardProgress entries={item.entries} markdownForEntry={markdownForEntry}/>}];
  }
  const ids=item.kind==="request"?["request"]:item.kind==="comments"?item.comments.map(comment=>comment.id):item.kind==="report"?[item.report.id]:[`q-${item.question.id}`];
  return ids.flatMap(id=>byId.get(id)??[]);
 };
 const workGroupMembersById=new Map<string,readonly string[]>();
 const rendered=grouped.flatMap<StreamEntry>(item=>{
  if(item.kind!=="work-group")return renderItem(item);
  workGroupMembersById.set(item.id,item.items.map(entry=>entry.id));
  return [{id:item.id,kind:"special" as const,at:new Date(item.items[0]!.at).toISOString(),body:<CardWorkGroup open={openWorkGroups.has(item.id)} onToggle={()=>toggleWorkGroup(item.id)} count={item.items.length} earlier={item.earlier}>{item.items.flatMap(renderItem).map(entry=><div key={entry.id}>{entry.kind==="special"?entry.body:null}</div>)}</CardWorkGroup>}];
 });
 workGroupMembers.current=workGroupMembersById;
 const included=new Set(rendered.map(entry=>entry.id));
 const lateAnswers=entries.filter(entry=>entry.kind==="answer"&&!included.has(entry.id));
 const timeOf=(entry:StreamEntry)=>Date.parse(entry.kind!=="special"&&entry.kind!=="error-session"&&entry.shownAt?entry.shownAt:entry.at)||0;
 return [...rendered,...lateAnswers].sort((a,b)=>timeOf(a)-timeOf(b));
 },[card,detail,commentsOnly,expanded,overflowingPreviews,pending,onAnswer,openImage,openReference,origin,internalLinkClick,detailQuestions,activeQuestionId,onAppendQuestion,t,onOpenSessionById,openWorkGroups,toggleWorkGroup]);

 const chapters=useMemo(()=>buildChapters(entries,card.title),[entries,card.title]);
 useEffect(()=>{setChapterOverrides(new Map());},[card.id]);
 const openState=chapters.map(chapter=>chapterOverrides.get(chapter.key)??chapter.openByDefault);
 const openSignature=chapters.map((chapter,index)=>openState[index]?chapter.key:"").join("|");
 const lastChapter=chapters.at(-1);
 const collapsibleKeys=chapters.filter((chapter,index)=>openState[index]&&!chapter.openByDefault).map(chapter=>chapter.key);
 const expandChapter=(key:string)=>{
  const element=timeline.current?.closest<HTMLElement>("[data-chronicle-scroll]");
  chapterScroll.current=element?{key,top:element.scrollTop}:null;
  setChapterOverrides(current=>new Map(current).set(key,true));
 };
 const collapseChapter=(key:string)=>{
  setChapterOverrides(current=>new Map(current).set(key,false));
  const saved=chapterScroll.current;
  const element=timeline.current?.closest<HTMLElement>("[data-chronicle-scroll]");
  if(saved?.key===key&&element)requestAnimationFrame(()=>{element.scrollTop=saved.top;});
  chapterScroll.current=null;
 };
 const collapseAll=()=>setChapterOverrides(current=>{
  const next=new Map(current);
  for(const key of collapsibleKeys)next.set(key,false);
  return next;
 });
 // 도크에서 고른 질문의 장은 그 질문이 닫혀도 접히지 않는다. 답한 카드를 보낸 자리에 그대로 둔다.
 const pinnedQuestion=useRef<string|null>(null);
 useEffect(()=>{
  if(!detailQuestions||!activeQuestionId||pinnedQuestion.current===activeQuestionId)return;
  pinnedQuestion.current=activeQuestionId;
  const chapter=chapters.find(item=>item.entries.some(entry=>entry.id===`q-${activeQuestionId}`));
  if(chapter)setChapterOverrides(current=>current.get(chapter.key)?current:new Map(current).set(chapter.key,true));
 },[detailQuestions,activeQuestionId,chapters]);
 useEffect(()=>{
  if(!jumpRequest)return;
  const chapter=chapters.find(item=>item.entries.some(entry=>entry.id===`q-${jumpRequest.id}`));
  if(!chapter)return;
  setChapterOverrides(current=>current.get(chapter.key)?current:new Map(current).set(chapter.key,true));
  const frame=requestAnimationFrame(()=>requestAnimationFrame(()=>{
   const host=timeline.current?.closest<HTMLElement>("[data-chronicle-scroll]");
   const node=timeline.current?.querySelector<HTMLElement>(`[data-question-card="${jumpRequest.id}"]`);
   if(!host||!node)return;
   const hostRect=host.getBoundingClientRect(),rect=node.getBoundingClientRect();
   const head=node.closest<HTMLElement>("[data-chapter]")?.querySelector<HTMLElement>("[data-chapter-open-head]");
   const headHeight=head?.offsetHeight??0;
   const visible=host.clientHeight-headHeight;
   const aligned=rect.height>visible?hostRect.top+headHeight:hostRect.top+(host.clientHeight-rect.height)/2;
   host.scrollTop+=rect.top-Math.max(aligned,hostRect.top+headHeight);
  }));
  return ()=>cancelAnimationFrame(frame);
 },[jumpRequest,card.id]);
 const scrollToLatest=()=>{
  setLatestVisible(false);
  setNewReports(0);
  const element=scrollHost.current;
  if(element)element.scrollTop=element.scrollHeight;
 };
 useEffect(()=>{setLatestVisible(false);setNewReports(0);},[card.id]);
 useEffect(()=>{
  if(commentsOnly)return;
  const element=timeline.current?.closest<HTMLElement>("[data-chronicle-scroll]")??null;
  scrollHost.current=element;
  setFloatersHost(element?.querySelector<HTMLElement>("[data-chronicle-floaters-slot]")??null);
  if(!element)return;
  const measure=()=>{
   const distance=element.scrollHeight-element.clientHeight-element.scrollTop;
   setLatestVisible(distance>160&&element.scrollTop>240);
   if(distance<=40)setNewReports(0);
  };
  measure();
  element.addEventListener("scroll",measure,{passive:true});
  return ()=>element.removeEventListener("scroll",measure);
 },[commentsOnly,card.id]);
 useEffect(()=>{
  const previous=lastActivity.current;
  lastActivity.current=reportsAndAnswers;
  if(commentsOnly||reportsAndAnswers<=previous)return;
  const element=scrollHost.current;
  if(!element)return;
  const distance=element.scrollHeight-element.clientHeight-element.scrollTop;
  if(distance>40)setNewReports(current=>current+reportsAndAnswers-previous);
 },[reportsAndAnswers,commentsOnly]);
 useLayoutEffect(()=>{
  const anchor=seamAnchor.current;
  if(!anchor)return;
  if(olderHistory?.status==="loading")return;
  const history=detail?.nowHistory??[];
  if(olderHistory?.status==="error"||history.length===anchor.received){seamAnchor.current=null;return;}
  seamAnchor.current=null;
  const newIds=new Set(history.filter(entry=>!anchor.ids.has(entry.id)).map(entry=>entry.id));
  const members=workGroupMembers.current;
  const affected=chapters.filter(chapter=>chapter.entries.some(entry=>newIds.has(entry.id)||(members.get(entry.id)??[]).some(id=>newIds.has(id))));
  if(!affected.length)return;
  const topChapter=affected[0]!;
  const groupIds=new Set<string>();
  for(const chapter of affected)for(const entry of chapter.entries){
   const memberIds=members.get(entry.id);
   if(memberIds?.some(id=>newIds.has(id)))groupIds.add(entry.id);
  }
  setChapterOverrides(current=>{
   const next=new Map(current);
   for(const chapter of affected)next.set(chapter.key,true);
   return next;
  });
  if(groupIds.size)setOpenWorkGroups(current=>{
   const next=new Set(current);
   for(const id of groupIds)next.add(id);
   return next;
  });
  const firstNewId=history.filter(entry=>newIds.has(entry.id)).sort((a,b)=>(Date.parse(a.at)||0)-(Date.parse(b.at)||0))[0]!.id;
  const frame=requestAnimationFrame(()=>requestAnimationFrame(()=>{
   const host=timeline.current?.closest<HTMLElement>("[data-chronicle-scroll]");
   if(!host||!timeline.current)return;
   const hostRect=host.getBoundingClientRect();
   const section=[...timeline.current.querySelectorAll<HTMLElement>("[data-chapter]")].find(node=>node.dataset.chapter===topChapter.key);
   if(!section)return;
   const start=host.scrollTop;
   let target=start+section.getBoundingClientRect().top-anchor.top;
   const seam=timeline.current.querySelector<HTMLElement>("[data-stream-seam]");
   if(seam)target=Math.min(target,start+seam.getBoundingClientRect().top-hostRect.top);
   const node=[...section.querySelectorAll<HTMLElement>("[data-now-id]")].find(element=>element.dataset.nowId===firstNewId);
   if(node){
    const sticky=section.querySelector<HTMLElement>("[data-chapter-open-head][data-sticky]");
    const visibleTop=hostRect.top+(sticky?.offsetHeight??0);
    const slot=host.querySelector<HTMLElement>("[data-chronicle-floaters-slot]");
    const styles=getComputedStyle(slot??host);
    const chipHeight=slot?.offsetHeight||parseFloat(styles.getPropertyValue("--v3-space-8"));
    const visibleBottom=hostRect.bottom-chipHeight-parseFloat(styles.bottom);
    const rect=node.getBoundingClientRect();
    const projectedTop=start+rect.top-target;
    if(projectedTop<visibleTop||projectedTop+rect.height>visibleBottom){
     const group=node.closest(".pas-rt-notes")??node;
     target=start+group.getBoundingClientRect().top-visibleTop;
    }
   }
   host.scrollTop=Math.max(0,Math.min(target,host.scrollHeight-host.clientHeight));
   if(!node||!host.firstElementChild||typeof ResizeObserver==="undefined")return;
   const offset=()=>node.getBoundingClientRect().top-host.getBoundingClientRect().top;
   const initial=offset();
   let position=host.scrollTop;
   const observer=new ResizeObserver(()=>{
    if(!node.isConnected||Math.abs(host.scrollTop-position)>1)return release();
    const shift=offset()-initial;
    if(!shift)return;
    host.scrollTop+=shift;
    position=host.scrollTop;
   });
   const interactions=["pointerdown","keydown"];
   const release=()=>{
    observer.disconnect();
    for(const type of interactions)host.removeEventListener(type,release,true);
    releasePosition.current=null;
   };
   releasePosition.current=release;
   for(const type of interactions)host.addEventListener(type,release,true);
   observer.observe(host.firstElementChild);
  }));
  return ()=>cancelAnimationFrame(frame);
 },[detail?.nowHistory,olderHistory?.status]);
 useLayoutEffect(()=>{
  const bodies=[...timeline.current!.querySelectorAll<HTMLElement>('[data-fold-preview]')];
  const measure=()=>setOverflowingPreviews(current=>{
   const next=new Set(current);
   for(const body of bodies){
    const id=body.dataset.foldPreview!;
    if(expanded.has(id))continue;
    if(body.scrollHeight>body.clientHeight+1)next.add(id);else next.delete(id);
   }
   return next.size===current.size&&[...next].every(id=>current.has(id))?current:next;
  });
  measure();
  if(typeof ResizeObserver==="undefined")return;
  const observer=new ResizeObserver(measure);
  bodies.forEach(body=>observer.observe(body));
  return ()=>observer.disconnect();
 },[card.id,card.request,commentsOnly,detail,expanded,renderedRange,openSignature]);

 const toggle=(id:string)=>setExpanded(current=>{const next=new Set(current);if(next.has(id))next.delete(id);else next.add(id);return next;});
 const viewerStatuses:Record<string,CardAttachmentStatus>={};
 for(const [key,status] of Object.entries(attachmentStates)){
  if(status)viewerStatuses[key]={message:status.message,...(status.retryable?{onRetry:()=>void retryReference(key)}:{})};
 }
 const renderEntry=(entry:StreamEntry)=>{
  if(entry.kind==="special")return <div>{entry.body}</div>;
  if(entry.kind==="error-session")return <ErrorSessionRow session={entry.session} onOpen={onOpenSessionById}/>;
  const msg:ChatMessage={id:entry.id,treeNodeId:entry.id,treeNodeType:"card",role:entry.role,content:""};
  const labelKey=timelineLabels[entry.kind];
  if(detailQuestions&&(entry.kind==="question"||entry.kind==="ask"))return <div data-card-entry={dictionaries.ko.cards[labelKey]} data-card-role={entry.role}>{entry.body}</div>;
  const header=<div className="v3-card-bubble-kind">{entry.kind!=="comment"?<strong>{t(`cards.${labelKey}`,{defaultValue:dictionaries.ko.cards[labelKey]})}</strong>:null}{entry.spoken?<span>{t("cards.fromChat")}</span>:null}{entry.withdrawn?<span>{t("cards.withdrawn")}</span>:null}<time dateTime={entry.shownAt??entry.at}>{formatTime(entry.shownAt??entry.at,i18n.language)}</time></div>;
  const bubbleProps:HTMLAttributes<HTMLDivElement>|undefined=entry.collapsible?{
   role:"button",tabIndex:0,className:"outline-none focus-visible:ring-2 focus-visible:ring-ring","aria-expanded":expanded.has(entry.id),
   onClick:event=>{if(!(event.target as Element).closest("a,button,input,iframe"))toggle(entry.id);},
   onKeyDown:event=>{if(event.currentTarget===event.target&&(event.key==="Enter"||event.key===" ")){event.preventDefault();toggle(entry.id);}},
  }:undefined;
  return <div data-card-entry={dictionaries.ko.cards[labelKey]} data-card-role={entry.role}>
   {entry.role==="user"?<UserMessage msg={msg} header={header} portraitUrl={userPortraitUrl} bubbleProps={bubbleProps}>{entry.body}</UserMessage>:<AssistantMessage msg={msg} header={header} portraitUrl={portraitUrl} bubbleProps={bubbleProps}>{entry.body}</AssistantMessage>}
  </div>;
 };
 const sessions=[...(detail?.sessions??[]),...(detail?.descendantSessions??[])];
 const received=detail?.nowHistory?.length??0;
 const remaining=olderHistory&&olderHistory.total!=null?olderHistory.total-received:0;
 const seam=olderHistory&&olderHistory.total!=null&&olderHistory.cursor!=null&&remaining>0?<StreamSeam remaining={remaining} status={olderHistory.status} onLoad={()=>{
  releasePosition.current?.();
  const seamElement=timeline.current?.querySelector<HTMLElement>("[data-stream-seam]");
  seamAnchor.current=seamElement?{top:seamElement.getBoundingClientRect().top,received,ids:new Set((detail?.nowHistory??[]).map(entry=>entry.id))}:null;
  olderHistory.onLoad();
 }}/>:null;
 const chapterBodies=chapters.map((chapter,index)=>{
  if(!openState[index])return {chapter,items:[] as {entry:StreamEntry;divider:boolean;shownAt:string}[]};
  let renderedDay="";
  return {chapter,items:chapter.entries.map(entry=>{
   const shownAt=entry.shownAt??entry.at;
   const day=dayOf(shownAt);
   const divider=renderedDay!==""&&day!==renderedDay;
   renderedDay=day;
   return {entry:entry as StreamEntry,divider,shownAt};
  })};
 });
 const floaters=<StreamFloaters latest={latestVisible} newReports={newReports} collapsible={collapsibleKeys.length>0} onLatest={scrollToLatest} onCollapseAll={collapseAll}/>;
 return <><LinkSessionProvider sessionId={card.assigneeSessionId}><div ref={timeline} className={commentsOnly&&isLongList(entries.length)?"v3-chat-surface":"v3-card-timeline v3-chat-surface"} style={chatTypographyStyle}>
  {commentsOnly
   ? <VirtualRows items={entries} itemKey={entry=>entry.id} virtualClassName="v3-card-timeline" onRangeChange={setRenderedRange}>{renderEntry}</VirtualRows>
   : <div className="v3-card-chapter-flow">{seam}{chapterBodies.map(({chapter,items},index)=><ChapterSection key={chapter.key} chapter={chapter} open={openState[index]??false} past={chapter!==lastChapter} sessions={sessions} onOpen={()=>expandChapter(chapter.key)} onCollapse={()=>collapseChapter(chapter.key)}>
     {items.map(({entry,divider,shownAt})=><Fragment key={entry.id}>{divider?<DateDivider at={shownAt}/>:null}{renderEntry(entry)}</Fragment>)}
    </ChapterSection>)}
    {floatersHost?null:floaters}</div>}
 </div></LinkSessionProvider>
 {floatersHost?createPortal(floaters,floatersHost):null}
 <CardImageViewer image={image} attachments={imageAttachments} attachmentStatus={viewerStatuses} returnFocus={imageTrigger.current} onClose={closeImage}/></>;
}

function CardWorkGroup({open,onToggle,count,earlier,children}:{open:boolean;onToggle():void;count:number;earlier?:boolean;children:ReactNode}) {
 const {t}=useTranslation();
 return <div className="pas-rt-notes"><button type="button" className="pas-rt-notes-toggle" aria-expanded={open} onClick={onToggle}>{t(earlier?"cards.earlierWorkCount":"cards.intermediateWorkCount",{count})}{open?<ChevronUp className="size-4" aria-hidden="true"/>:<ChevronDown className="size-4" aria-hidden="true"/>}</button>{open?<div className="v3-card-work-items">{children}</div>:null}</div>;
}
