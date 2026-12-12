import { dictionaries } from "@soulstream/i18n";
import { formatTime } from "./CardCheckItemRow";
import { useTranslation } from "react-i18next";
import { useChatTypography } from "@seosoyoung/soul-ui/components/chat/useChatTypography";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type HTMLAttributes, type ReactNode } from "react";
import { Button, MarkdownContent, LinkSessionProvider, useInternalLinkClick, useWorkspaceFileHref } from "@seosoyoung/soul-ui";
import { UserMessage } from "@seosoyoung/soul-ui/components/chat/UserMessage";
import { AssistantMessage } from "@seosoyoung/soul-ui/components/chat/AssistantMessage";
import { MarkdownImage } from "@seosoyoung/soul-ui/components/MarkdownImage";
import { CustomViewIframe } from "@seosoyoung/soul-ui/custom-view/CustomViewRenderer";
import type { ChatMessage } from "@seosoyoung/soul-ui/lib/flatten-tree";
import { isImagePreviewMimeType, mimeTypeForFileName } from "../../../packages/wire-schema/src/attachments";
import { attachmentContentUrl, contextualLegacyUrl, type ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import type { CardDetail, CardReport, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { cardRequestMarkdown } from "./card-request-markdown";
import { CardQuestionBody, cardQuestionDetailView } from "./CardQuestionBlock";
import { CardImageViewer, type CardAttachmentStatus } from "./CardImageViewer";
import { type AttachmentReadContext, attachmentUrlHasContext, cardAttachmentSelectionFromUrl, cardLegacyAttachmentSelectionFromUrl } from "./card-attachment-selection";
import { failedReference, loadAttachmentAsset, unavailableItem, type AttachmentLoadResult, type AttachmentPlaceholderReference } from "./attachment-asset-loader";
import { buildThread } from "./card-thread-model";
import { CardProgress } from "./CardProgress";
import { CardSessionLine, CardSessionTree } from "./CardSessionLine";
import { activeSessionTree, groupTimelineWork } from "@seosoyoung/soul-ui/lib/pas-report-thread-core";
import { ChevronDown, ChevronUp } from "lucide-react";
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
 revised?:boolean;
 kind:keyof typeof timelineLabels;
 role:"user"|"assistant";
 spoken?:boolean;
 withdrawn?:boolean;
 collapsible?:boolean;
 body:ReactNode;
};
type SpecialEntry = { id:string; kind:"special"; body:ReactNode };
type MarkdownSourceLink = NonNullable<ComponentProps<typeof MarkdownContent>["sourceLinkComponent"]>;

type CardTimelineProps = {
 commentsOnly?:boolean;
 detailQuestions?:boolean;
 initialImage?:{src:string;alt:string};
 card:CardRow;detail?:CardDetail;portraitUrl:string|null;userPortraitUrl?:string|null;
 onAnswer?(questionId:string,answer:string):boolean|void|Promise<boolean|void>;onOpenSessionById?(sessionId:string):void;pending?:boolean;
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
 return sameCard&&sameDetail&&a.portraitUrl===b.portraitUrl&&a.userPortraitUrl===b.userPortraitUrl&&a.pending===b.pending&&a.commentsOnly===b.commentsOnly&&a.initialImage===b.initialImage&&a.detailQuestions===b.detailQuestions&&a.onOpenSessionById===b.onOpenSessionById;
});
function CardTimelineBody({card,detail,portraitUrl,userPortraitUrl,onAnswer,pending,initialImage,commentsOnly=false,detailQuestions=false,internalLinkClick,onOpenSessionById}:CardTimelineProps & {onAnswer:NonNullable<CardTimelineProps["onAnswer"]>;internalLinkClick:React.MouseEventHandler<HTMLAnchorElement>}) {
 const {t,i18n}=useTranslation();
 const {chatTypographyStyle}=useChatTypography();
 const timeline=useRef<HTMLDivElement>(null);
 const [overflowingPreviews,setOverflowingPreviews]=useState<ReadonlySet<string>>(()=>new Set());
 const [expanded,setExpanded]=useState<ReadonlySet<string>>(()=>new Set());
 const [image,setImage]=useState<{src:string;alt:string;attachment?:ChatAttachmentItem}|null>(initialImage??null);
 const [imageAttachments,setImageAttachments]=useState<readonly ChatAttachmentItem[]>([]);
 const [attachmentStates,setAttachmentStates]=useState<Record<string,AttachmentLoadResult["status"]>>({});
 const [renderedRange,setRenderedRange]=useState("");
 const openWorkGroups=useRef(new Set<string>()).current;
 const openedReferences=useRef<readonly CardAttachmentReference[]>([]);
 const imageTrigger=useRef<HTMLElement|null>(null);
 const attachmentRequest=useRef<AbortController|null>(null);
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
 },[card.id,card.request,commentsOnly,detail,expanded,renderedRange]);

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
  {id:"request",at:card.createdAt,kind:"request",role:"user",collapsible:overflowingPreviews.has("request"),body:<RequestPreview markdown={renderedRequestMarkdown} attachments={requestAttachmentReferences} expanded={expanded.has("request")} overflowing={overflowingPreviews.has("request")} linkComponent={requestLink} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,requestReferences,trigger)} onOpenAttachment={(reference,trigger)=>void openReference(reference,requestReferences,trigger)}/>},
  ...(detail?.questions??[]).flatMap<TimelineEntry>(q=>{
   const questionMarkdown=contextualizeMarkdownAttachmentUrls(q.text,card.id,origin);
   const questionReferences=markdownAttachmentReferences(questionMarkdown,card.id,origin,t);
   const questionLink=sourceLinkComponent(card.id,origin,questionReferences,openReference,internalLinkClick,t);
   const withdrawn=Boolean(q.withdrawnAt);
   const answerMarkdown=q.answer?contextualizeMarkdownAttachmentUrls(q.answer,card.id,origin):"";
   const answerReferences=markdownAttachmentReferences(answerMarkdown,card.id,origin,t);
   const answerLink=sourceLinkComponent(card.id,origin,answerReferences,openReference,internalLinkClick,t,true);
   if(detailQuestions){
    const view=cardQuestionDetailView(q,detail?.comments??[],card.title);
    return [
     {id:`q-${q.id}`,at:view.open?"9999-12-31T00:00:00Z":(view.revisedAt??q.askedAt),shownAt:view.revisedAt??q.askedAt,revised:Boolean(view.revisedAt),kind:q.kind==="request"?"ask" as const:"question" as const,role:"assistant" as const,withdrawn,body:<div className="v3-card-question-body">
      {view.title?<h3 className="v3-card-question-title">{view.title}</h3>:null}
      <CardQuestionBody view={view} portraitUrl={portraitUrl} userPortraitUrl={userPortraitUrl} layout="columns" readOnly/>
      {withdrawn&&q.withdrawalReason?<p className="v3-card-question-withdrawal">{q.withdrawalReason}</p>:null}
     </div>},
     ...(q.answer?[{id:`a-${q.id}`,at:q.answeredAt??q.askedAt,kind:"answer" as const,role:"user" as const,body:<MarkdownContent content={answerMarkdown} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,answerReferences,trigger)} sourceLinkComponent={answerLink}/>}]:[]),
    ];
   }
   return [
    {id:`q-${q.id}`,at:q.askedAt,kind:"question" as const,role:"assistant" as const,withdrawn,body:<><MarkdownContent content={questionMarkdown} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,questionReferences,trigger)} sourceLinkComponent={questionLink}/>{withdrawn&&q.withdrawalReason?<p className="v3-card-question-withdrawal">{q.withdrawalReason}</p>:null}{!withdrawn&&!q.answer&&q.options?.length?<div className="v3-card-answer-options">{q.options.map(option=><Button key={option} variant="outline" disabled={pending} onClick={()=>onAnswer(q.id,option)}>{option}</Button>)}</div>:null}</>},
    ...(q.answer?[{id:`a-${q.id}`,at:q.answeredAt??q.askedAt,kind:"answer" as const,role:"user" as const,body:<MarkdownContent content={answerMarkdown} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,answerReferences,trigger)} sourceLinkComponent={answerLink}/>}]:[]),
   ];
  }),
  ...(detail?.reports??[]).map(report=>{
   const markdownBody=report.format==="markdown"?contextualizeMarkdownAttachmentUrls(report.body,card.id,origin):report.body;
   const references=markdownAttachmentReferences(markdownBody,card.id,origin,t);
   const linkComponent=sourceLinkComponent(card.id,origin,references,openReference,internalLinkClick,t);
   return {id:report.id,at:report.createdAt,kind:"report" as const,role:"assistant" as const,collapsible:true,body:<LinkSessionProvider sessionId={report.sessionId}><ReportPreview report={report} markdownBody={markdownBody} expanded={expanded.has(report.id)} references={references} linkComponent={linkComponent} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,references,trigger)}/></LinkSessionProvider>};
  }),
  ...(detail?.comments??[]).filter(comment=>comment.kind!=="note"&&comment.questionId==null).map(comment=>{
   const target=comment.itemId===undefined||comment.itemId===null?undefined:(detail?.card.items??card.items)?.find(item=>item.id===comment.itemId);
   const commentMarkdown=contextualizeMarkdownAttachmentUrls(comment.body,card.id,origin);
   const references=markdownAttachmentReferences(commentMarkdown,card.id,origin,t);
   const linkComponent=sourceLinkComponent(card.id,origin,references,openReference,internalLinkClick,t,comment.authorKind!=="agent");
   return {id:comment.id,at:comment.createdAt,kind:"comment" as const,spoken:comment.kind==="spoken",collapsible:overflowingPreviews.has(comment.id),role:comment.authorKind==="agent"?"assistant" as const:"user" as const,
    body:<>{comment.itemId!==undefined&&comment.itemId!==null?<p className="v3-card-comment-target">{t("cards.itemTarget", {number:comment.itemId,title:target?.title??t("cards.item")})}</p>:null}<div data-fold-preview={comment.id} className={!expanded.has(comment.id)?"v3-card-three-lines":undefined}><LinkSessionProvider sessionId={comment.sessionId}><MarkdownContent content={commentMarkdown} onImageClick={(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,references,trigger)} sourceLinkComponent={linkComponent}/></LinkSessionProvider></div>{overflowingPreviews.has(comment.id)?<span className="v3-card-collapse-hint">{expanded.has(comment.id)?t("cards.collapse"):t("cards.showMore")}</span>:null}</>};
  }),
 ];
 if(commentsOnly)return entries.filter(entry=>entry.kind==="comment").sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 const byId=new Map(entries.map(entry=>[entry.id,entry]));
 const model=buildThread(detail?{...detail,card}:{card,reports:[],questions:[],sessions:[]},t);
 const sessions=[...(detail?.sessions??[]),...(detail?.descendantSessions??[])];
 const active=activeSessionTree(sessions,card.assigneeSessionId);
 const activeIds=new Set(active.filter(({session})=>session.status==="running").map(({session})=>`session:${session.sessionId}`));
 const expandedModel=model.flatMap<(typeof model)[number]>(item=>item.kind==="progress"?item.entries.map(entry=>({...item,id:`${item.id}:${entry.sessionId}:${entry.eventId}`,at:Date.parse(entry.at)||0,entries:[entry]})):item.kind==="comments"?item.comments.map(comment=>({...item,id:`comments:${comment.id}`,at:Date.parse(comment.createdAt)||0,comments:[comment]})):[item]).sort((a,b)=>a.at-b.at);
 const grouped=groupTimelineWork(expandedModel,activeIds);
 const renderItem=(item:typeof expandedModel[number]):(TimelineEntry|SpecialEntry)[]=>{
  if(item.kind==="milestone"){
   const delegated=sessions.find(session=>item.id===`session:${session.sessionId}`);
   return [{id:item.id,kind:"special",body:delegated?<CardSessionLine session={delegated} onOpen={onOpenSessionById}/>:<p className="pas-rt-milestone" data-tone={item.tone}><span className="pas-rt-milestone-dot"/><span className="pas-rt-milestone-text">{item.text}</span></p>}];
  }
  if(item.kind==="progress"){
   const markdownForEntry=(text:string)=>{
    const content=contextualizeMarkdownAttachmentUrls(text,card.id,origin);
    const references=markdownAttachmentReferences(content,card.id,origin,t);
    return {content,sourceLinkComponent:sourceLinkComponent(card.id,origin,references,openReference,internalLinkClick,t),
     onImageClick:(src:string,alt:string,trigger?:HTMLElement)=>openMarkdownImage(src,alt,references,trigger)};
   };
   return [{id:item.id,kind:"special" as const,body:<CardProgress entries={item.entries} markdownForEntry={markdownForEntry}/>}];
  }
  const ids=item.kind==="request"?["request"]:item.kind==="comments"?item.comments.map(comment=>comment.id):item.kind==="report"?[item.report.id]:[`q-${item.question.id}`,`a-${item.question.id}`];
  return ids.flatMap(id=>byId.get(id)??[]);
 };
 const result=grouped.flatMap<TimelineEntry|SpecialEntry>(item=>item.kind==="work-group"?[{id:item.id,kind:"special",body:<CardWorkGroup id={item.id} openIds={openWorkGroups} count={item.items.length} earlier={item.earlier}>{item.items.flatMap(renderItem).map(entry=><div key={entry.id}>{entry.kind==="special"?entry.body:null}</div>)}</CardWorkGroup>}]:renderItem(item));
 if(active.length)result.push({id:"active-sessions",kind:"special",body:<CardSessionTree sessions={active} onOpen={onOpenSessionById}/>});
 return result;
 },[card,detail,commentsOnly,expanded,overflowingPreviews,pending,onAnswer,openImage,openReference,origin,internalLinkClick,detailQuestions,t,onOpenSessionById]);
 const toggle=(id:string)=>setExpanded(current=>{const next=new Set(current);if(next.has(id))next.delete(id);else next.add(id);return next;});
 const viewerStatuses:Record<string,CardAttachmentStatus>={};
 for(const [key,status] of Object.entries(attachmentStates)){
  if(status)viewerStatuses[key]={message:status.message,...(status.retryable?{onRetry:()=>void retryReference(key)}:{})};
 }
 const renderEntry=(entry:(typeof entries)[number])=>{
  if(entry.kind==="special")return <div>{entry.body}</div>;
  const msg:ChatMessage={id:entry.id,treeNodeId:entry.id,treeNodeType:"card",role:entry.role,content:""};
  const labelKey=timelineLabels[entry.kind];
  const header=<div className="v3-card-bubble-kind">{entry.kind!=="comment"?<strong>{t(`cards.${labelKey}`,{defaultValue:dictionaries.ko.cards[labelKey]})}</strong>:null}{entry.spoken?<span>{t("cards.fromChat")}</span>:null}{entry.withdrawn?<span>{t("cards.withdrawn")}</span>:null}{entry.revised?<span>{t("cards.revised")}</span>:null}<time dateTime={entry.shownAt??entry.at}>{formatTime(entry.shownAt??entry.at,i18n.language)}</time></div>;
  const bubbleProps:HTMLAttributes<HTMLDivElement>|undefined=entry.collapsible?{
   role:"button",tabIndex:0,className:"outline-none focus-visible:ring-2 focus-visible:ring-ring","aria-expanded":expanded.has(entry.id),
   onClick:event=>{if(!(event.target as Element).closest("a,button,input,iframe"))toggle(entry.id);},
   onKeyDown:event=>{if(event.currentTarget===event.target&&(event.key==="Enter"||event.key===" ")){event.preventDefault();toggle(entry.id);}},
  }:undefined;
  return <div data-card-entry={dictionaries.ko.cards[labelKey]} data-card-role={entry.role}>
   {entry.role==="user"?<UserMessage msg={msg} header={header} portraitUrl={userPortraitUrl} bubbleProps={bubbleProps}>{entry.body}</UserMessage>:<AssistantMessage msg={msg} header={header} portraitUrl={portraitUrl} bubbleProps={bubbleProps}>{entry.body}</AssistantMessage>}
  </div>;
 };
 return <><LinkSessionProvider sessionId={card.assigneeSessionId}><div ref={timeline} className={isLongList(entries.length)?"v3-chat-surface":"v3-card-timeline v3-chat-surface"} style={chatTypographyStyle}>
  <VirtualRows items={entries} itemKey={entry=>entry.id} virtualClassName="v3-card-timeline" onRangeChange={setRenderedRange}>{renderEntry}</VirtualRows>
 </div></LinkSessionProvider><CardImageViewer image={image} attachments={imageAttachments} attachmentStatus={viewerStatuses} returnFocus={imageTrigger.current} onClose={closeImage}/></>;
}

