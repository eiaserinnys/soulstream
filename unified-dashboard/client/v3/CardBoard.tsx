import { useTranslation } from "react-i18next";
import { useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode } from "react";
import type { CardStatus } from "../../../packages/wire-schema/generated/typescript/index";
import type { CompletedGridSnapshot } from "@seosoyoung/soul-ui/cards/CompletedVirtualGrid";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { cardBoardStatusLabel } from "@seosoyoung/soul-ui/lib/card-board-status-labels";
import { sortCardsInStatus } from "@seosoyoung/soul-ui/cards/card-order";
import { PostItGrid } from "./PostItCard";
import type { CardCompletionOption } from "./CardCompletionFilter";
import "./v3-card-board.css";
import { useBoardPan } from "./use-board-pan";
import { completedGridLayout } from "@seosoyoung/soul-ui/cards/completed-cards";
import { CompletedCardGrid } from "./CompletedCardGrid";
import type { CompletedBrowser } from "./use-completed-cards";
import { exhaustiveList } from "@shared/exhaustive";
import { VirtualRows } from "./SessionRunList";

const virtualLaneStyle:CSSProperties={display:"flex",flexDirection:"column",gap:"var(--v3-space-6)"};

export const boardColumns = exhaustiveList<CardStatus>()([
  "todo", "queued", "running", "blocked", "awaiting_verification", "supervisor_review", "review", "on_hold", "done", "cancelled",
]).filter(status => status !== "supervisor_review").map(status => ({ status }));

/** Existing active lanes and a viewport-sized completed lane share card mutations. */
export function CardBoard({cards, renderCard, completion, draftAction,completed,hideEmptyLanes=false,completedGridSnapshot,onCompletedGridSnapshotChange}: {
  cards: readonly CardRow[]; renderCard(card:CardRow):ReactNode; draftAction?:ReactNode; completion?:CardCompletionOption;completed?:CompletedBrowser;hideEmptyLanes?:boolean;
  completedGridSnapshot?:CompletedGridSnapshot|null;onCompletedGridSnapshotChange?:(snapshot:CompletedGridSnapshot)=>void;
}) {
 const {t}=useTranslation();
  const pan = useBoardPan();
  const root=useRef<HTMLDivElement>(null);
  const [doneWidth,setDoneWidth]=useState<number>();
  useLayoutEffect(()=>{
    const board=root.current;if(!board)return;
    const measure=()=>{
      const probe=board.querySelector<HTMLElement>(".v3-completed-measure")!;
      const rect=probe.getBoundingClientRect(),style=getComputedStyle(probe),outer=getComputedStyle(board);
      if(rect.width)setDoneWidth(completedGridLayout(board.clientWidth-parseFloat(outer.paddingLeft)-parseFloat(outer.paddingRight),rect.width,parseFloat(style.columnGap),rect.height).width);
    };
    measure();const observer=new ResizeObserver(measure);observer.observe(board);observer.observe(board.querySelector(".v3-completed-measure")!);return()=>observer.disconnect();
  },[]);
  const visible=cards.filter(card=>!card.archived);
  const columns=boardColumns.filter(({status})=>completion?.includeCompleted!==false||(status!=="done"&&status!=="cancelled")).map(column=>({
    ...column,cards:column.status==="done"&&completed?[...completed.cards]:visible.filter(card=>card.status===column.status),
  })).filter(column=>!hideEmptyLanes||column.cards.length>0||(column.status==="done"&&!!completed));
  return <PostItGrid ref={root} {...pan} className="v3-card-board" variant="compact"><span className="v3-completed-measure" aria-hidden="true"/>{columns.length===0&&hideEmptyLanes?<p className="v3-card-board-empty">{t("cards.boardEmpty")}</p>:null}{columns.map(({status,cards:column})=>{
    const sorted=sortCardsInStatus(column);
    const statusLabel=cardBoardStatusLabel(status,t);
    return <section key={status} className="v3-card-board-column" data-board-column={status} aria-label={statusLabel} style={status==="done"?{width:doneWidth}:undefined}>
      <div className="v3-detail-section-head"><h3>{statusLabel}</h3>{status!=="done"||!completed||completed.loaded?<span>{status==="done"?t("cards.shownCount",{count:column.length}):t("cards.count",{count:column.length})}</span>:null}{status==="todo"?draftAction:null}</div>
      {status==="done"&&completed?<CompletedCardGrid browser={completed} renderCard={card=>renderCard(card)} showControls={!hideEmptyLanes}
        snapshot={completedGridSnapshot} onSnapshotChange={onCompletedGridSnapshotChange}/>:<div className="v3-card-board-lane">
        {sorted.length ? <VirtualRows items={sorted} itemKey={card=>card.id} virtualStyle={virtualLaneStyle}>{card=>renderCard(card)}</VirtualRows>
        : <p className="v3-card-board-empty">{t("cards.boardEmpty")}</p>}
      </div>}
    </section>;
  })}</PostItGrid>;
}
