import { cardNowText } from "@seosoyoung/soul-ui/cards/card-now-text";
import { useTranslation } from "react-i18next";
import { memo, type ReactElement, type ReactNode, type RefObject, useRef, useId } from "react";
import { ProfileAvatar, useAuth, useAgentPortraitUrlResolver, useDashboardStore, type CatalogFolder, type SessionSummary } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardRow as Card, CardDetail } from "@seosoyoung/soul-ui/cards/card-types";
import { cardElapsed, cardStatusLabel, cardStatusTone } from "@seosoyoung/soul-ui/cards/card-display";
import { useCardCompletion, cardDependencyNotice } from "./CardActions";
import { RunRowFrame } from "./RunRowFrame";
import { cardAssigneeSessionToOpen } from "../lib/persistent-session-device-preferences";
import { useCardNavigation } from "./card-navigation";
import { TASK_TITLE_PREVIEW_LENGTH, singleLinePreview } from "./session-preview";
import "./v3-run-history.css";
import "./v3-cards.css";
import { cardActivityPreview } from "@seosoyoung/soul-ui/cards/card-activity-preview";
import { summarizeCardItems } from "./card-item-summary";
import { CardProgressSummary } from "./CardProgressSummary";
import { cardAssignee } from "./card-assignee";
import { TriangleAlert } from "lucide-react";
const NO_PENDING_CONFIRMATIONS:Readonly<Record<number,boolean>>={};
type SummaryRowWrapper = (row: ReactElement, titleRef: RefObject<HTMLSpanElement | null>) => ReactNode;
export const CardRow = memo(function CardRow({card,folderLabel,handle,variant="default",onOpenCard,summaryNumberTemplate,summaryRowWrapper,unread=false}:{card:Card;folders?:readonly CatalogFolder[];placement?:"inline"|"overlay";handle?:ReactNode;showQueueAction?:boolean;folderLabel?:string;variant?:"default"|"summary";onOpenCard?(cardId:string):void;summaryNumberTemplate?:string;summaryRowWrapper?:SummaryRowWrapper;unread?:boolean}) {
 const {user}=useAuth();
 const open=useCardNavigation(s=>s.open);
 const currentCard=useCardStore(s=>s.byId[card.id]??card);
 const pendingConfirmations=useCardStore(s=>s.pendingItemConfirmations[card.id]??NO_PENDING_CONFIRMATIONS);
 const completion=useCardCompletion(currentCard);
 const assignee=useDashboardStore(s=>cardAssignee(s.catalog?.sessionList,currentCard.assigneeSessionId));
 const detail=useCardStore(s=>s.details[currentCard.id]);
 return <CardRowView card={currentCard} pendingConfirmations={pendingConfirmations} folderLabel={folderLabel} handle={handle} assignee={assignee} detail={detail}
  onOpen={()=>{if(onOpenCard){onOpenCard(currentCard.id);return;} const initialSessionId=cardAssigneeSessionToOpen(currentCard,user?.email); initialSessionId?open(currentCard.id,"overlay",null,initialSessionId,true):open(currentCard.id,"overlay");}} completion={completion} variant={variant} summaryNumberTemplate={summaryNumberTemplate} summaryRowWrapper={summaryRowWrapper} unread={unread} />;
});
/** Shared row presentation; the operational wrapper owns navigation and completion. */
export function CardRowView({card,folderLabel,handle,assignee,detail,onOpen,completion,pendingConfirmations=NO_PENDING_CONFIRMATIONS,variant="default",summaryNumberTemplate,summaryRowWrapper,unread=false}: {
 card:Card;folderLabel?:string;handle?:ReactNode;assignee?:SessionSummary;detail?:CardDetail;
 onOpen():void;completion?:{pending:boolean;onComplete():void};
 variant?:"default"|"summary";
 summaryNumberTemplate?:string;
 summaryRowWrapper?:SummaryRowWrapper;
 unread?:boolean;
 pendingConfirmations?:Readonly<Record<number,boolean>>;
}) {
 const {t}=useTranslation();
 const summaryTitleRef=useRef<HTMLSpanElement>(null);
 const unreadId=useId();
 const nodeId=assignee?.nodeId??card.nodeId,agentId=assignee?.agentId??card.assigneeAgentId;
 const resolvePortrait=useAgentPortraitUrlResolver();
 const portrait=assignee?.agentPortraitUrl??(resolvePortrait(agentId)||null);
 const name=resolveCardAssigneeName(card,assignee)??t("cards.unassigned");
 const dependency=cardDependencyNotice(card,t);
 if(variant==="summary") {
  const hasNumber=card.number!==undefined&&card.number!==null;
  const hasAssignee=card.assigneeKind!==null&&Boolean(agentId||card.assigneeUserId);
  const row=<button type="button" className="v3-card-summary-row" data-card-id={card.id} data-has-number={hasNumber||undefined}
   data-has-assignee={hasAssignee||undefined} aria-describedby={unread?unreadId:undefined} aria-label={t("cards.openNamedCard",{title:card.title})} onClick={onOpen}>
   {hasNumber?<span className="v3-card-summary-number-slot"><span className="v3-card-summary-number-reserve" aria-hidden="true">{summaryNumberTemplate??`#${card.number}`}</span><span className="v3-card-summary-number">#{card.number}</span></span>:null}
   <span className="v3-card-summary-heading"><span ref={summaryTitleRef} className="v3-card-summary-title">{card.title}</span>{dependency?.tone==="error"?<TriangleAlert className="v3-card-summary-alert h-4 w-4 text-destructive" aria-label={dependency.text}/>:null}{unread?<span id={unreadId} className="v3-card-unread-dot" role="img" aria-label={t("persistent.rail.unread")}/>:null}</span>
   {hasAssignee?<span className="v3-card-summary-avatar"><ProfileAvatar role="assistant" hasPortrait={Boolean(portrait)} portraitUrl={portrait} fallbackEmoji={card.assigneeKind==="human"?"👤":"🤖"}/></span>:null}
  </button>;
  return summaryRowWrapper ? summaryRowWrapper(row,summaryTitleRef) : row;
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