function CardWorkGroup({id,openIds,count,earlier,children}:{id:string;openIds:Set<string>;count:number;earlier?:boolean;children:ReactNode}) {
 const {t}=useTranslation();
 const [open,setOpen]=useState(()=>openIds.has(id));
 const toggle=()=>{if(open)openIds.delete(id);else openIds.add(id);setOpen(!open);};
 return <div className="pas-rt-notes"><button type="button" className="pas-rt-notes-toggle" aria-expanded={open} onClick={toggle}>{t(earlier?"cards.earlierWorkCount":"cards.intermediateWorkCount",{count})}{open?<ChevronUp className="size-4" aria-hidden="true"/>:<ChevronDown className="size-4" aria-hidden="true"/>}</button>{open?<div className="v3-card-work-items">{children}</div>:null}</div>;
}

function RequestPreview({markdown,attachments,expanded,overflowing,linkComponent,onImageClick,onOpenAttachment}:{markdown:string;attachments:readonly CardAttachmentReference[];expanded:boolean;overflowing:boolean;linkComponent:MarkdownSourceLink;onImageClick(src:string,alt:string,trigger?:HTMLElement):void;onOpenAttachment(reference:CardAttachmentReference,trigger:HTMLElement):void}) {
 const {t}=useTranslation();
 return <><div data-fold-preview="request" className={expanded?undefined:"v3-card-three-lines"}><MarkdownContent content={markdown} onImageClick={onImageClick} sourceLinkComponent={linkComponent}/></div>{attachments.length?<div className="v3-card-report-thumbnails">{attachments.map(reference=>{
  const item=reference.item!;
  const src=item.previewUrl??item.originalUrl;
  if(!src)return null;
  return item.previewKind==="image"?<MarkdownImage key={item.key} src={src} alt={reference.label} onOpen={(_src,_alt,trigger)=>onOpenAttachment(reference,trigger)}/>:<a key={item.key} href={item.originalUrl??src} target="_blank" rel="noreferrer" title={reference.label} onClick={event=>{event.preventDefault();onOpenAttachment(reference,event.currentTarget);}}>{reference.label}</a>;
 })}</div>:null}{overflowing?<span className="v3-card-collapse-hint">{expanded?t("cards.collapse"):t("cards.showMore")}</span>:null}</>;
}

