import { useState } from "react";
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
 return <button type="button" className="pas-rt-progress-entry" aria-expanded={expanded} onMouseDown={event=>{if(event.detail>1)event.preventDefault();}} onClick={()=>{if(!window.getSelection()?.toString())setExpanded(value=>!value);}}>
  <time dateTime={entry.at}>{formatTime(entry.at,i18n.language)}</time><span data-v3-selectable-content="true" className={expanded?"":"pas-rt-progress-text"}>{entry.text}{entry.truncated?` ${t("cards.progressTruncated")}`:null}</span>
 </button>;
}
