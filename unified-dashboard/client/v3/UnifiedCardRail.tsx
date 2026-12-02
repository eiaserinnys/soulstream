import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, DashboardIconCap, DisclosureActionIcon, FrameLoading, type SessionSummary } from "@seosoyoung/soul-ui";
import type { CardRow as Card } from "@seosoyoung/soul-ui/cards/card-types";
import { sortCardsInStatus } from "@seosoyoung/soul-ui/cards/card-order";
import { groupCardRail, type CardRailGroupKey } from "@seosoyoung/soul-ui/cards/card-rail-groups";
import { CheckCheck } from "lucide-react";
import { CardRowView } from "./CardRow";
import "./unified-card-rail.css";

const STORAGE_KEY = "soulstream:pas-task-groups:v2";
function readCollapsed(): CardRailGroupKey[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (value && typeof value === "object" && Array.isArray((value as {collapsed?:unknown}).collapsed)) return (value as {collapsed:CardRailGroupKey[]}).collapsed.filter(key => key === "waiting" || key === "archived");
  } catch { return ["archived"]; }
  return ["archived"];
}
export function UnifiedCardRail({ cards, sessions = [], selectedCardId, unreadIds, onOpenCard, onSeen, onMarkAllSeen, loading, error, retry, headerAction }: {
  cards: readonly Card[]; sessions?: readonly SessionSummary[]; selectedCardId?: string | null; unreadIds: ReadonlySet<string>;
  onOpenCard(cardId:string):void; onSeen(cardId:string):void; onMarkAllSeen():void;
  loading?:boolean; error?:string|null; retry?:()=>void; headerAction?:ReactNode;
}) {
  const {t,i18n}=useTranslation();
  const [collapsed,setCollapsed]=useState(readCollapsed);
  useEffect(()=>{ try { localStorage.setItem(STORAGE_KEY,JSON.stringify({collapsed})); } catch { return; } },[collapsed]);
  const groups=groupCardRail(cards).map(group=>({...group,cards:sortCardsInStatus(group.cards)}));
  const numbers=new Intl.NumberFormat(i18n.language);
  return <div className="v3-unified-card-rail" data-testid="unified-card-rail" aria-busy={loading&&!error||undefined}>
    <div className="persistent-session-task-head"><h2>{t("persistent.tasks.title")}</h2><span className="v3-card-rail-actions">{unreadIds.size>0?<DashboardIconCap appearance="bare" label={t("persistent.rail.markAllRead")} onClick={onMarkAllSeen}><CheckCheck className="size-5" strokeWidth={1.4} aria-hidden="true"/></DashboardIconCap>:null}{headerAction}</span></div>
    <div className="persistent-session-task-scroll">
      {error?<div className="v3-persistent-task-list-error" role="alert"><span className="v3-card-error">{t("persistent.tasks.loadError")}</span>{retry?<Button size="sm" variant="outline" className="v3-persistent-task-paper-button" onClick={retry}>{t("persistent.retry")}</Button>:null}</div>:null}
      {!error&&loading?<FrameLoading label={t("persistent.loading")}/>:null}
      {!error&&!loading&&groups.length===0?<p className="v3-card-board-empty">{t("persistent.tasks.empty")}</p>:null}
      {!error?<div className="v3-persistent-task-list">{groups.map(group=>{
        const fixed=group.key==="attention"||group.key==="running", expanded=fixed||!collapsed.includes(group.key), label=t(`persistent.rail.groups.${group.key}`);
        return <section key={group.key} data-rail-group={group.key} aria-label={label}>
          <div className="v3-detail-section-head v3-persistent-task-group-label"><h3>{fixed?<span className="v3-persistent-task-group-toggle"><span className="v3-persistent-task-group-name">{label}</span><span className="v3-persistent-task-group-count">{t("persistent.tasks.count",{count:group.cards.length,number:numbers.format(group.cards.length)})}</span></span>:<button type="button" className="v3-persistent-task-group-toggle outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-expanded={expanded} onClick={()=>setCollapsed(current=>expanded?[...current,group.key]:current.filter(key=>key!==group.key))}><span className="v3-persistent-task-group-name">{label}</span><span className="v3-persistent-task-group-count">{t("persistent.tasks.count",{count:group.cards.length,number:numbers.format(group.cards.length)})}</span><DisclosureActionIcon expanded={expanded} className="h-4 w-4"/></button>}</h3></div>
          {expanded?<div className="v3-run-list">{group.cards.map(card=><CardRowView key={card.id} card={card} variant="rail" sessions={sessions} unread={unreadIds.has(card.id)} selected={selectedCardId===card.id} onOpen={()=>{onSeen(card.id);onOpenCard(card.id);}}/>)}</div>:null}
        </section>;
      })}</div>:null}
    </div>
  </div>;
}
