import { useTranslation } from "react-i18next";
import { useCallback, useRef, useState, type MouseEventHandler } from "react";
import { Link } from "lucide-react";
import { MarkdownImage } from "@seosoyoung/soul-ui/components/MarkdownImage";
import { isPlainLeftClick } from "@seosoyoung/soul-ui/components/InternalLinkProvider";
import type { CardCheckItem, CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { type CardImageSelection } from "./CardImageViewer";
import { cardAttachmentSelectionFromEvidence } from "./card-attachment-selection";
import "./v3-card-check-items.css";

export type OpenEvidenceImage=(src:string,alt:string,attachment?:ChatAttachmentItem)=>void;

export function CardEvidence({evidence,missing=false,onOpenImage,onInternalLinkClick}: {
 evidence:readonly CardItemEvidence[];missing?:boolean;onOpenImage:OpenEvidenceImage;onInternalLinkClick?:MouseEventHandler<HTMLAnchorElement>;
}) {
 const {t}=useTranslation();
 // An image whose bytes fail to load shows the same short failure text as a
 // missing file instead of the browser's broken-image box.
 const [failedImages,setFailedImages]=useState<ReadonlySet<string>>(()=>new Set());
 const markImageFailed=(src:string)=>setFailedImages(current=>current.has(src)?current:new Set(current).add(src));
 const images=evidence.filter(entry=>entry.type==="image");
 const links=evidence.filter(entry=>entry.type==="link");
 // Failed evidence of one kind collapses into a single failure text at the row end,
 // the way "캡처 없음" sits, instead of repeating it next to every attachment.
 const imageFailureCount=images.filter(entry=>{
  const src=entry.previewUrl??entry.url;
  return Boolean(entry.availability)||(Boolean(src)&&failedImages.has(src));
 }).length;
 const linkFailureCount=links.filter(entry=>Boolean(entry.availability)).length;
 return <>
  {images.length>0||missing?<div className="v3-card-check-item-evidence" data-evidence-type="image">
   {images.map((entry,index)=>{
    const key=entry.attachment_id?`${entry.attachment_id}:${index}`:`${entry.url}:${index}`;
    const src=entry.previewUrl??entry.url;
    if(entry.availability||!src||failedImages.has(src))return null;
    return <figure key={key} title={entry.label}>
     <MarkdownImage variant="card-evidence" src={src} alt={entry.label} onOpen={(imageSrc,alt)=>onOpenImage(imageSrc,alt,cardAttachmentSelectionFromEvidence(entry)??undefined)} onError={markImageFailed}/>
    </figure>;
   })}
   {imageFailureCount>0?<span className="v3-card-check-item-no-image">{t("cards.fileLoadError")}</span>:null}
   {missing?<span className="v3-card-check-item-no-image">{t("cards.noScreenshot")}</span>:null}
  </div>:null}
  {links.length?<div className="v3-card-check-item-links" data-evidence-type="link">{links.map((entry,index)=>{
   const key=entry.attachment_id?`${entry.attachment_id}:${index}`:`${entry.url}:${index}`;
   if(entry.availability)return null;
   const attachment=cardAttachmentSelectionFromEvidence(entry);
   return <a key={key} href={entry.originalUrl??entry.url} target="_blank" rel="noreferrer" title={entry.label}
    onClick={event=>{if(!isPlainLeftClick(event))return;if(attachment){event.preventDefault();onOpenImage(attachment.previewUrl??attachment.originalUrl??entry.url,entry.label,attachment);}else onInternalLinkClick?.(event);}}>
    <Link className="h-3 w-3" aria-hidden="true"/>{entry.label}</a>;
  })}{linkFailureCount>0?<span className="v3-card-check-item-no-image">{t("cards.fileLoadError")}</span>:null}</div>:null}
 </>;
}

/** The expanded view of one item's evidence, returning focus to the thumbnail or link that opened it. */
export function useCardEvidenceViewer() {
 const [image,setImage]=useState<CardImageSelection|null>(null);
 const [attachments,setAttachments]=useState<readonly ChatAttachmentItem[]>([]);
 const trigger=useRef<HTMLElement|null>(null);
 const openSelections=useCallback((selection:CardImageSelection,list:readonly ChatAttachmentItem[])=>{
  trigger.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
  setImage(selection);
  setAttachments(list);
 },[]);
 const open=useCallback((item:CardCheckItem,src:string,alt:string,attachment?:ChatAttachmentItem)=>{
  const ordered=[...item.evidence.filter(entry=>entry.type==="image"),...item.evidence.filter(entry=>entry.type!=="image")];
  const selections=ordered.flatMap(entry=>{const value=cardAttachmentSelectionFromEvidence(entry);return value?[value]:[];});
  openSelections({src,alt,...(attachment?{attachment}:{})},attachment?selections:[]);
 },[openSelections]);
 const close=useCallback((restoreFocus=true)=>{
  setImage(null);
  if(restoreFocus)requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}));
 },[]);
 return {open,openSelections,close,image,attachments};
}