function ReportPreview({report,markdownBody,expanded,references,linkComponent,onImageClick}:{report:CardReport;markdownBody:string;expanded:boolean;references:readonly CardAttachmentReference[];linkComponent:MarkdownSourceLink;onImageClick(src:string,alt:string,trigger?:HTMLElement):void}) {
 const {t}=useTranslation();
 const images=report.format==="markdown"?[...markdownBody.matchAll(/!\[([^\]]*)\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)].slice(0,2).map(match=>({alt:match[1],src:match[2]})):[];
 const summary=report.format==="html"?report.body.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,"").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"").replace(/<[^>]+>/g," ").trim():markdownBody.replace(/!\[[^\]]*\]\([^)]*\)/g,"");
 return <div data-report-id={report.id}><strong className="v3-card-report-title">{report.title}</strong>
  {expanded?(report.format==="html"?<CustomViewIframe html={report.body} title={report.title} className="v3-card-report-html"/>:<MarkdownContent content={markdownBody} codeBlockLayout="document" onImageClick={onImageClick} sourceLinkComponent={linkComponent}/>):<><div className="v3-card-three-lines"><MarkdownContent content={summary} sourceLinkComponent={linkComponent}/></div>
   {images.length?<div className="v3-card-report-thumbnails">{images.map((img,i)=><MarkdownImage key={i} src={img.src} alt={img.alt} onOpen={onImageClick}/>)}</div>:null}</>}
  <span className="v3-card-collapse-hint">{expanded?t("cards.collapse"):t("cards.viewDetails")}</span>
 </div>;
}

