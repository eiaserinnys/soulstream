import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CardProgressEntry } from "@seosoyoung/soul-ui/lib/pas-report-thread-core";
import { formatTime } from "./CardCheckItemRow";
import "./v3-card-timeline.css";

export function CardProgress({entries}:{entries:CardProgressEntry[];latest?:boolean}) {
 return <div className="pas-rt-progress">{entries.map(entry=><ProgressEntry key={`${entry.sessionId}:${entry.eventId}`} entry={entry}/>)}</div>;
}
function ProgressEntry({entry}:{entry:CardProgressEntry}) {
 const {t,i18n}=useTranslation();
 const [expanded,setExpanded]=useState(false);
 const pointerStart=useRef<{x:number;y:number}|null>(null);
 return <button type="button" className="pas-rt-progress-entry" aria-expanded={expanded} onPointerDown={event=>{pointerStart.current={x:event.clientX,y:event.clientY};}} onMouseDown={event=>{if(event.detail>1)event.preventDefault();}} onClick={event=>{const start=pointerStart.current;pointerStart.current=null;if(event.detail!==0&&start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>4)return;setExpanded(value=>!value);}}>
  <time dateTime={entry.at}>{formatTime(entry.at,i18n.language)}</time><span data-v3-selectable-content="true" className={expanded?"":"pas-rt-progress-text"}>{entry.text}{entry.truncated?` ${t("cards.progressTruncated")}`:null}</span>
 </button>;
}
