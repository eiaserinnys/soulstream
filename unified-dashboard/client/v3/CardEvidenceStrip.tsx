import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, ExternalLink, FileText, Image, Link, Play, SquarePlay } from "lucide-react";
import { useInternalLinkClick } from "@seosoyoung/soul-ui";
import { isPlainLeftClick } from "@seosoyoung/soul-ui/components/InternalLinkProvider";
import { ScrollArea } from "@seosoyoung/soul-ui/components/ui/scroll-area";
import type { CardCheckItem, CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { CardImageViewer, type CardImageSelection } from "./CardImageViewer";
import { cardAttachmentSelectionFromEvidence } from "./card-attachment-selection";
import { useMobilePlannerMode } from "./MobilePlannerTabs";
import { useCardEvidenceDrag } from "./card-evidence-drag";
import "./v3-card-check-items.css";

function mediaKind(entry:CardItemEvidence):"image"|"video"|"link" {
 if(entry.type==="image")return "image";
 return entry.descriptor?.mime_type.toLowerCase().startsWith("video/")?"video":"link";
}
function source(entry:CardItemEvidence):string|null {
 return mediaKind(entry)==="image"?entry.previewUrl??entry.url:entry.posterUrl??null;
}
function duration(ms:number):string {
 const seconds=Math.floor(ms/1000),hours=Math.floor(seconds/3600),minutes=Math.floor(seconds/60)%60;
 return hours?`${hours}:${String(minutes).padStart(2,"0")}:${String(seconds%60).padStart(2,"0")}`:`${minutes}:${String(seconds%60).padStart(2,"0")}`;
}
function selection(entry:CardItemEvidence):ChatAttachmentItem|null {
 const asset=cardAttachmentSelectionFromEvidence(entry);
 if(asset)return asset;
 if(entry.type!=="image")return null;
 const src=entry.originalUrl??entry.url;
 return {key:`image:${src}`,name:entry.label,mimeType:null,byteSize:null,previewKind:"image",availability:"ready",previewUrl:src,originalUrl:src,legacySources:[],source:{kind:"markdown-image",src,alt:entry.label}};
}

export function CardEvidenceStrip({items,pendingConfirmations={}}: {
 items?:readonly CardCheckItem[]|null;pendingConfirmations?:Readonly<Record<number,boolean>>;
}) {
 const {t}=useTranslation(),mobile=useMobilePlannerMode(),internalLinkClick=useInternalLinkClick();
 const [expanded,setExpanded]=useState(()=>!mobile);
 const [failed,setFailed]=useState<ReadonlySet<CardItemEvidence>>(()=>new Set());
 const [image,setImage]=useState<CardImageSelection|null>(null);
 const [attachments,setAttachments]=useState<readonly ChatAttachmentItem[]>([]);
 const [scrollEdges,setScrollEdges]=useState({left:false,right:true});
 const trigger=useRef<HTMLElement|null>(null);
 const scroll=useRef<HTMLDivElement|null>(null);
 useLayoutEffect(()=>{
  const element=scroll.current;
  if(!element)return;
  const update=()=>setScrollEdges(current=>{const next={left:element.scrollLeft>1,right:element.scrollLeft+element.clientWidth<element.scrollWidth-1};return current.left===next.left&&current.right===next.right?current:next;});
  update();
  if(typeof ResizeObserver==="undefined")return;
  const observer=new ResizeObserver(update);
  observer.observe(element);
  return()=>observer.disconnect();
 },[expanded,items,pendingConfirmations,failed]);
 const shown=(items??[]).filter(item=>item.display!=="dropped"&&item.evidence.length);
 const confirmed=(item:CardCheckItem)=>pendingConfirmations[item.id]??item.display==="confirmed";
 const evidence=[...shown.filter(item=>!confirmed(item)),...shown.filter(confirmed)].flatMap(item=>item.evidence);
 const drag=useCardEvidenceDrag(scroll,expanded,evidence.length,failed.size);
 if(!evidence.length)return null;
 const media=evidence.filter(entry=>mediaKind(entry)!=="link"&&source(entry)&&!entry.availability&&!failed.has(entry));
 const chips=evidence.filter(entry=>!media.includes(entry));
 const counts={image:evidence.filter(entry=>mediaKind(entry)==="image").length,video:evidence.filter(entry=>mediaKind(entry)==="video").length,link:evidence.filter(entry=>mediaKind(entry)==="link").length};
 const open=(entry:CardItemEvidence,list:readonly CardItemEvidence[])=>{
  const selected=selection(entry);
  if(!selected)return;
  trigger.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
  setAttachments(list.flatMap(value=>{const result=selection(value);return result?[result]:[];}));
  setImage({src:selected.originalUrl??entry.url,alt:entry.label,attachment:selected});
 };
 const markFailed=(entry:CardItemEvidence)=>setFailed(current=>new Set(current).add(entry));
 const stack=media.slice(0,3);
 const updateEdges=(element:HTMLElement)=>setScrollEdges({left:element.scrollLeft>1,right:element.scrollLeft+element.clientWidth<element.scrollWidth-1});
 const spaceClick=(event:KeyboardEvent<HTMLAnchorElement>)=>{if(event.key===" "){event.preventDefault();event.currentTarget.click();}};
 return <section className="v3-card-evidence-strip" data-testid="card-evidence-strip">
  <div className="v3-card-evidence-head">
   <strong>{t("cards.evidenceCount",{count:evidence.length})}</strong>
   {!expanded&&stack.length?<span className="v3-card-evidence-stack" data-evidence-stack>{stack.map((entry,index)=><img key={`${entry.url}:${index}`} src={source(entry)!} alt="" draggable={false} onError={()=>markFailed(entry)}/>)}</span>:null}
   <div className="v3-card-evidence-counts">
    {counts.image?<span aria-label={t("cards.evidenceImages",{count:counts.image})}><Image aria-hidden="true"/>{counts.image}</span>:null}
    {counts.video?<span aria-label={t("cards.evidenceVideos",{count:counts.video})}><SquarePlay aria-hidden="true"/>{counts.video}</span>:null}
    {counts.link?<span aria-label={t("cards.evidenceLinks",{count:counts.link})}><Link aria-hidden="true"/>{counts.link}</span>:null}
   </div>
   <button type="button" className="v3-card-evidence-toggle" aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>{t(expanded?"cards.collapse":"cards.expand")}{expanded?<ChevronDown aria-hidden="true"/>:<ChevronUp aria-hidden="true"/>}</button>
  </div>
  {expanded?<div className="v3-card-evidence-viewport" data-fade-left={scrollEdges.left||undefined} data-fade-right={scrollEdges.right||undefined}>
   <ScrollArea className="v3-card-evidence-area" viewportClassName="v3-card-evidence-scroll" viewportRef={scroll} viewportProps={{onScroll:event=>updateEdges(event.currentTarget)}}>
    <div className="v3-card-evidence-row" ref={drag.row} data-draggable={drag.overflow||undefined} data-dragging={drag.dragging||undefined}
     style={drag.dragging?{userSelect:"none"}:undefined} onPointerDown={drag.onPointerDown} onPointerMove={drag.onPointerMove}
     onPointerUp={drag.onPointerUp} onPointerCancel={drag.onPointerCancel} onClickCapture={drag.onClickCapture} onDragStart={event=>event.preventDefault()}
     onFocus={event=>{if(event.target.matches(":focus-visible"))event.target.scrollIntoView({block:"nearest",inline:"nearest"});}}>
    {media.map((entry,index)=><button type="button" className="v3-card-evidence-thumb" data-kind={mediaKind(entry)} key={`${entry.url}:${index}`} aria-label={entry.label} title={entry.label} onClick={()=>open(entry,media)}>
     <img src={source(entry)!} alt={entry.label} draggable={false} onError={()=>markFailed(entry)}/>
     {mediaKind(entry)==="video"?<><span className="v3-card-evidence-play" data-evidence-play><Play aria-hidden="true" fill="currentColor"/></span>{entry.durationMs!=null?<span className="v3-card-evidence-duration">{duration(entry.durationMs)}</span>:null}</>:null}
    </button>)}
    {chips.length?<div className="v3-card-evidence-chips">{chips.map((entry,index)=>{
     const attachment=cardAttachmentSelectionFromEvidence(entry),isFile=Boolean(entry.attachment_id),Icon=isFile?FileText:Link;
     return <a key={`${entry.url}:${index}`} href={entry.originalUrl??entry.url} target="_blank" rel="noreferrer" title={entry.label} onKeyDown={spaceClick}
      onClick={event=>{if(!isPlainLeftClick(event))return;if(attachment){event.preventDefault();open(entry,[entry]);}else internalLinkClick?.(event);}}>
      <Icon aria-hidden="true"/><span>{entry.label}</span>{!isFile?<ExternalLink aria-hidden="true"/>:null}
     </a>;
    })}</div>:null}
    </div>
   </ScrollArea>
  </div>:null}
  <CardImageViewer image={image} attachments={attachments} returnFocus={trigger.current} onClose={()=>setImage(null)}/>
 </section>;
}