function sourceLinkComponent(cardId:string,origin:string,references:readonly CardAttachmentReference[],onOpen:(reference:CardAttachmentReference,references:readonly CardAttachmentReference[],trigger?:HTMLElement)=>Promise<void>,internalLinkClick:(event:React.MouseEvent<HTMLAnchorElement>)=>void,t:ReturnType<typeof useTranslation>["t"],onUserBubble=false):MarkdownSourceLink {
 const SourceLink:MarkdownSourceLink=({href,children,onClick,node,...props})=>{
  const fileHref=useWorkspaceFileHref(href);
  const candidate=href?referenceFromUrl(href,cardId,origin,String(children??t("cards.attachment")),"link",[],t):null;
  const reference=candidate?(references.find(item=>item.kind==="link"&&item.key.startsWith(`${candidate.key}:markdown:`)&&item.position===node?.position?.start.offset)??referenceFromUrl(href!,cardId,origin,String(children??t("cards.attachment")),"link",references,t)):null;
  return <a className={onUserBubble?"text-white underline decoration-white/70 underline-offset-2 hover:decoration-white":"text-accent-blue hover:underline"} target="_blank" rel="noopener noreferrer" {...props} href={fileHref}
   onClick={event=>{onClick?.(event);if(reference){event.preventDefault();void onOpen(reference,ensureReference(references,reference),event.currentTarget);}else internalLinkClick(event);}}>{children}</a>;
 };
 return SourceLink;
}

