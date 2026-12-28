import { cardNowText } from "@seosoyoung/soul-ui/cards/card-now-text";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, NodeBadge, ProfileAvatar, SessionModelPresetBadge, StatusChip, getSessionStatusLabel, useAgentPortraitUrlResolver } from "@seosoyoung/soul-ui";
import type { CardDetail, CardLinkedSession } from "@seosoyoung/soul-ui/cards/card-types";
import { ChevronDown, ChevronUp, UserRound } from "lucide-react";
import { isOpenCardQuestion } from "../CardQuestionBlock";

type Node = { session: CardLinkedSession; children: Node[] };
function sessionTree(detail:CardDetail):Node[] {
 const sessions=[...detail.sessions,...(detail.descendantSessions??[])];
 const nodes=new Map<string,Node>();
 for(const session of sessions) if(!nodes.has(session.sessionId))nodes.set(session.sessionId,{session,children:[]});
 const root=detail.card.assigneeSessionId;
 const roots:Node[]=[];
 for(const node of nodes.values()) {
  const parent=node.session.sessionId===root?undefined:nodes.get(node.session.callerSessionId??"");
  if(parent)parent.children.push(node);else roots.push(node);
 }
 roots.sort((a,b)=>Number(b.session.sessionId===root)-Number(a.session.sessionId===root));
 return roots;
}
export function ChronicleNow({detail,onOpenSession,expanded:expandedProp,onExpandedChange}:{detail:CardDetail;onOpenSession?(id:string):void;expanded?:boolean;onExpandedChange?(open:boolean):void}) {
 const {t}=useTranslation();
 const [internalExpanded,setInternalExpanded]=useState(false);
 const expanded=expandedProp??internalExpanded;
 const toggleExpanded=()=>{const next=!expanded;if(expandedProp===undefined)setInternalExpanded(next);onExpandedChange?.(next);};
 const resolvePortrait=useAgentPortraitUrlResolver();
 const tree=useMemo(()=>sessionTree(detail),[detail]);
 const sessions=[...detail.sessions,...(detail.descendantSessions??[])];
 const assigneeId=detail.card.assigneeSessionId;
 const running=sessions.find(session=>session.sessionId!==assigneeId&&session.callerSessionId&&session.status==="running");
 const head=running??sessions.find(session=>session.sessionId===assigneeId);
 const hasRunning=sessions.some(session=>session.status==="running");
 const agent=detail.card.assigneeAgent;
 const hasAssignee=Boolean(assigneeId||detail.card.assigneeAgentId);
 const hasQuestion=detail.questions.some(isOpenCardQuestion);
 const count=new Set(sessions.map(session=>session.sessionId)).size;
 const identity=(session:CardLinkedSession|undefined)=>{
  const member=session&&session.sessionId!==assigneeId;
  const name=(member?session.agentName||session.displayName||session.agentId:session?.agentName||session?.displayName||agent?.agentName||detail.card.assigneeAgentId||session?.agentId)||t("cards.chronicleUnassigned");
  const portrait=session?.agentPortraitUrl||(!member&&agent?.portraitUrl)||resolvePortrait(session?.agentId??detail.card.assigneeAgentId);
  return <><span className="v3-chronicle-avatar" aria-hidden="true">{session||hasAssignee?<ProfileAvatar role="assistant" hasPortrait={Boolean(portrait)} portraitUrl={portrait} fallbackEmoji="🤖"/>:<UserRound className="v3-chronicle-empty-avatar"/>}</span>
   <span className="v3-chronicle-person"><strong className="v3-chronicle-name">{name}</strong>
    {session||hasAssignee?<span className="v3-chronicle-role">{t(member?"cards.chronicleMember":"cards.chronicleAssignee")}</span>:null}
    {session?<StatusChip tone={session.status} label={getSessionStatusLabel(session.status,undefined,t)}/>:null}
   </span>
   <span className="v3-chronicle-badges">{session?<><NodeBadge nodeId={session.nodeId}/>{session.modelLabel?<Badge variant="outline" size="sm">{session.modelLabel}</Badge>:<SessionModelPresetBadge session={session}/>}</>:<>{(agent?.nodeId||detail.card.nodeId)?<NodeBadge nodeId={(agent?.nodeId||detail.card.nodeId)!}/>:null}{agent?.modelLabel?<Badge variant="outline" size="sm">{agent.modelLabel}</Badge>:null}</>}</span></>;
 };
 const render=(nodes:Node[])=>nodes.map(node=><div className="v3-chronicle-branch" key={node.session.sessionId}>
  <div className="v3-chronicle-tree-row"><div className="v3-chronicle-identity">{identity(node.session)}</div><button type="button" className="v3-chronicle-open" data-chronicle-session={node.session.sessionId} onClick={()=>onOpenSession?.(node.session.sessionId)}>{t("cards.chronicleOpenSession")}</button></div>
  {node.children.length?<div className="v3-chronicle-children">{render(node.children)}</div>:null}
 </div>);
 return <section className="v3-chronicle-now" data-testid="chronicle-now" data-my-turn={hasQuestion||undefined}>
  <div className="v3-chronicle-now-line">{hasRunning?<span className="v3-chronicle-live" aria-label={t("cards.status.running")}/>:null}<strong data-chronicle-now-label>{t(hasQuestion?"cards.chronicleMyTurn":"cards.now")}</strong><span className="v3-chronicle-now-text" data-v3-selectable-content="true">{detail.card.now && cardNowText(detail.card.now, t)}</span></div>
  {count?<button type="button" className="v3-chronicle-who" data-chronicle-tree-toggle aria-expanded={expanded} onClick={toggleExpanded}><span className="v3-chronicle-identity">{identity(head)}</span><span className="v3-chronicle-more">{count>1?t("cards.chronicleOthers",{count:count-1}):t("cards.chronicleTree")}{expanded?<ChevronUp className="size-4" aria-hidden="true"/>:<ChevronDown className="size-4" aria-hidden="true"/>}</span></button>
    :<div className="v3-chronicle-who"><span className="v3-chronicle-identity">{identity(head)}</span></div>}
  {expanded&&tree.length?<div className="v3-chronicle-tree" role="group" aria-label={t("cards.chronicleTree")}>{render(tree)}</div>:null}
 </section>;
}
