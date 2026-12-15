import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { LinkSessionProvider, MarkdownContent } from "@seosoyoung/soul-ui";
import type { CardProgressEntry } from "@seosoyoung/soul-ui/lib/pas-report-thread-core";
import { formatTime } from "./CardCheckItemRow";
import { isTextSelectionClick } from "./text-selection-click";
import "./v3-card-timeline.css";

type ProgressMarkdown = Pick<ComponentProps<typeof MarkdownContent>, "content" | "sourceLinkComponent" | "onImageClick">;

export function CardProgress({entries,markdownForEntry}:{entries:CardProgressEntry[];markdownForEntry(text:string):ProgressMarkdown}) {
 return <div className="pas-rt-progress">{entries.map(entry=><ProgressEntry key={`${entry.sessionId}:${entry.eventId}`} entry={entry} markdownForEntry={markdownForEntry}/>)}</div>;
}
function ProgressEntry({entry,markdownForEntry}:{entry:CardProgressEntry;markdownForEntry(text:string):ProgressMarkdown}) {
 const {t,i18n}=useTranslation();
 const [expanded,setExpanded]=useState(false);
 const [overflowing,setOverflowing]=useState(false);
 const body=useRef<HTMLDivElement>(null);
 const pointerStart=useRef<{x:number;y:number}|null>(null);
 useLayoutEffect(()=>{
  const element=body.current;
  if(!element||expanded)return;
  const measure=()=>setOverflowing(element.scrollHeight>element.clientHeight+1);
  measure();
  if(typeof ResizeObserver==="undefined")return;
  const observer=new ResizeObserver(measure);
  observer.observe(element);
  return ()=>observer.disconnect();
 },[entry.text,entry.truncated,expanded]);
 return <div {...(overflowing?{role:"button",tabIndex:0,"aria-expanded":expanded}:undefined)}
  onPointerDown={event=>{pointerStart.current={x:event.clientX,y:event.clientY};}}
  onMouseDown={event=>{if(overflowing&&event.detail>1)event.preventDefault();}}
  onClick={event=>{const start=pointerStart.current;pointerStart.current=null;if(!overflowing||(event.target as Element).closest("a,button,input,iframe")||(event.detail!==0&&start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>4)||isTextSelectionClick(event))return;setExpanded(value=>!value);}}
  onKeyDown={event=>{if(overflowing&&event.currentTarget===event.target&&(event.key==="Enter"||event.key===" ")){event.preventDefault();setExpanded(value=>!value);}}}>
  <div className="pas-rt-progress-entry"><time dateTime={entry.at}>{formatTime(entry.at,i18n.language)}</time></div>
  <div className="pas-rt-progress-body" data-slot="chat-body" data-v3-selectable-content="true">
   <div ref={body} className={expanded?undefined:"v3-card-three-lines"}><LinkSessionProvider sessionId={entry.sessionId}><MarkdownContent {...markdownForEntry(entry.text)}/></LinkSessionProvider>{entry.truncated?<span className="pas-rt-progress-truncated">{t("cards.progressTruncated")}</span>:null}</div>
   {overflowing?<span className="v3-card-collapse-hint">{expanded?t("cards.collapse"):t("cards.showMore")}</span>:null}
  </div>
 </div>;
}
