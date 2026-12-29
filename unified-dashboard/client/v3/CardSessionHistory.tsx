import { useTranslation } from "react-i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDashboardStore, useSessionMenu, type SessionSummary } from "@seosoyoung/soul-ui";
import type {CardLinkedSession} from "@seosoyoung/soul-ui/cards/card-types";
import {useCardSessionPages,projectCardSessionHistory} from "./useCardSessionPages";
import { CardSessionVirtualList } from "@seosoyoung/soul-ui/cards/CardSessionVirtualList";
import { SessionRunList } from "./SessionRunList";

export interface CardSessionSelection {source:'automatic'|'user'}

// Chrome holds scroll events back for up to about half a second during key repeat, so rows must already exist when Tab reaches them.
const KEYBOARD_TAB_PRERENDER_PX = 800;

export function CardSessionHistory({ sessionIds, linkedSessions=[], detachedSessions=[], onOpenSession, assigneeSessionId, initialSessionId }: {
  sessionIds: readonly string[];
  detachedSessions?:readonly CardLinkedSession[];
  linkedSessions?:readonly CardLinkedSession[];
  assigneeSessionId?: string | null;
  initialSessionId?: string | null;
  onOpenSession(session: SessionSummary, selection?:CardSessionSelection): void;
}) {
 const {t}=useTranslation();
  const openMenu = useSessionMenu();
  // CardDetailPane keys this history by cardId: one initial choice per card opening.
  const sessionChosen = useRef(false);
  const catalog = useDashboardStore(state => state.catalog);
  const activeSessionId = useDashboardStore(state => state.activeSessionKey);
  const targeted=useCardSessionPages(sessionIds,linkedSessions);
  const [listHeight, setListHeight] = useState(0);
  const resolved=useMemo(()=>projectCardSessionHistory(sessionIds,linkedSessions,catalog?.sessionList??[],targeted),[sessionIds,linkedSessions,catalog?.sessionList,targeted.sessions,targeted.loading,targeted.hasMore]);
  const tree=resolved.tree;
  const rows=useMemo(()=>{
    const result:{node:(typeof tree)[number];depth:number}[]=[];
    const append=(nodes:typeof tree,depth:number)=>{for(const node of nodes){result.push({node:{...node,children:[]},depth});append(node.children,depth+1);}};
    append(tree,0);return result;
  },[tree]);
  const loadMore=()=>{
    if(targeted.hasMore&&!targeted.loading)void targeted.loadMore({cancelRefetch:false});
  };
  useEffect(()=>{
    // Children can arrive before their parent; an empty projection must still page forward.
    if(rows.length===0&&!targeted.loading&&!targeted.error)loadMore();
  },[rows.length,targeted.loading,targeted.hasMore,targeted.error,targeted.loadMore]);
  useEffect(() => {
    if (sessionChosen.current) return;
    const preferredSessionId = initialSessionId;
    if (!preferredSessionId) return;
    const preferred = resolved.sessions.find(session => session.agentSessionId === preferredSessionId);
    if (!preferred) return;
    sessionChosen.current = true;
    onOpenSession(preferred,{source:'automatic'});
  }, [initialSessionId, resolved.sessions, onOpenSession]);
  const openSession = (session: SessionSummary) => {
    sessionChosen.current = true;
    onOpenSession(session,{source:'user'});
  };
  return <>
    {sessionIds.length === 0 ? <p className="v3-detail-empty">{t("cards.noSessions")}</p> : null}
    {targeted.error?<p role="alert" className="v3-detail-empty">{targeted.error}</p>:null}
    <div className="v3-card-session-virtual" data-testid="card-session-virtual" role="region" aria-label={t("cards.cardSessions")}
      style={rows.length ? {blockSize: listHeight || "var(--v3-control-height)"} : undefined}>
     {rows.length > 0 ? <CardSessionVirtualList data={rows} style={{height:"100%"}} className="v3-session-panel-scroll" initialItemCount={1} minOverscanItemCount={2} increaseViewportBy={KEYBOARD_TAB_PRERENDER_PX}
      computeItemKey={(_,row)=>row.node.session.agentSessionId} endReached={loadMore} totalListHeightChanged={setListHeight}
      itemContent={(_,row)=>Array.from({length:row.depth}).reduce<import("react").ReactNode>(child=><div className="v3-run-children">{child}</div>,<>{detachedSessions.some(s=>s.sessionId===row.node.session.agentSessionId)?<span className="v3-detail-empty">{t("cards.detachedMark")}</span>:null}<SessionRunList size="small" tree={[row.node]} activeSessionId={activeSessionId} onOpenSession={openSession} onContextMenu={(session,event)=>openMenu(session.agentSessionId,event)}/></>)}/>
      : targeted.loading ? <div className="v3-chronicle-session-skeleton" role="status" aria-label={t("cards.loading")}/> : null}
    </div>
  </>;
}