function markdownAttachmentReferences(markdown:string,cardId:string,origin:string,t:ReturnType<typeof useTranslation>["t"]):CardAttachmentReference[] {
 const visibleMarkdown=removeCode(markdown);
 const references:CardAttachmentReference[]=[];
 const definitions=new Map([...visibleMarkdown.matchAll(/^[ \t]{0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>]+)>|(\S+))/gm)].map(match=>[normalizeReferenceLabel(match[1]!),match[2]??match[3]!]));
 const pattern=/(!?)\[([^\]\n]*)\](?:\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)|\[([^\]\n]*)\])?/g;
 for(const match of visibleMarkdown.matchAll(pattern)){
  if(visibleMarkdown[match.index!+match[0].length]===":")continue;
  const target=match[3]??definitions.get(normalizeReferenceLabel(match[4]||match[2]!));
  if(!target)continue;
  const url=target.startsWith("<")?target.slice(1,-1):target;
  const reference=referenceFromUrl(url,cardId,origin,match[2]||t("cards.attachment"),match[1]?"image":"link",[],t);
  if(reference)references.push({...occurrenceReference(reference,`markdown:${match.index}`),position:match.index});
 }
 return references;
}

function normalizeReferenceLabel(label:string):string {return label.trim().replace(/\s+/g," ").toLowerCase();}
function occurrenceReference(reference:CardAttachmentReference,suffix:string):CardAttachmentReference {
 const key=`${reference.key}:${suffix}`;
 return {...reference,key,...(reference.item?{item:{...reference.item,key}}:{})};
}

