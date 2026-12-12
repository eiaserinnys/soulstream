import { clockOptions } from "@soulstream/i18n";
import { useTranslation } from "react-i18next";
import type { MouseEventHandler } from "react";
import { Checkbox } from "@seosoyoung/soul-ui";
import type { CardCheckItem } from "@seosoyoung/soul-ui/cards/card-types";
import type { ChatAttachmentItem } from "@seosoyoung/soul-ui/lib/chat-attachment-model";
import { Check, TriangleAlert } from "lucide-react";
import { CardEvidence } from "./CardEvidence";
import { CardItemGrade, CardItemVerdict } from "./CardItemVerdict";
import "./v3-card-check-items.css";

export function CardCheckItemRow({item,checked,pending,expanded,onConfirmChange,onToggleExpanded,onTargetItem,onOpenImage,onInternalLinkClick,readOnly=false}: {
 item:CardCheckItem;checked:boolean;pending:boolean;expanded:boolean;
 onConfirmChange(confirmed:boolean):void;onToggleExpanded():void;onTargetItem():void;onOpenImage(src:string,alt:string,attachment?:ChatAttachmentItem):void;
 onInternalLinkClick?:MouseEventHandler<HTMLAnchorElement>;readOnly?:boolean;
}) {
 const {t,i18n}=useTranslation();
 const dropped=item.display==="dropped";
 const display=checked&&pending?"confirmed":item.display;
 const label=`${item.id} ${item.title}, ${item.check?`${t(`cards.check.${item.check}`)}, `:""}${t(`cards.itemStatus.${display}`,{defaultValue:display})}${display==="fix"?` ${item.fixOpen}`:""}`;
 const machineConfirmed=item.machinePassed===true;
 const showBody=readOnly||expanded||dropped;
 const missingEvidence=item.evidence.length===0&&!item.verdict&&(display==="reported"||display==="changed");
 const when=[item.reportedAt?formatTime(item.reportedAt,i18n.language):null,
  item.from?`${formatTime(item.createdAt,i18n.language)} ${item.from.kind==="spoken"?t("cards.addedFromChat"):t("cards.addedFromComment")}`:item.reportedAt?null:formatTime(item.createdAt,i18n.language)].filter(Boolean).join(", ");
 const metadata=<span className="v3-card-check-item-meta">{when}</span>;
 return <div className={`v3-card-check-item-shell${display==="doing"?" card-running-base":""}`}>
  <article className={`v3-card-check-item-row${display==="doing"?" card-running":""}`} data-item-id={item.id} data-item-display={display}>
   <div className="v3-card-check-item-heading">
    {readOnly||machineConfirmed?<span className="v3-card-check-item-readonly-status" data-checked={checked||undefined} role="img" aria-label={label}>{checked?<Check className="h-4 w-4" aria-hidden="true"/>:null}</span>
     :<Checkbox variant="card-item" aria-label={label} checked={checked} disabled={dropped||pending}
      onCheckedChange={value=>onConfirmChange(Boolean(value))}/>}
    {readOnly?<span className="v3-card-check-item-readonly-title">
     <span className="v3-card-check-item-number">{item.id}</span>
     <span className="v3-card-check-item-title"><CardItemGrade check={item.check}/>{dropped?<del>{item.title}</del>:item.title}</span>
    </span>:<button type="button" className="v3-card-check-item-title-button" aria-expanded={showBody} aria-label={t("cards.toggleItem", {number:item.id,action:showBody?t("cards.collapse"):t("cards.expand")})}
     disabled={dropped} onClick={onToggleExpanded}>
     <span className="v3-card-check-item-number">{item.id}</span>
     <span className="v3-card-check-item-title"><CardItemGrade check={item.check}/>{dropped?<del>{item.title}</del>:item.title}</span>
    </button>}
   </div>
   <CardItemVerdict item={item}/>
   {showBody?<div className="v3-card-check-item-body">
    {display==="changed"&&item.reopened?<p className="v3-card-check-item-reopened" data-v3-selectable-content="true"><strong>{t("cards.changedAfterConfirmation")}</strong><span>{item.reopened}</span></p>:null}
    {item.result?<p className="v3-card-check-item-result" data-v3-selectable-content="true">{item.result}</p>:null}
    {item.caveat?<p className="v3-card-check-item-caveat" data-v3-selectable-content="true"><TriangleAlert className="h-3 w-3" aria-hidden="true"/><span>{item.caveat}</span></p>:null}
    <CardEvidence evidence={item.evidence} missing={missingEvidence} onOpenImage={onOpenImage} onInternalLinkClick={onInternalLinkClick}/>
    {!readOnly?<div className="v3-card-check-item-foot">
     {metadata}
     {!dropped?<button type="button" className="v3-card-check-item-target" onClick={onTargetItem}>{t("cards.requestFix")}</button>:null}
    </div>:null}
   </div>:null}
  </article>
 </div>;
}

export function formatTime(value:string,locale:string) {
 const date=new Date(value);
 return Number.isNaN(date.getTime())?"":date.toLocaleTimeString(locale,clockOptions());
}
