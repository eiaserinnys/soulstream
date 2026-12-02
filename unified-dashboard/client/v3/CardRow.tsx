import { cardNowText } from "@seosoyoung/soul-ui/cards/card-now-text";
import { useTranslation } from "react-i18next";
import { memo, type ReactNode } from "react";
import { StatusChip, ProfileAvatar, useAgentPortraitUrlResolver, useDashboardStore, type CatalogFolder, type SessionSummary } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardRow as Card, CardDetail } from "@seosoyoung/soul-ui/cards/card-types";
import { cardElapsed, cardStatusLabel, cardStatusTone } from "@seosoyoung/soul-ui/cards/card-display";
import { useCardCompletion, cardDependencyNotice } from "./CardActions";
import { RunRowFrame } from "./RunRowFrame";
import { useCardNavigation } from "./card-navigation";
import { TASK_TITLE_PREVIEW_LENGTH, singleLinePreview } from "./session-preview";
import "./v3-run-history.css";
import "./v3-cards.css";
import { cardActivityPreview } from "@seosoyoung/soul-ui/cards/card-activity-preview";
import { summarizeCardItems } from "./card-item-summary";
import { CardProgressSummary } from "./CardProgressSummary";
import { cardAssignee } from "./card-assignee";
const NO_PENDING_CONFIRMATIONS:Readonly<Record<number,boolean>>={};
export const CardRow = memo(function CardRow({card,folderLabel,handle,variant="default",onOpenCard,unread=false,selected=false,sessions=[]}:{card:Card;folders?:readonly CatalogFolder[];placement?:"inline"|"overlay";handle?:ReactNode;showQueueAction?:boolean;folderLabel?:string;variant?:"default"|"rail";onOpenCard?(cardId:string):void;unread?:boolean;selected?:boolean;sessions?:readonly SessionSummary[]}) {
 const open=useCardNavigation(s=>s.open);
 const currentCard=useCardStore(s=>s.byId[card.id]??card);
 const pendingConfirmations=useCardStore(s=>s.pendingItemConfirmations[card.id]??NO_PENDING_CONFIRMATIONS);
 const completion=useCardCompletion(currentCard);
 const assignee=useDashboardStore(s=>cardAssignee(s.catalog?.sessionList,currentCard.assigneeSessionId));
 const detail=useCardStore(s=>s.details[currentCard.id]);
 return <CardRowView card={currentCard} pendingConfirmations={pendingConfirmations} folderLabel={folderLabel} handle={handle} assignee={assignee} detail={detail}
  onOpen={()=>onOpenCard?onOpenCard(currentCard.id):open(currentCard.id,"overlay")} completion={completion} variant={variant} unread={unread} selected={selected} sessions={sessions} />;
});
/** Shared row presentation; the operational wrapper owns navigation and completion. */
export function CardRowView({card,folderLabel,handle,assignee,detail,onOpen,completion,pendingConfirmations=NO_PENDING_CONFIRMATIONS,variant="default",unread=false,selected=false,sessions=[]}: {
 card:Card;folderLabel?:string;handle?:ReactNode;assignee?:SessionSummary;detail?:CardDetail;
 onOpen():void;completion?:{pending:boolean;onComplete():void};
 variant?:"default"|"rail";
 unread?:boolean; selected?:boolean; sessions?:readonly SessionSummary[];
 pendingConfirmations?:Readonly<Record<number,boolean>>;
}) {
 const {t}=useTranslation();
 const nodeId=assignee?.nodeId??card.nodeId,agentId=assignee?.agentId??card.assigneeAgentId;
 const resolvePortrait=useAgentPortraitUrlResolver();
 const portrait=assignee?.agentPortraitUrl??(resolvePortrait(agentId)||null);
 const name=resolveCardAssigneeName(card,assignee)??t("cards.unassigned");
 const dependency=cardDependencyNotice(card,t);
 if(variant==="rail") {
  const active=sessions.filter(session=>session.cardId===card.id&&session.status==="running");
  const missing=card.status==="running"&&active.length===0;
  const children=active.filter(session=>session.agentSessionId!==card.assigneeSessionId).length;
  const nowText=card.now?.turn==="user"&&card.now.ask?.trim()?card.now.ask:card.now?.text;
  const text=nowText?.trim()?nowText:dependency?.text;
  const warning=missing||(!nowText?.trim()&&dependency?.tone==="error");
  const railNode=card.assigneeAgent?.nodeId??card.nodeId;
  const model=card.assigneeAgent?.modelLabel??card.modelPreset;
  const railPortrait=card.assigneeAgent?.portraitUrl??portrait;
  return <button type="button" className={`outline-none focus-visible:ring-2 focus-visible:ring-ring v3-card-rail-row${selected?" is-active":""}`} data-card-id={card.id} aria-label={t("cards.openNamedCard",{title:card.title})} onClick={onOpen}>
   <span className="v3-card-rail-avatar"><ProfileAvatar role="assistant" hasPortrait={Boolean(railPortrait)} portraitUrl={railPortrait} fallbackEmoji={card.assigneeKind==="human"?"👤":"🤖"}/>{unread?<span className="v3-card-unread-dot" data-unread role="img" aria-label={t("persistent.rail.unread")}/>:null}</span>
   <span className="v3-card-rail-content"><span className="v3-card-rail-heading">{card.number!=null?<span className="v3-card-rail-number">#{card.number}</span>:null}<StatusChip label={cardStatusLabel(card,t)} tone={cardStatusTone(card)}/><span className="v3-card-rail-title">{card.title}</span></span>
    {text?.trim()?<span className={`v3-card-rail-now${warning?" is-warning":""}`}>{text}</span>:null}
    {(railNode||model||missing||children>0)?<span className="v3-card-rail-chips">{railNode?<StatusChip label={railNode}/>:null}{model?<StatusChip label={model}/>:null}{missing?<StatusChip label={t("persistent.rail.noActiveSession")} tone="review"/>:children>0?<StatusChip label={t("persistent.rail.children",{count:children})}/>:null}</span>:null}
   </span>
  </button>;
 }
 const latestReport=detail?.reports.reduce((latest,report)=>!latest||report.createdAt>latest.createdAt?report:latest,detail.reports[0]);
 const latestComment=detail?.comments?.reduce((latest,comment)=>!latest||comment.createdAt>latest.createdAt?comment:latest,detail.comments[0]);
 const source=card.latestActivity ? cardActivityPreview(card.latestActivity) : card.latestActivity===null ? card.request??"" : latestReport?.title??latestComment?.body??card.request??"";
 const preview=singleLinePreview((card.now?cardNowText(card.now,t):source).split(/\r?\n/)[0],TASK_TITLE_PREVIEW_LENGTH);
 const itemSummary=summarizeCardItems(card.items,pendingConfirmations);
 const hasItems=Boolean(card.items?.length);
 const cardTurn=card.now?.turn==="user"?[itemSummary.toReviewCount>0?t("cards.toReviewCount",{count:itemSummary.toReviewCount}):null,card.now.ask].filter(Boolean).join(", ")||undefined:undefined;
 return <RunRowFrame variant="card" cardId={card.id} blockedKind={card.blockedKind} handle={handle}
  openLabel={t("cards.openNamedCard",{title:card.title})} onOpen={onOpen}
  avatar={<ProfileAvatar role="assistant" hasPortrait={Boolean(portrait)} portraitUrl={portrait} fallbackEmoji={card.assigneeKind==="human"?"👤":"🤖"}/>}
  title={<strong title={card.title}>{card.title}</strong>}
  agentLine={<>{folderLabel?<span>{folderLabel}</span>:null}<span>{name}</span><span>{nodeId??t("cards.unknownNode")}</span><span>{assignee?.modelLabel??card.modelPreset??t("cards.noModel")}</span></>}
  preview={preview??""}
  status={{label:t("cards.cardStatus",{status:cardStatusLabel(card,t)}),tone:cardStatusTone(card)}}
  timestamp={{display:cardElapsed(card.updatedAt,t),raw:card.updatedAt}}
  cardSummary={hasItems?<CardProgressSummary summary={itemSummary}/>:undefined} cardTurn={dependency?<span className={dependency.tone==="error"?"v3-card-error":undefined}>{dependency.text}</span>:cardTurn}
  actions={card.status==="review" ? completion?[{kind:"complete",label:t("cards.complete"),pending:completion.pending,onAction:completion.onComplete}]:undefined : [{kind:"open",label:t("cards.openCard"),onAction:onOpen}]}
 />;
}
export function resolveCardAssigneeName(card:Pick<Card,"assigneeAgentId"|"assigneeUserId">,assignee?:{agentName?:string|null;agentId?:string|null}|null):string|undefined {
 return assignee?.agentName??assignee?.agentId??card.assigneeAgentId??card.assigneeUserId??undefined;
}
