import { useMemo, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { MarkdownContent } from "@seosoyoung/soul-ui";
import { cardActivityPreview } from "@seosoyoung/soul-ui/cards/card-activity-preview";
import type { CardProgressEntry } from "@seosoyoung/soul-ui/lib/pas-report-thread-core";
import { formatTime } from "./CardCheckItemRow";
import "./v3-card-timeline.css";

type ProgressMarkdown = Pick<ComponentProps<typeof MarkdownContent>, "content" | "sourceLinkComponent" | "onImageClick">;

export function CardProgress({entries,markdownForEntry}:{entries:CardProgressEntry[];markdownForEntry(text:string):ProgressMarkdown}) {
 return <div className="pas-rt-progress">{entries.map(entry=><ProgressEntry key={`${entry.sessionId}:${entry.eventId}`} entry={entry} markdownForEntry={markdownForEntry}/>)}</div>;
}
function ProgressEntry({entry,markdownForEntry}:{entry:CardProgressEntry;markdownForEntry(text:string):ProgressMarkdown}) {
 const {t,i18n}=useTranslation();
 const [expanded,setExpanded]=useState(false);
 const pointerStart=useRef<{x:number;y:number}|null>(null);
 const preview=useMemo(()=>cardActivityPreview({format:"markdown",body:entry.text},true),[entry.text]);
 return <div>
  <button type="button" className="pas-rt-progress-entry" aria-expanded={expanded} onPointerDown={event=>{pointerStart.current={x:event.clientX,y:event.clientY};}} onMouseDown={event=>{if(event.detail>1)event.preventDefault();}} onClick={event=>{const start=pointerStart.current;pointerStart.current=null;if(event.detail!==0&&start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>4)return;setExpanded(value=>!value);}}>
   <time dateTime={entry.at}>{formatTime(entry.at,i18n.language)}</time>{!expanded?<span data-v3-selectable-content="true" className="pas-rt-progress-text">{preview}{entry.truncated?` ${t("cards.progressTruncated")}`:null}</span>:null}
  </button>
  {expanded?<div className="pas-rt-progress-body" data-slot="chat-body" data-v3-selectable-content="true"><MarkdownContent {...markdownForEntry(entry.text)}/></div>:null}
 </div>;
}
