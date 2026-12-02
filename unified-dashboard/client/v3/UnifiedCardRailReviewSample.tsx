import { useState } from "react";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { UnifiedCardRail } from "./UnifiedCardRail";
import { reviewCard, reviewSession, reviewTitle } from "./components-review-fixtures";

const now = new Date().toISOString();
const cards: CardRow[] = ([
  ["review", "review"], ["running", "running"], ["missing", "running"], ["todo", "todo"], ["hold", "on_hold"], ["snoozed", "review"], ["done", "done"],
] as const).map(([id,status],index)=>({
  ...reviewCard, id, status, number:2100+index, title:id==="review"?reviewTitle:`카드 ${id}`,
  statusChangedAt:now, completedAt:now, snoozedUntil:id==="snoozed"?new Date(Date.now()+86400000).toISOString():null,
  assigneeSessionId:"owner", assigneeAgent:id==="todo"?null:{agentId:"agent",agentName:"담당자",portraitUrl:null,nodeId:"node",modelPreset:null,modelLabel:"model"},
  now:id==="todo"?null:{text:"현재 작업을 진행합니다",turn:"agent",ask:null,updatedAt:now,sessionId:"owner"},
  nodeId:id==="todo"?null:"node", modelPreset:id==="todo"?null:"model",
}));
const sessions = [{...reviewSession, agentSessionId:"owner",cardId:"running",status:"running" as const},{...reviewSession,agentSessionId:"child",cardId:"running",status:"running" as const}];
export function UnifiedCardRailReviewSample() {
  const [unread,setUnread]=useState<ReadonlySet<string>>(()=>new Set(["review","running"]));
  return <div className="v3-persistent-task-review-list" style={{width:320,maxWidth:"100%",height:600}}><UnifiedCardRail cards={cards} sessions={sessions} unreadIds={unread} onOpenCard={()=>{}} onSeen={id=>setUnread(current=>new Set([...current].filter(item=>item!==id)))} onMarkAllSeen={()=>setUnread(new Set())}/></div>;
}