function referenceFromUrl(url:string,cardId:string,origin:string,label:string,kind:CardAttachmentReference["kind"],references:readonly CardAttachmentReference[],t:ReturnType<typeof useTranslation>["t"]):CardAttachmentReference|null {
 const selection=cardAttachmentSelectionFromUrl(url,cardId,origin);
 if(selection)return referenceForSelection(selection,url,label,kind,references);
 const legacy=cardLegacyAttachmentSelectionFromUrl(url,cardId,origin);
 return legacy?legacyAttachmentReferenceFromSelection(legacy,label,kind,references,t):null;
}

function contextualizeMarkdownAttachmentUrls(markdown:string,cardId:string,origin:string):string {
 let fence:string|null=null;
 return markdown.split("\n").map(line=>{
  const marker=/^\s*(`{3,}|~{3,})/.exec(line)?.[1];
  if(fence!==null){if(marker?.[0]===fence)fence=null;return line;}
  if(marker){fence=marker[0]!;return line;}
  const definition=/^([ \t]{0,3}\[[^\]\n]+\]:[ \t]*)(<[^>]+>|\S+)/.exec(line);
  if(definition){const target=definition[2]!;const wrapped=target.startsWith("<");const url=wrapped?target.slice(1,-1):target;return line.replace(definition[0],`${definition[1]}${wrapped?"<":""}${contextualizeAttachmentUrl(url,cardId,origin)}${wrapped?">":""}`);}
  return replaceMarkdownLinksOutsideInlineCode(line,url=>contextualizeAttachmentUrl(url,cardId,origin));
 }).join("\n");
}

function replaceMarkdownLinksOutsideInlineCode(line:string,transform:(url:string)=>string):string {
 const code=/(`+)[^`\n]*?\1/g;
 const link=/(!?)\[([^\]]*)\]\((<[^>]+>|[^\s)]+)(\s+"[^"]*")?\)/g;
 let output="";
 let cursor=0;
 for(const match of line.matchAll(code)){
  const start=match.index??0;
  output+=replaceMarkdownLinks(line.slice(cursor,start),link,transform)+match[0];
  cursor=start+match[0].length;
 }
 return output+replaceMarkdownLinks(line.slice(cursor),link,transform);
}

function replaceMarkdownLinks(text:string,pattern:RegExp,transform:(url:string)=>string):string {
 return text.replace(pattern,(whole,image,label,wrappedUrl,title)=>{
  const wrapped=wrappedUrl.startsWith("<");
  const url=wrapped?wrappedUrl.slice(1,-1):wrappedUrl;
  const next=transform(url);
  if(next===url)return whole;
  return `${image}[${label}](${wrapped?`<${next}>`:next}${title??""})`;
 });
}

function contextualizeAttachmentUrl(url:string,cardId:string,origin:string):string {
 if(attachmentUrlHasContext(url,origin))return url;
 const selection=cardAttachmentSelectionFromUrl(url,cardId,origin);
 if(selection)return attachmentContentUrl(selection.attachmentId,selection.context,hasDownloadFlag(url,origin));
 const legacy=cardLegacyAttachmentSelectionFromUrl(url,cardId,origin);
 return legacy?contextualLegacyUrl(legacy.nodeId,legacy.path,legacy.context,hasDownloadFlag(url,origin)):url;
}

function hasDownloadFlag(url:string,origin:string):boolean {
 try{return new URL(url,origin).searchParams.get("download")==="true";}catch{return false;}
}

function removeCode(markdown:string):string {
 let fence:string|null=null;
 const mask=(line:string)=>line.replace(/[^\n]/g," ");
 const lines=markdown.split("\n").map(line=>{
  const marker=/^\s*(`{3,}|~{3,})/.exec(line)?.[1];
  if(fence===null){if(marker){fence=marker[0]!;return mask(line);}return line;}
  if(marker?.[0]===fence)fence=null;
  return mask(line);
 });
 return lines.join("\n").replace(/(`+)[^`\n]*?\1/g,mask);
}

