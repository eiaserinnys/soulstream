import { cardNowText } from "@seosoyoung/soul-ui/cards/card-now-text";
import { useTranslation } from "react-i18next";
import { memo, useEffect, useRef, useState, type HTMLAttributes, type Ref } from "react";
import { ProfileAvatar, StatusChip, useAuth, useAgentPortraitUrlResolver, useDashboardStore, type SessionSummary } from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardStatus } from "../../../packages/wire-schema/generated/typescript/index";
import { cardActivityPreview } from "@seosoyoung/soul-ui/cards/card-activity-preview";
import type { CardActivity, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { CardQueueStatusActivator } from "@seosoyoung/soul-ui/cards/CardQueue";
import { cardStatusLabel } from "@seosoyoung/soul-ui/cards/card-display";
import { cardDependencyNotice } from "./CardActions";
import { cardAssigneeSessionToOpen } from "../lib/persistent-session-device-preferences";
import { useCardNavigation } from "./card-navigation";
import { CardStatusPicker, type CardStatusControl, type CardStatusHandle } from "./CardStatusPicker";
import { usePostItStatus } from "./use-postit-status";
import { cardStatusChoices } from "./card-status-coordinator";
import { documentContextMenuTargetForKey } from "./document-context-menu-keyboard";
import { V3ContextMenu, type V3ContextMenuTarget } from "./V3ContextMenu";
import { useCardBoardLayer } from "./card-board-layer";
import "./v3-postit-cards.css";
import {PostItCardView as Paper, PostItGrid as PaperGrid, type PostItVariant} from "./PostItCardPresentation";
import { summarizeCardItems } from "./card-item-summary";
import { CardProgressSummary } from "./CardProgressSummary";
import { cardAssignee } from "./card-assignee";
export {postItRotation} from "./PostItCardPresentation";
export type {PostItVariant} from "./PostItCardPresentation";
const NO_PENDING_CONFIRMATIONS:Readonly<Record<number,boolean>>={};

export function PostItGrid(props: HTMLAttributes<HTMLDivElement> & { variant?: PostItVariant; ref?:Ref<HTMLDivElement> }) {
  const fontSize=useDashboardStore(state=>state.chatFontSize);
  return <PaperGrid {...props} fontSize={fontSize}/>;
}

/** List data already carries the latest original activity; mounting never loads detail. */
export const PostItCard = memo(function PostItCard({ card, variant = "default", statusActivator }: {
  card: CardRow; variant?: PostItVariant; statusActivator?:CardQueueStatusActivator;
}) {
  const {user}=useAuth();
  const currentCard=useCardStore(state=>state.byId[card.id]??card);
  const pendingConfirmations=useCardStore(state=>state.pendingItemConfirmations[card.id]??NO_PENDING_CONFIRMATIONS);
  const open = useCardNavigation(s => s.open);
  const status = usePostItStatus(currentCard);
  const assignee = useDashboardStore(s => cardAssignee(s.catalog?.sessionList, currentCard.assigneeSessionId));
  const error = useCardStore(s => s.errors[currentCard.id]);
  return <PostItCardView card={currentCard} pendingConfirmations={pendingConfirmations} variant={variant} activity={currentCard.latestActivity ?? null} assignee={assignee}
    onOpen={() => { const initialSessionId=cardAssigneeSessionToOpen(currentCard,user?.email); initialSessionId ? open(currentCard.id, "overlay", null, initialSessionId, true) : open(currentCard.id, "overlay"); }}
    statusControl={status} statusActivator={statusActivator} error={error}/>;
});

export function PostItCardView({ card, activity, assignee, onOpen, statusControl, statusActivator, error, variant = "default", pendingConfirmations=NO_PENDING_CONFIRMATIONS }: {
  card: CardRow; activity: Pick<CardActivity, "kind" | "body" | "format"> | null;
  assignee?: SessionSummary; onOpen(): void;
  statusControl?: CardStatusControl;
  statusActivator?:CardQueueStatusActivator; error?: string;
  variant?: PostItVariant;
  pendingConfirmations?:Readonly<Record<number,boolean>>;
}) {
 const {t}=useTranslation();
  const statusHandle = useRef<CardStatusHandle>(null);
  const [contextTarget,setContextTarget]=useState<V3ContextMenuTarget|null>(null);
  const layer=useCardBoardLayer();
  useEffect(()=>{if(contextTarget)return layer?.claim();},[contextTarget,layer]);
  const fontSize = useDashboardStore(state => state.chatFontSize);
  const assigned = Boolean(card.assigneeKind);
  const agentId = assignee?.agentId ?? card.assigneeAgentId;
  const resolvePortrait = useAgentPortraitUrlResolver();
  const portrait = assigned ? assignee?.agentPortraitUrl ?? (resolvePortrait(agentId) || null) : null;
  const name = assigned ? assignee?.agentName ?? agentId ?? card.assigneeUserId ?? t("cards.assignedSession") : t("cards.noAssignee");
  const tone = card.status === "blocked" && card.blockedKind === "question" ? "question" : card.status;
  const displayTitle = card.number == null ? card.title : `#${card.number} ${card.title}`;
  const itemSummary=summarizeCardItems(card.items,pendingConfirmations);
  const hasItems=Boolean(card.items?.length);
  const nowText=card.now?cardNowText(card.now,t):undefined;
  const turnText=card.now?.turn==="user"?card.now.ask??undefined:undefined;
  const dependency=cardDependencyNotice(card,t);
  const statusActions=statusControl?cardStatusChoices.map(status=>({
    label:cardStatusLabel({...card,status,blockedKind:null,blockedDetail:null},t),
    onSelect:()=>statusHandle.current?.request(status as CardStatus),
  })):[];
  return <>
    <Paper t={t} id={card.id} title={displayTitle} status={card.status} color={card.color} fontSize={fontSize} variant={variant}
      activity={activity?{kind:activity.kind,text:cardActivityPreview(activity)}:null}
      summary={hasItems?<span className="v3-postit-summary"><CardProgressSummary summary={itemSummary} showReviewCount/></span>:undefined} nowText={nowText} turnText={dependency?.text??turnText} turnTone={dependency?.tone} turnLabel={!dependency&&card.now?.turn==="user"&&itemSummary.toReviewCount>0?t("cards.toReviewCount",{count:itemSummary.toReviewCount}):undefined}
      assigneeName={name} onOpen={onOpen} error={error}
      avatar={<ProfileAvatar role="assistant" hasPortrait={Boolean(portrait)} portraitUrl={portrait}
        fallbackEmoji={assigned ? card.assigneeKind === "human" ? "👤" : "🤖" : "·"}/>}
      statusContent={statusControl?<CardStatusPicker ref={statusHandle} card={card} control={statusControl} onOpen={onOpen} activator={statusActivator}/>:<StatusChip label={cardStatusLabel(card,t)} tone={tone}/>}
      onContextMenu={event=>{if(statusControl){event.preventDefault();event.stopPropagation();setContextTarget({x:event.clientX,y:event.clientY});}}}
      onKeyDown={event=>{
        if(!statusControl)return;
        const target=documentContextMenuTargetForKey(event,event.currentTarget.getBoundingClientRect());
        if(target){event.preventDefault();event.stopPropagation();setContextTarget(target);}
      }}/>
    <V3ContextMenu target={contextTarget} onClose={()=>setContextTarget(null)}
      actions={statusControl?[
        {label:t("cards.copyCardId"),onSelect:()=>navigator.clipboard.writeText(card.id)},
        ...(statusControl.changeColor?[{label:t("cards.changeColor"),separatorBefore:true,onSelect:()=>statusHandle.current?.requestColor()}]:[]),
      ]:[]}
      groups={statusControl?[{label:t("cards.changeStatus"),actions:statusActions}]:[]}/>
  </>;
}
