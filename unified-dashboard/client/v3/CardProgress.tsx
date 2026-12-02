import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CardProgressEntry } from "@seosoyoung/soul-ui/lib/pas-report-thread-core";
import { ChevronDown, ChevronUp } from "lucide-react";
import { formatTime } from "./CardCheckItemRow";
import "./v3-card-timeline.css";

export function CardProgress({ entries, latest }: { entries: CardProgressEntry[]; latest: boolean }) {
 const {t}=useTranslation();
 const [open,setOpen]=useState(latest);
 useEffect(()=>setOpen(latest),[latest]);
 return <div className="pas-rt-notes">
  <button type="button" className="pas-rt-notes-toggle" data-card-progress-toggle aria-expanded={open} onClick={()=>setOpen(value=>!value)}>{t("cards.progressCount",{count:entries.length})}{open?<ChevronUp className="size-4" aria-hidden="true"/>:<ChevronDown className="size-4" aria-hidden="true"/>}</button>
  {open?<ul className="pas-rt-notes-list">{entries.map(entry=><ProgressEntry key={`${entry.sessionId}:${entry.eventId}`} entry={entry}/>)}</ul>:null}
 </div>;
}

function ProgressEntry({entry}:{entry:CardProgressEntry}) {
 const {t,i18n}=useTranslation();
 const [expanded,setExpanded]=useState(false);
 const [overflowing,setOverflowing]=useState(false);
 const body=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const element=body.current;
  if(!element||expanded)return;
  const measure=()=>setOverflowing(element.scrollHeight>element.clientHeight+1);
  measure();
  if(typeof ResizeObserver==="undefined")return;
  const observer=new ResizeObserver(measure);observer.observe(element);
  return ()=>observer.disconnect();
 },[entry.text,expanded]);
 return <li className="pas-rt-progress-entry"><time dateTime={entry.at}>{formatTime(entry.at,i18n.language)}</time><div>
  <div ref={body} className={expanded?undefined:"v3-card-three-lines"} data-v3-selectable-content="true">{entry.text}</div>
  {overflowing?<button type="button" onClick={()=>setExpanded(value=>!value)} aria-expanded={expanded}>{expanded?t("cards.collapse"):t("cards.showMore")}</button>:null}
  {entry.truncated?<span>{t("cards.progressTruncated")}</span>:null}
 </div></li>;
}