function legacyAttachmentReference(cardId:string,attachment:CardRow["attachments"][number],t:ReturnType<typeof useTranslation>["t"]):CardAttachmentReference {
 return legacyAttachmentReferenceFromSelection({nodeId:attachment.nodeId,path:attachment.path,context:{type:"card",id:cardId}},attachment.name,"link",[],t,attachment.mimeType);
}

function legacyAttachmentReferenceFromSelection(selection:CardLegacyAttachmentSelection,label:string,kind:CardAttachmentReference["kind"],references:readonly CardAttachmentReference[],t:ReturnType<typeof useTranslation>["t"],mimeType?:string|null):CardAttachmentReference {
 const key=legacyReferenceKey(selection);
 const existing=references.find(reference=>(reference.key===key||reference.key.startsWith(`${key}:`))&&reference.label===label);
 if(existing)return existing;
 const name=legacyPathName(selection.path,t);
 const previewKind=legacyPreviewKind(mimeType,selection.path);
 const previewUrl=contextualLegacyUrl(selection.nodeId,selection.path,selection.context);
 const item:ChatAttachmentItem={
  key,name,mimeType:mimeType??null,byteSize:null,previewKind,availability:"ready",
  previewUrl:previewKind==="info"?null:previewUrl,originalUrl:contextualLegacyUrl(selection.nodeId,selection.path,selection.context,true),legacySources:[],
  source:{kind:"legacy",nodeId:selection.nodeId,path:selection.path,context:selection.context},
 };
 return {key:item.key,url:previewUrl,label,kind:previewKind==="image"?"image":kind,context:selection.context,item};
}

