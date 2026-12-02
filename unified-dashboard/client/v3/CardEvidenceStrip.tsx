import { useTranslation } from "react-i18next";
import { useId, useState } from "react";
import { Check } from "lucide-react";
import { useInternalLinkClick } from "@seosoyoung/soul-ui";
import { ScrollArea } from "@seosoyoung/soul-ui/components/ui/scroll-area";
import type { CardCheckItem } from "@seosoyoung/soul-ui/cards/card-types";
import { CardEvidence, useCardEvidenceViewer } from "./CardEvidence";
import { FoldedGroupToggle } from "./FoldedGroupToggle";
import "./v3-card-check-items.css";

/** Evidence of the check items gathered under the work history; confirmed items stay folded. */
export function CardEvidenceStrip({items,pendingConfirmations={},onTargetItem}: {
 items?:readonly CardCheckItem[]|null;pendingConfirmations?:Readonly<Record<number,boolean>>;onTargetItem(itemId:number):void;
}) {
 const {t}=useTranslation();
 const internalLinkClick=useInternalLinkClick();
 const {open,viewer}=useCardEvidenceViewer();
 const [expanded,setExpanded]=useState(false);
 const confirmedId=useId();
 const shown=(items??[]).filter(item=>item.display!=="dropped"&&item.evidence.length>0);
 if(!shown.length)return null;
 const isConfirmed=(item:CardCheckItem)=>pendingConfirmations[item.id]??item.display==="confirmed";
 const unconfirmed=shown.filter(item=>!isConfirmed(item)),confirmed=shown.filter(isConfirmed);
 const confirmedLabel=t("cards.evidenceConfirmed",{count:confirmed.length});
 const row=(entries:readonly CardCheckItem[])=><ScrollArea scrollbarGutter><ul className="v3-card-evidence-cells">
  {entries.map(item=><li key={item.id} className="v3-card-evidence-cell" data-evidence-item={item.id}>
   <p className="v3-card-evidence-title" title={item.title}><span className="v3-card-check-item-number">{item.id}</span><span className="v3-card-check-item-title">{item.title}</span></p>
   <CardEvidence evidence={item.evidence} onOpenImage={(src,alt,attachment)=>open(item,src,alt,attachment)} onInternalLinkClick={internalLinkClick}/>
   <button type="button" className="v3-card-check-item-target" onClick={()=>onTargetItem(item.id)}>{t("cards.requestFix")}</button>
  </li>)}
 </ul></ScrollArea>;
 return <section className="v3-card-history-items v3-card-evidence-strip" data-testid="card-evidence-strip">
  {unconfirmed.length?row(unconfirmed):null}
  {confirmed.length?<div className="v3-card-confirmed-group">
   <FoldedGroupToggle icon={<Check className="h-4 w-4" aria-hidden="true"/>} label={confirmedLabel} actionLabel={confirmedLabel}
    expanded={expanded} controls={expanded?confirmedId:undefined} onToggle={()=>setExpanded(value=>!value)}/>
   {expanded?<div id={confirmedId}>{row(confirmed)}</div>:null}
  </div>:null}
  {viewer}
 </section>;
}