function legacyReferenceKey(selection:CardLegacyAttachmentSelection):string {
 return `legacy:${JSON.stringify([selection.nodeId,selection.path,selection.context])}`;
}

function legacyPathName(path:string,t:ReturnType<typeof useTranslation>["t"]):string {
 const name=path.split("/").filter(Boolean).at(-1)??t("cards.attachment");
 try{return decodeURIComponent(name);}catch{return name;}
}

function legacyPreviewKind(mimeType:string|null|undefined,path?:string):ChatAttachmentItem["previewKind"] {
 const normalized=mimeType?.toLowerCase().split(";",1)[0];
 if(normalized&&isImagePreviewMimeType(normalized))return "image";
 if(normalized?.startsWith("text/")||normalized==="application/json")return "text";
 const pathMime=mimeTypeForFileName(path);
 if(pathMime&&isImagePreviewMimeType(pathMime))return "image";
 if(path&&/\.(?:txt|md|markdown|json|csv)$/i.test(path))return "text";
 return "info";
}

function referenceForSelection(selection:CardAttachmentSelection,url:string,label:string,kind:CardAttachmentReference["kind"],references:readonly CardAttachmentReference[]):CardAttachmentReference {
 const key=`asset:${JSON.stringify([selection.attachmentId,selection.context])}`;
 return references.find(reference=>(reference.key===key||reference.key.startsWith(`${key}:`))&&reference.label===label&&reference.kind===kind)
  ??{key,url,label,kind,context:selection.context,selection};
}

function ensureReference(references:readonly CardAttachmentReference[],reference:CardAttachmentReference):readonly CardAttachmentReference[] {
 return references.some(item=>item.key===reference.key)?references:[...references,reference];
}

type CardAttachmentSelection = { attachmentId: string; context: AttachmentReadContext };
type CardLegacyAttachmentSelection = { nodeId: string; path: string; context: AttachmentReadContext };
type CardAttachmentReference = {
 key: string;
 position?: number;
 url: string;
 label: string;
 kind: "image" | "link";
 context: AttachmentReadContext;
 selection?: CardAttachmentSelection;
 item?: ChatAttachmentItem;
};
async function loadCardAttachmentReference(reference:CardAttachmentReference,signal:AbortSignal,t:ReturnType<typeof useTranslation>["t"]):Promise<AttachmentLoadResult> {
 if(reference.item)return loadLegacyTextSize(reference,reference.item,signal,t);
 const selection=reference.selection;
 if(!selection)return {item:unavailableItem(placeholderReference(reference),"unavailable",reference.kind==="image"?"image":"info")};
 const result=await loadAttachmentAsset({attachmentId:selection.attachmentId,context:selection.context,key:reference.key,label:reference.label},signal,t);
 if(result.item.availability==="ready"||reference.kind!=="image")return result;
 return {...result,item:{...result.item,previewKind:"image"}};
}

async function loadLegacyTextSize(reference:CardAttachmentReference,item:ChatAttachmentItem,signal:AbortSignal,t:ReturnType<typeof useTranslation>["t"]):Promise<AttachmentLoadResult> {
 if(item.previewKind!=="text"||item.previewUrl===null||item.source.kind!=="legacy")return {item};
 let response:Response;
 try{response=await fetch(item.previewUrl,{method:"HEAD",credentials:"same-origin",signal});}
 catch(error){if(signal.aborted)throw error;return failedReference(placeholderReference(reference),undefined,reference.kind==="image"?"image":"info",t);}
 if(!response.ok)return failedReference(placeholderReference(reference),response.status,reference.kind==="image"?"image":"info",t);
 const length=Number(response.headers.get("content-length"));
 return {item:Number.isSafeInteger(length)&&length>=0?{...item,byteSize:length}:item};
}

function placeholderReference(reference:CardAttachmentReference):AttachmentPlaceholderReference {
 return {
  key:reference.key,label:reference.label,context:reference.context,
  ...(reference.selection?{attachmentId:reference.selection.attachmentId}:{}),
  ...(reference.item?{item:reference.item}:{}),
 };
}
